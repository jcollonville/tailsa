//! Client address resolution behind a reverse proxy.
//!
//! `X-Forwarded-For` and `X-Forwarded-Proto` are trusted only when the TCP peer
//! is a trusted proxy (`TRUSTED_PROXIES`, default `loopback,private`). The
//! middleware rewrites both headers before any handler runs:
//!
//! * `X-Forwarded-For` becomes a single address: the right-most entry that is
//!   not itself a trusted proxy, or the peer address when the peer is not
//!   trusted. A client that sends its own header from the internet cannot pick
//!   the address used for login throttling and audit.
//! * `X-Forwarded-Proto` is removed unless the peer is trusted.
//!
//! The peer address is kept as a [`PeerAddr`] extension for checks that must
//! look at the proxy itself (`AUTH_MODE=proxy`).

use std::net::{IpAddr, Ipv4Addr, Ipv6Addr, SocketAddr};

use axum::body::Body;
use axum::extract::{ConnectInfo, State};
use axum::http::{HeaderValue, Request};
use axum::middleware::Next;
use axum::response::Response;

use crate::app::AppState;

const XFF: &str = "x-forwarded-for";
const XFP: &str = "x-forwarded-proto";

/// TCP peer of the connection, set by [`normalize`].
#[derive(Clone, Copy, Debug)]
pub(crate) struct PeerAddr(pub IpAddr);

/// One `TRUSTED_PROXIES` entry.
#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) enum ProxyRule {
    Loopback,
    Private,
    Net(IpAddr, u8),
}

/// Parses `TRUSTED_PROXIES`: comma-separated `loopback`, `private`, `none`,
/// IP addresses and CIDR blocks. `None` (unset) means `loopback,private`.
pub(crate) fn parse_rules(raw: Option<&str>) -> Result<Vec<ProxyRule>, String> {
    let raw = raw.unwrap_or("loopback,private");
    let mut rules = Vec::new();
    for entry in raw.split(',').map(str::trim).filter(|e| !e.is_empty()) {
        match entry.to_ascii_lowercase().as_str() {
            "none" => {}
            "loopback" => rules.push(ProxyRule::Loopback),
            "private" => rules.push(ProxyRule::Private),
            _ => rules.push(parse_net(entry)?),
        }
    }
    Ok(rules)
}

fn parse_net(entry: &str) -> Result<ProxyRule, String> {
    let (addr, prefix) = match entry.split_once('/') {
        Some((addr, prefix)) => (addr, Some(prefix)),
        None => (entry, None),
    };
    let ip: IpAddr = addr
        .parse()
        .map_err(|_| format!("TRUSTED_PROXIES: {entry:?} is not an IP address or CIDR block"))?;
    let max = if ip.is_ipv4() { 32 } else { 128 };
    let prefix = match prefix {
        None => max,
        Some(text) => text
            .parse::<u8>()
            .ok()
            .filter(|bits| *bits <= max)
            .ok_or_else(|| format!("TRUSTED_PROXIES: {entry:?} has an invalid prefix length"))?,
    };
    Ok(ProxyRule::Net(ip, prefix))
}

fn canonical(ip: IpAddr) -> IpAddr {
    match ip {
        IpAddr::V6(v6) => v6.to_ipv4_mapped().map_or(ip, IpAddr::V4),
        IpAddr::V4(_) => ip,
    }
}

fn in_net(ip: IpAddr, net: IpAddr, prefix: u8) -> bool {
    match (ip, net) {
        (IpAddr::V4(a), IpAddr::V4(b)) => {
            let mask = if prefix == 0 {
                0
            } else {
                u32::MAX << (32 - u32::from(prefix))
            };
            u32::from(a) & mask == u32::from(b) & mask
        }
        (IpAddr::V6(a), IpAddr::V6(b)) => {
            let mask = if prefix == 0 {
                0
            } else {
                u128::MAX << (128 - u32::from(prefix))
            };
            u128::from(a) & mask == u128::from(b) & mask
        }
        _ => false,
    }
}

fn is_private(ip: IpAddr) -> bool {
    match ip {
        IpAddr::V4(v4) => {
            v4.is_private() || in_net(ip, IpAddr::V4(Ipv4Addr::new(100, 64, 0, 0)), 10)
        }
        // fc00::/7 unique local, fe80::/10 link local.
        IpAddr::V6(_) => {
            in_net(
                ip,
                IpAddr::V6(Ipv6Addr::new(0xfc00, 0, 0, 0, 0, 0, 0, 0)),
                7,
            ) || in_net(
                ip,
                IpAddr::V6(Ipv6Addr::new(0xfe80, 0, 0, 0, 0, 0, 0, 0)),
                10,
            )
        }
    }
}

pub(crate) fn is_trusted(rules: &[ProxyRule], ip: IpAddr) -> bool {
    let ip = canonical(ip);
    rules.iter().any(|rule| match rule {
        ProxyRule::Loopback => ip.is_loopback(),
        ProxyRule::Private => is_private(ip),
        ProxyRule::Net(net, prefix) => in_net(ip, canonical(*net), *prefix),
    })
}

