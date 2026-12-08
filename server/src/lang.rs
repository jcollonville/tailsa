// Copyright (C) 2026 Jean Collonvillé
// SPDX-License-Identifier: AGPL-3.0-only

//! Language of the few texts the server writes itself: the setup page, the page
//! shown when the image has no web app, and push notifications. Everything else
//! is worded by Tailsa. English is the default; French is the other language.

use axum::http::{HeaderMap, header};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(crate) enum Lang {
    #[default]
    En,
    Fr,
}

impl Lang {
    /// `en` or `fr` (a region such as `fr-CA` is accepted), case-insensitive.
    pub(crate) fn parse(code: &str) -> Option<Self> {
        let base = code.trim().split(['-', '_']).next()?.to_ascii_lowercase();
        match base.as_str() {
            "en" => Some(Self::En),
            "fr" => Some(Self::Fr),
            _ => None,
        }
    }

    /// The browser's preferred supported language from `Accept-Language`
    /// (highest `q` first, order of appearance on ties), English otherwise.
    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn from_accept_language(value: Option<&str>) -> Self {
        let Some(value) = value else {
            return Self::En;
        };
        let mut best: Option<(f32, usize, Self)> = None;
        for (index, item) in value.split(',').enumerate() {
            let mut parts = item.split(';');
            let Some(lang) = parts.next().and_then(Self::parse) else {
                continue;
            };
            let q = parts
                .find_map(|part| part.trim().strip_prefix("q="))
                .and_then(|q| q.trim().parse::<f32>().ok())
                .unwrap_or(1.0);
            if q <= 0.0 {
                continue;
            }
            let better = best.is_none_or(|(best_q, best_index, _)| {
                q > best_q || ((q - best_q).abs() < f32::EPSILON && index < best_index)
            });
            if better {
                best = Some((q, index, lang));
            }
        }
        best.map_or(Self::En, |(_, _, lang)| lang)
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) fn from_headers(headers: &HeaderMap) -> Self {
        Self::from_accept_language(
            headers
                .get(header::ACCEPT_LANGUAGE)
                .and_then(|value| value.to_str().ok()),
        )
    }

    #[cfg_attr(not(test), allow(dead_code))]
    pub(crate) const fn code(self) -> &'static str {
        match self {
            Self::En => "en",
            Self::Fr => "fr",
        }
    }

    /// The English or the French text.
    pub(crate) const fn pick<'a>(self, en: &'a str, fr: &'a str) -> &'a str {
        match self {
            Self::En => en,
            Self::Fr => fr,
        }
    }

    /// A percentage: `80%` in English, `80 %` (narrow no-break space) in French.
    pub(crate) fn percent(self, value: f64) -> String {
        match self {
            Self::En => format!("{value:.0}%"),
            Self::Fr => format!("{value:.0}\u{202f}%"),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::Lang;

    #[test]
    fn the_browser_preference_wins_and_english_is_the_fallback() {
        assert_eq!(Lang::from_accept_language(None), Lang::En);
        assert_eq!(
            Lang::from_accept_language(Some("fr-FR,fr;q=0.9,en;q=0.8")),
            Lang::Fr
        );
        assert_eq!(
            Lang::from_accept_language(Some("de-DE,en;q=0.5,fr;q=0.7")),
            Lang::Fr
        );
        assert_eq!(Lang::from_accept_language(Some("de, ja")), Lang::En);
        assert_eq!(Lang::from_accept_language(Some("fr;q=0, en")), Lang::En);
        assert_eq!(Lang::parse("FR_ca"), Some(Lang::Fr));
        assert_eq!(Lang::parse("es"), None);
    }

    #[test]
    fn percentages_follow_the_language() {
        assert_eq!(Lang::En.percent(80.0), "80%");
        assert_eq!(Lang::Fr.percent(80.0), "80\u{202f}%");
    }
}