/// Parses one `X-Forwarded-For` entry: a bare address, `[v6]`, `[v6]:port` or `v4:port`.
fn parse_entry(entry: &str) -> Option<IpAddr> {
    let entry = entry.trim();
    if let Ok(ip) = entry.parse::<IpAddr>() {
        return Some(ip);
    }
    if let Ok(sock) = entry.parse::<SocketAddr>() {
        return Some(sock.ip());
    }
    entry
        .strip_prefix('[')
        .and_then(|rest| rest.strip_suffix(']'))
        .and_then(|inner| inner.parse().ok())
}

/// The client address for a request from `peer` carrying these `X-Forwarded-For` values.
pub(crate) fn resolve<'a>(
    rules: &[ProxyRule],
    peer: IpAddr,
    forwarded: impl Iterator<Item = &'a str>,
) -> IpAddr {
    let peer = canonical(peer);
    if !is_trusted(rules, peer) {
        return peer;
    }
    let entries: Vec<&str> = forwarded.flat_map(|value| value.split(',')).collect();
    let mut client = peer;
    for entry in entries.iter().rev() {
        let Some(ip) = parse_entry(entry).map(canonical) else {
            // A malformed hop: stop at the last address we could trust.
            break;
        };
        client = ip;
        if !is_trusted(rules, ip) {
            break;
        }
    }
    client
}

/// Rewrites forwarding headers from the connection's peer address. Requests without
/// `ConnectInfo` (in-process tests) are left as they are.
pub(crate) async fn normalize(
    State(app): State<AppState>,
    mut request: Request<Body>,
    next: Next,
) -> Response {
    let peer = request
        .extensions()
        .get::<ConnectInfo<SocketAddr>>()
        .map(|info| canonical(info.0.ip()));
    if let Some(peer) = peer {
        let rules = &app.inner.config.trusted_proxies;
        let headers = request.headers();
        let client = resolve(
            rules,
            peer,
            headers.get_all(XFF).iter().filter_map(|v| v.to_str().ok()),
        );
        let trusted = is_trusted(rules, peer);
        let headers = request.headers_mut();
        headers.remove(XFF);
        if let Ok(value) = HeaderValue::from_str(&client.to_string()) {
            headers.insert(XFF, value);
        }
        if !trusted {
            headers.remove(XFP);
        }
        request.extensions_mut().insert(PeerAddr(peer));
    }
    next.run(request).await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ip(text: &str) -> IpAddr {
        text.parse().unwrap()
    }

    fn defaults() -> Vec<ProxyRule> {
        parse_rules(None).unwrap()
    }

    #[test]
    fn an_untrusted_peer_cannot_choose_its_address() {
        let got = resolve(&defaults(), ip("203.0.113.9"), ["1.2.3.4"].into_iter());
        assert_eq!(got, ip("203.0.113.9"));
    }

    #[test]
    fn a_trusted_proxy_yields_the_right_most_untrusted_hop() {
        // The client spoofed 1.2.3.4; Caddy appended the real address.
        let got = resolve(
            &defaults(),
            ip("172.18.0.3"),
            ["1.2.3.4, 198.51.100.7"].into_iter(),
        );
        assert_eq!(got, ip("198.51.100.7"));
    }

    #[test]
    fn chained_trusted_proxies_are_skipped() {
        let got = resolve(
            &defaults(),
            ip("127.0.0.1"),
            ["198.51.100.7", "10.0.0.2"].into_iter(),
        );
        assert_eq!(got, ip("198.51.100.7"));
    }

    #[test]
    fn a_malformed_hop_stops_at_the_last_trusted_address() {
        let got = resolve(&defaults(), ip("10.0.0.1"), ["garbage"].into_iter());
        assert_eq!(got, ip("10.0.0.1"));
    }

    #[test]
    fn ports_brackets_and_mapped_addresses_are_understood() {
        assert_eq!(parse_entry("[2001:db8::1]:443"), Some(ip("2001:db8::1")));
        assert_eq!(parse_entry("198.51.100.7:1234"), Some(ip("198.51.100.7")));
        assert!(is_trusted(&defaults(), ip("::ffff:192.168.1.10")));
    }

    #[test]
    fn rules_parse_cidr_and_none() {
        let rules = parse_rules(Some("none, 203.0.113.0/24, 2001:db8::/32")).unwrap();
        assert!(is_trusted(&rules, ip("203.0.113.200")));
        assert!(!is_trusted(&rules, ip("127.0.0.1")));
        assert!(is_trusted(&rules, ip("2001:db8:1::5")));
        assert!(parse_rules(Some("10.0.0.0/33")).is_err());
        assert!(parse_rules(Some("proxy.local")).is_err());
        assert!(parse_rules(Some("none")).unwrap().is_empty());
    }

    #[test]
    fn private_ranges_include_cgnat_and_ula() {
        let rules = parse_rules(Some("private")).unwrap();
        assert!(is_trusted(&rules, ip("100.100.1.1")));
        assert!(is_trusted(&rules, ip("fd12::1")));
        assert!(!is_trusted(&rules, ip("8.8.8.8")));
    }
}
