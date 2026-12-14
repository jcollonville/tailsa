#!/bin/sh
# Tailsa guided installer.
#
#   mkdir tailsa && cd tailsa
#   curl -fsSLO https://raw.githubusercontent.com/jcollonville/tailsa/main/deploy/install.sh
#   sh install.sh
#
# It walks through every step and checks each one before going on. A step that
# fails stops the script, which says what to fix and offers to retry:
#
#    1. prerequisites (Docker, Compose, curl)
#    2. domain name and DNS
#    3. Docker project name and ports: finds the ports already in use and offers free
#       ones; when 80/443 are taken by nginx or Apache, offers to go through them
#    4. configuration (.env, generated secrets)
#    5. start the containers
#    6. HTTPS: Caddy's automatic certificate, or an nginx/Apache site written by the
#       script with a certbot certificate, or your own reverse proxy (checked)
#    7. Tesla developer application (client ID and secret, checked with Tesla)
#    8. Tailsa administrator account
#    9. registration of the application with Tesla
#   10. Tesla account sign-in (in the browser)
#   11. virtual key on the car
#
# Safe to run again at any time: finished steps are detected and skipped, so a
# second run resumes where the first one stopped, or just checks the install.
# Optional environment: TAILSA_INSTALL_DIR, TAILSA_RAW (where to download the
# Compose files), TAILSA_SERVER_VERSION and TAILSA_WEB_IMAGE (default: latest).
set -eu

REPO_RAW="${TAILSA_RAW:-https://raw.githubusercontent.com/jcollonville/tailsa/main/deploy}"
DIR="${TAILSA_INSTALL_DIR:-$(pwd)}"
TOTAL=11

# ---------------------------------------------------------------------------
# Output
# ---------------------------------------------------------------------------
if [ -t 1 ] && [ "${NO_COLOR:-}" = "" ]; then
    B=$(printf '\033[1m') DIM=$(printf '\033[2m') R=$(printf '\033[31m') G=$(printf '\033[32m')
    Y=$(printf '\033[33m') C=$(printf '\033[36m') N=$(printf '\033[0m')
else
    B='' DIM='' R='' G='' Y='' C='' N=''
fi

say() { printf '%s\n' "$*"; }
step() { printf '\n%s[%s/%s] %s%s\n' "$B$C" "$1" "$TOTAL" "$2" "$N"; }
ok() { printf '  %s✔%s %s\n' "$G" "$N" "$*"; }
info() { printf '  %s•%s %s\n' "$C" "$N" "$*"; }
warn() { printf '  %s!%s %s\n' "$Y" "$N" "$*"; }
fail() { printf '  %s✘ %s%s\n' "$R" "$*" "$N"; }
hint() { printf '    %s%s%s\n' "$DIM" "$*" "$N"; }
die() { printf '\n%serror:%s %s\n' "$R" "$N" "$*" >&2; exit 1; }

# Root needs no sudo; anyone else gets it for the system changes they agree to.
if [ "$(id -u)" = 0 ]; then SUDO=''; else SUDO=sudo; fi

TMP=$(mktemp -d)
cleanup() {
    stty echo </dev/tty 2>/dev/null || true
    rm -rf "$TMP"
}
trap cleanup EXIT
trap 'exit 130' INT TERM
chmod 700 "$TMP"
: > "$TMP/cookies"

# ---------------------------------------------------------------------------
# Input (from the terminal, even when the script itself comes from a pipe)
# ---------------------------------------------------------------------------
[ -r /dev/tty ] || die "this installer is interactive: run it from a terminal (sh install.sh)"

ask() {
    _prompt=$1 _default=${2:-}
    if [ -n "$_default" ]; then printf '  %s?%s %s %s[%s]%s: ' "$B" "$N" "$_prompt" "$DIM" "$_default" "$N" >/dev/tty
    else printf '  %s?%s %s: ' "$B" "$N" "$_prompt" >/dev/tty; fi
    IFS= read -r _answer </dev/tty || _answer=
    _answer=$(printf '%s' "$_answer" | sed -e 's/^[[:space:]]*//' -e 's/[[:space:]]*$//')
    [ -n "$_answer" ] || _answer=$_default
    printf '%s' "$_answer"
}

ask_secret() {
    printf '  %s?%s %s: ' "$B" "$N" "$1" >/dev/tty
    stty -echo </dev/tty 2>/dev/null || true
    IFS= read -r _answer </dev/tty || _answer=
    stty echo </dev/tty 2>/dev/null || true
    printf '\n' >/dev/tty
    printf '%s' "$_answer"
}

# confirm "question" [y|n] -> 0 for yes
confirm() {
    _def=${2:-y}
    if [ "$_def" = y ]; then _a=$(ask "$1 (Y/n)" ""); else _a=$(ask "$1 (y/N)" ""); fi
    [ -n "$_a" ] || _a=$_def
    case $_a in [Yy]*|[Oo]*) return 0 ;; *) return 1 ;; esac
}

# Called when a blocking check failed: retry (return) or stop the installer.
retry_or_quit() {
    say ""
    _a=$(ask "${1:-Fix the problem above, then press Enter to check again} (q to quit)" "")
    case $_a in
        q|Q|quit|exit)
            say ""
            say "Stopped. Run ${B}sh install.sh${N} again when it is fixed: finished steps are skipped."
            exit 1
            ;;
    esac
}

pause() { ask "${1:-Press Enter to continue}" "" >/dev/null; }

open_url() {
    _url=$1
    if [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] && command -v xdg-open >/dev/null 2>&1; then
        xdg-open "$_url" >/dev/null 2>&1 &
    elif [ "$(uname -s)" = Darwin ] && command -v open >/dev/null 2>&1; then
        open "$_url" >/dev/null 2>&1 || true
    fi
}

# ---------------------------------------------------------------------------
# Helpers
# ---------------------------------------------------------------------------
random_hex() {
    if command -v openssl >/dev/null 2>&1; then openssl rand -hex "$1"
    else od -An -N"$1" -tx1 /dev/urandom | tr -d ' \n'; fi
}

random_password() {
    # 20 characters, no look-alikes, safe in JSON and shells.
    LC_ALL=C tr -dc 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789' </dev/urandom | head -c 20
}

json_escape() { printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'; }

# json_field <file> <name>: first string value of "name" in a compact JSON body.
json_field() { sed -n "s/.*\"$2\":\"\\([^\"]*\\)\".*/\\1/p" "$1" | head -n 1; }

has_ctrl() { printf '%s' "$1" | LC_ALL=C grep -q '[[:cntrl:]]'; }

env_get() { [ -f .env ] && sed -n "s/^$1=//p" .env | tail -n 1 | sed -e 's/^"\(.*\)"$/\1/' -e "s/^'\(.*\)'\$/\1/"; }

# env_set KEY VALUE: replace the last assignment of KEY in .env, or append it.
env_set() {
    if grep -q "^$1=" .env 2>/dev/null; then
        (umask 077; awk -v k="$1" -v v="$2" 'BEGIN { FS = "=" } $1 == k { print k "=" v; next } { print }' .env > .env.tmp)
        cat .env.tmp > .env && rm -f .env.tmp
    else
        printf '%s=%s\n' "$1" "$2" >> .env
    fi
}

audience_for() {
    case $1 in
        eu) echo "https://fleet-api.prd.eu.vn.cloud.tesla.com" ;;
        na) echo "https://fleet-api.prd.na.vn.cloud.tesla.com" ;;
        cn) echo "https://fleet-api.prd.cn.vn.cloud.tesla.cn" ;;
    esac
}

region_of() {
    case $1 in
        *prd.eu.*) echo eu ;;
        *prd.na.*) echo na ;;
        *prd.cn.*) echo cn ;;
    esac
}

valid_domain() {
    printf '%s' "$1" | grep -Eq '^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$'
}

resolve_host() {
    if command -v getent >/dev/null 2>&1; then
        getent ahosts "$1" 2>/dev/null | awk '{ print $1 }' | sort -u
    elif command -v dig >/dev/null 2>&1; then
        { dig +short A "$1"; dig +short AAAA "$1"; } 2>/dev/null | grep -E '^[0-9a-fA-F:.]+$' | sort -u
    elif command -v host >/dev/null 2>&1; then
        host "$1" 2>/dev/null | awk '/has (IPv6 )?address/ { print $NF }' | sort -u
    elif command -v nslookup >/dev/null 2>&1; then
        nslookup "$1" 2>/dev/null | awk '/^Address/ && NR > 2 { print $NF }' | sort -u
    else
        echo "?"
    fi
}

# --- Ports. scan_ports lists every TCP port in use on the host: listening sockets, plus
# ports Docker publishes (not always visible as sockets), minus this project's own.
scan_ports() {
    {
        if command -v ss >/dev/null 2>&1; then ss -Hltn 2>/dev/null | awk '{ print $4 }'
        elif command -v netstat >/dev/null 2>&1; then netstat -ltn 2>/dev/null | awk 'NR > 2 { print $4 }'
        fi
        $DOCKER ps --format '{{.Ports}}' 2>/dev/null | tr ',' '\n' | sed -n 's/.*:\([0-9][0-9]*\)->.*/\1/p'
    } | sed -n -e 's/.*[^0-9]\([0-9][0-9]*\)$/\1/p' -e 's/^\([0-9][0-9]*\)$/\1/p' | sort -un > "$TMP/ports"
    : > "$TMP/ours"
    if [ -n "$PROJECT" ]; then
        $DOCKER ps --filter "label=com.docker.compose.project=$PROJECT" --format '{{.Ports}}' 2>/dev/null \
            | tr ',' '\n' | sed -n 's/.*:\([0-9][0-9]*\)->.*/\1/p' | sort -un > "$TMP/ours"
    fi
}

port_busy() { grep -qx "$1" "$TMP/ports" && ! grep -qx "$1" "$TMP/ours"; }

# port_owner <port>: who listens there, as well as we can tell without root.
port_owner() {
    _c=$($DOCKER ps --format '{{.Names}} {{.Ports}}' 2>/dev/null | grep -E "[:.]$1->" | awk '{ print $1 }' | head -n 1)
    if [ -n "$_c" ]; then echo "Docker container $_c"; return; fi
    _n=$(ss -Hltnp "sport = :$1" 2>/dev/null | sed -n 's/.*users:(("\([^"]*\)".*/\1/p' | head -n 1)
    [ -n "$_n" ] || _n=$($SUDO -n ss -Hltnp "sport = :$1" 2>/dev/null | sed -n 's/.*users:(("\([^"]*\)".*/\1/p' | head -n 1)
    case $_n in
        nginx*) echo nginx; return ;;
        apache2*|httpd*) echo apache; return ;;
        ?*) echo "$_n"; return ;;
    esac
    for _s in nginx apache2 httpd caddy traefik haproxy lighttpd; do
        if systemctl is-active --quiet "$_s" 2>/dev/null; then
            case $_s in apache2|httpd) echo apache ;; *) echo "$_s" ;; esac
            return
        fi
    done
    echo "another program"
}

# free_port <from> [taken]: first port from <from> that nobody uses (and is not <taken>).
free_port() {
    _p=$1
    while port_busy "$_p" || [ "$_p" = "${2:-}" ]; do _p=$((_p + 1)); done
    echo "$_p"
}

# ask_port <question> <default> [taken] -> a free port number
ask_port() {
    while :; do
        _v=$(ask "$1" "$2")
        case $_v in ''|*[!0-9]*) fail "enter a port number" >/dev/tty; continue ;; esac
        if [ "$_v" -lt 1 ] || [ "$_v" -gt 65535 ]; then fail "a port is between 1 and 65535" >/dev/tty; continue; fi
        if port_busy "$_v"; then fail "port $_v is used by $(port_owner "$_v")" >/dev/tty; continue; fi
        if [ "$_v" = "${3:-}" ]; then fail "port $_v is already taken by the previous answer" >/dev/tty; continue; fi
        echo "$_v"
        return
    done
}

PROJECT='' LOCAL_TLS=443
DOCKER=dockerDOCKER=docker
dc() {
    if [ -n "$PROJECT" ]; then $DOCKER compose -p "$PROJECT" "$@"; else $DOCKER compose "$@"; fi
}

container_of() { dc ps -q "$1" 2>/dev/null | head -n 1; }

container_status() {
    _id=$(container_of "$1")
    [ -n "$_id" ] || { echo missing; return; }
    $DOCKER inspect --format '{{.State.Status}}/{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$_id" 2>/dev/null || echo missing
}

# --- Tailsa API, reached through Caddy on this host with the real certificate.
JAR="$TMP/cookies"
api() {
    # api METHOD PATH [json-body-file] -> body in $TMP/body, HTTP status on stdout
    _method=$1 _path=$2 _data=${3:-}
    set -- -sS --max-time 30 -o "$TMP/body" -w '%{http_code}' \
        -b "$JAR" -c "$JAR" -H "Origin: https://$DOMAIN" -H 'Accept: application/json' -X "$_method"
    if [ -n "$LOCAL_TLS" ]; then set -- "$@" --connect-to "$DOMAIN:443:127.0.0.1:$LOCAL_TLS"; fi
    if [ -n "${CSRF:-}" ]; then set -- "$@" -H "X-CSRF-Token: $CSRF"; fi
    if [ -n "$_data" ]; then set -- "$@" -H 'Content-Type: application/json' --data-binary "@$_data"; fi
    _c=$(curl "$@" "https://$DOMAIN$_path" 2>"$TMP/curl.err") || true
    printf '%s' "${_c:-000}"
}

api_error() { _e=$(json_field "$TMP/body" error); [ -n "$_e" ] && printf '%s' "$_e" || head -c 300 "$TMP/body"; }

# connection_step <id> -> "state detail" from the last GET /api/v1/connection
connection_step() {
    sed -n "s/.*\"id\":\"$1\",\"optional\":[a-z]*,\"state\":\"\\([a-z]*\\)\",\"detail\":\"\\([a-z_]*\\)\".*/\\1 \\2/p" "$TMP/connection" | head -n 1
}

refresh_connection() {
    _code=$(api GET /api/v1/connection)
    if [ "$_code" = 401 ] || [ "$_code" = 403 ]; then
        sign_in_quiet || return 1
        _code=$(api GET /api/v1/connection)
    fi
    [ "$_code" = 200 ] || return 1
    # One step object per line, so each step's fields can be read on its own line.
    sed 's/{"index":/\
{"index":/g' "$TMP/body" > "$TMP/connection"
}

ADMIN_USER='' ADMIN_PASS='' ADMIN_TOTP=''
sign_in_quiet() {
    CSRF=''
    : > "$JAR"
    _code=$(api GET /api/v1/session)
    [ "$_code" = 200 ] || return 1
    CSRF=$(json_field "$TMP/body" csrf)
    printf '{"username":"%s","password":"%s","totp":"%s"}' \
        "$(json_escape "$ADMIN_USER")" "$(json_escape "$ADMIN_PASS")" "$(json_escape "$ADMIN_TOTP")" > "$TMP/login.json"
    _code=$(api POST /api/v1/session "$TMP/login.json")
    rm -f "$TMP/login.json"
    [ "$_code" = 200 ] || return 1
    grep -q '"admin":true' "$TMP/body"
}

# ---------------------------------------------------------------------------
say ""
say "${B}Tailsa installer${N}  ${DIM}(self-hosted logbook for Tesla cars)${N}"
say "${DIM}Install directory: $DIR${N}"
mkdir -p "$DIR"
cd "$DIR"
HAD_ENV=''
[ -f .env ] && HAD_ENV=1

# ===========================================================================
step 1 "Prerequisites"
# ===========================================================================
case $(uname -m) in
    x86_64|amd64|aarch64|arm64) ok "architecture $(uname -m)" ;;
    *) die "unsupported architecture $(uname -m): images are published for amd64 and arm64" ;;
esac

while ! command -v curl >/dev/null 2>&1; do
    fail "curl is not installed"
    hint "Debian/Ubuntu: sudo apt install curl    Fedora: sudo dnf install curl"
    retry_or_quit
done
ok "curl"

while ! command -v docker >/dev/null 2>&1; do
    fail "Docker is not installed"
    if [ "$(uname -s)" = Linux ] && confirm "Install Docker now with the official script (get.docker.com, needs sudo)?" y; then
        curl -fsSL https://get.docker.com -o "$TMP/get-docker.sh" && $SUDO sh "$TMP/get-docker.sh" \
            || fail "Docker installation failed (see the messages above)"
        continue
    fi
    hint "Install Docker Engine: https://docs.docker.com/engine/install/"
    retry_or_quit
done

while :; do
    if docker info >/dev/null 2>&1; then DOCKER=docker; break; fi
    if docker info 2>&1 | grep -qi 'permission denied' && command -v sudo >/dev/null 2>&1; then
        warn "your user cannot talk to Docker; using sudo for Docker commands"
        hint "to avoid it next time: sudo usermod -aG docker \"\$USER\" then log out and back in"
        if sudo docker info >/dev/null 2>&1; then DOCKER="sudo docker"; break; fi
    fi
    fail "the Docker daemon is not running or not reachable"
    hint "start it: sudo systemctl enable --now docker"
    retry_or_quit
done
ok "Docker $($DOCKER version --format '{{.Server.Version}}' 2>/dev/null || echo '')"

while ! dc version >/dev/null 2>&1; do
    fail "the Docker Compose plugin (docker compose) is missing"
    hint "Debian/Ubuntu: sudo apt install docker-compose-plugin"
    hint "https://docs.docker.com/compose/install/linux/"
    retry_or_quit
done
ok "Docker Compose $(dc version --short 2>/dev/null || echo '')"

for f in docker-compose.yml Caddyfile check-env.sh; do
    while [ ! -s "$f" ]; do
        if curl -fsSL "$REPO_RAW/$f" -o "$f.part" && mv "$f.part" "$f"; then
            ok "downloaded $f"
        else
            rm -f "$f.part"
            fail "could not download $REPO_RAW/$f"
            hint "check the internet connection of this machine"
            retry_or_quit
        fi
    done
done

# ===========================================================================
step 2 "Domain name"
# ===========================================================================
DOMAIN=$(env_get TESLA_DOMAIN || true)
if [ -n "$DOMAIN" ]; then
    ok "domain $DOMAIN (from .env)"
else
    say "  Tailsa needs a public domain name pointing at this machine (A/AAAA record),"
    say "  with ports 80 and 443 forwarded to it from the internet: Let's Encrypt checks"
    say "  them for the HTTPS certificate, and Tesla's servers fetch your public key there."
    while :; do
        DOMAIN=$(ask "Domain name (e.g. tesla.example.com)" "")
        DOMAIN=$(printf '%s' "$DOMAIN" | sed -e 's#^[a-zA-Z]*://##' -e 's#/.*$##' | tr 'A-Z' 'a-z')
        if valid_domain "$DOMAIN"; then break; fi
        fail "\"$DOMAIN\" is not a valid host name: enter the name only, like tesla.example.com"
    done
fi

while :; do
    addrs=$(resolve_host "$DOMAIN" || true)
    if [ "$addrs" = "?" ]; then
        warn "no DNS tool (getent, dig, host, nslookup) to check $DOMAIN; the HTTPS step will tell"
        break
    fi
    if [ -n "$addrs" ]; then
        ok "$DOMAIN resolves to $(printf '%s' "$addrs" | tr '\n' ' ')"
        break
    fi
    fail "$DOMAIN does not resolve to any address"
    hint "create an A record (IPv4) and/or AAAA record (IPv6) for $DOMAIN at your DNS provider,"
    hint "pointing at the public address of this machine. New records can take a few minutes."
    retry_or_quit "Press Enter to check DNS again"
done

public_ip=$(curl -4 -fsS --max-time 6 https://api.ipify.org 2>/dev/null || true)
if [ -n "$public_ip" ] && [ "${addrs:-?}" != "?" ]; then
    if printf '%s\n' "$addrs" | grep -qxF "$public_ip"; then
        ok "it matches the public IPv4 address of this machine ($public_ip)"
    else
        warn "this machine goes out to the internet from $public_ip, which $DOMAIN does not point to"
        hint "fine if the router forwards ports 80/443 of that address to this machine, or if the"
        hint "domain points to an IPv6 address of this machine. The HTTPS step checks it for real."
    fi
fi

# ===========================================================================
step 3 "Docker project and ports"
# ===========================================================================
if [ -z "$HAD_ENV" ]; then
    (
        umask 077
        {
            echo "# Written by install.sh. Keep this file private: it holds secrets."
            echo "# The Tesla client ID/secret and the admin account are stored in the database"
            echo "# (the secret encrypted), not here."
        } > .env
    )
fi
chmod 600 .env

# --- Project name: Docker names containers <project>-<service>-1 and volumes <project>_<name>.
normalize_name() { printf '%s' "$1" | tr 'A-Z' 'a-z' | tr -cd 'a-z0-9_-'; }
project_dirs() {
    $DOCKER ps -a --filter "label=com.docker.compose.project=$1" \
        --format '{{.Label "com.docker.compose.project.working_dir"}}' 2>/dev/null | sort -u
}
project_elsewhere() { project_dirs "$1" | grep -vxF "$(pwd)" | head -n 1; }
project_volumes() { $DOCKER volume ls -q --filter "label=com.docker.compose.project=$1" 2>/dev/null; }

PROJECT=$(env_get COMPOSE_PROJECT_NAME || true)
if [ -z "$PROJECT" ]; then
    here=$($DOCKER ps -a --filter "label=com.docker.compose.project.working_dir=$(pwd)" \
        --format '{{.Label "com.docker.compose.project"}}' 2>/dev/null | head -n 1)
    if [ -n "$here" ]; then
        PROJECT=$here
        ok "the containers in this directory belong to the project \"$PROJECT\": keeping it"
    elif [ -n "$HAD_ENV" ] && [ -n "$(env_get POSTGRES_PASSWORD || true)" ]; then
        PROJECT=$(normalize_name "$(basename "$(pwd)")")
        ok "existing install: keeping the project name \"$PROJECT\" (its volumes carry it)"
    else
        say "  Docker names the containers and volumes after a project name"
        say "  (containers <name>-tailsa-server-1, <name>-caddy-1…, volumes <name>_postgres…)."
        def=tailsa i=2
        while [ -n "$(project_elsewhere "$def")" ] || [ -n "$(project_volumes "$def")" ]; do
            def=tailsa-$i i=$((i + 1))
        done
        [ "$def" = tailsa ] || info "\"tailsa\" is already used on this machine: proposing \"$def\""
        while :; do
            PROJECT=$(ask "Project name" "$def")
            if ! printf '%s' "$PROJECT" | grep -Eq '^[a-z0-9][a-z0-9_-]{0,62}$'; then
                fail "lowercase letters, digits, - and _, starting with a letter or a digit"
                continue
            fi
            other=$(project_elsewhere "$PROJECT")
            if [ -n "$other" ]; then fail "the project \"$PROJECT\" is already used by the containers of $other"; continue; fi
            if [ -n "$(project_volumes "$PROJECT")" ]; then
                warn "Docker volumes of a project \"$PROJECT\" already exist (data of an earlier install?)"
                confirm "Reuse them (their database, keys and certificates)?" n || continue
            fi
            break
        done
    fi
    env_set COMPOSE_PROJECT_NAME "$PROJECT"
fi
ok "Docker project \"$PROJECT\": containers $PROJECT-tailsa-server-1, $PROJECT-tailsa-web-1, $PROJECT-caddy-1,"
hint "$PROJECT-postgres-1, $PROJECT-backup-1; volumes ${PROJECT}_postgres, ${PROJECT}_logger-data…"

# --- Ports and HTTPS mode.
#   caddy     Caddy publishes HTTP/HTTPS (80/443, or other ports the router forwards to) and
#             gets the certificate itself.
#   nginx     nginx / Apache on this host do TLS (certbot) and forward to Caddy on a
#   apache    local plain-HTTP port.
#   external  a reverse proxy configured by the user forwards to that local port.
write_mode() {
    env_set TAILSA_PROXY "$MODE"
    env_set TAILSA_HTTP_PORT "$HTTP_BIND"
    env_set TAILSA_HTTPS_PORT "$HTTPS_BIND"
    if [ "$MODE" = caddy ]; then
        env_set TAILSA_SITE_ADDRESS "$DOMAIN"
        env_set TAILSA_CADDY_TRUSTED_PROXIES 127.0.0.1/32
    else
        env_set TAILSA_SITE_ADDRESS ":80"
        env_set TAILSA_CADDY_TRUSTED_PROXIES private_ranges
    fi
}

host_web_server() {
    # nginx or Apache installed on the host itself (not in a container).
    if systemctl is-active --quiet nginx 2>/dev/null; then echo nginx
    elif systemctl is-active --quiet apache2 2>/dev/null || systemctl is-active --quiet httpd 2>/dev/null; then echo apache
    fi
}

choose_mode() {
    scan_ports
    b80='' b443=''
    if port_busy 80; then b80=$(port_owner 80); fi
    if port_busy 443; then b443=$(port_owner 443); fi
    if [ -z "$b80$b443" ]; then
        MODE=caddy HTTP_BIND=80 HTTPS_BIND=443
        ok "ports 80 and 443 are free: Caddy will serve Tailsa and get its HTTPS certificate"
        write_mode
        return
    fi
    [ -z "$b80" ] || warn "port 80 is used by $b80"
    [ -z "$b443" ] || warn "port 443 is used by $b443"
    srv=''
    case "$b80 $b443" in *"Docker container"*) ;; *) srv=$(host_web_server) ;; esac
    say ""
    say "  Tesla and Let's Encrypt reach $DOMAIN on the standard ports 80 and 443 only,"
    say "  so whatever answers there must lead to Tailsa. Choose how:"
    say ""
    n=1 opts=''
    if [ -n "$srv" ]; then
        say "    $n) through $srv, already running here (recommended): the installer adds a site"
        say "       for $DOMAIN forwarding to Tailsa, and a Let's Encrypt certificate (certbot)"
        opts="$opts $n:$srv" n=$((n + 1))
    fi
    say "    $n) the bundled Caddy on other ports of this machine; your router forwards the public"
    say "       ports 80 and 443 to them (the program on 80/443 here is not public)"
    opts="$opts $n:caddy" n=$((n + 1))
    say "    $n) a reverse proxy I configure myself (Traefik, Nginx Proxy Manager, a proxy on"
    say "       another machine…): Tailsa listens on a local HTTP port"
    opts="$opts $n:external" n=$((n + 1))
    say "    $n) I stop the program on 80/443 myself, then check again"
    opts="$opts $n:recheck"
    while :; do
        a=$(ask "Choice" 1)
        case $a in ''|*[!0-9]*) pick='' ;; *) pick=$(printf '%s\n' $opts | sed -n "s/^$a://p") ;; esac
        [ -n "$pick" ] && break
        fail "answer with a number from the list"
    done
    case $pick in
        recheck)
            retry_or_quit "Press Enter once ports 80 and 443 are free"
            choose_mode
            return
            ;;
        caddy)
            MODE=caddy
            HTTP_BIND=$(ask_port "Port on this machine for HTTP (the router forwards public port 80 to it)" "$(free_port 8080)")
            HTTPS_BIND=$(ask_port "Port on this machine for HTTPS (the router forwards public port 443 to it)" \
                "$(free_port 8443 "$HTTP_BIND")" "$HTTP_BIND")
            say ""
            say "  On your router (NAT / port forwarding), forward to this machine:"
            say "      public TCP 80  -> port $HTTP_BIND        public TCP 443 -> port $HTTPS_BIND"
            say "      (and UDP 443 -> $HTTPS_BIND for HTTP/3, optional)"
            pause "Press Enter once it is done"
            ;;
        *)
            MODE=$pick
            p=$(ask_port "Local port where Tailsa listens for the proxy (plain HTTP)" "$(free_port 8080)")
            bind=127.0.0.1:$p
            if [ "$MODE" = external ] && ! confirm "Does that proxy run on this machine?" y; then
                bind=$p
                warn "port $p (plain HTTP) will be reachable from the network: let only the proxy reach it"
            fi
            HTTP_BIND=$bind
            # Caddy does no TLS in this mode; its HTTPS port stays closed, on loopback.
            HTTPS_BIND=127.0.0.1:$(free_port $((p + 1)) "$p")
            ;;
    esac
    write_mode
}

MODE=$(env_get TAILSA_PROXY || true)
HTTP_BIND=$(env_get TAILSA_HTTP_PORT || true)
HTTPS_BIND=$(env_get TAILSA_HTTPS_PORT || true)
if [ -z "$MODE" ] && [ -n "$HAD_ENV" ] && [ -n "$(project_dirs "$PROJECT")" ]; then
    # Install made before these options: Caddy on 80/443.
    MODE=caddy HTTP_BIND=80 HTTPS_BIND=443
    write_mode
fi
if [ -z "$MODE" ]; then
    choose_mode
else
    while :; do
        scan_ports
        conflict=''
        for bind in "$HTTP_BIND" "$HTTPS_BIND"; do
            port=${bind##*:}
            if port_busy "$port"; then conflict="$conflict port $port ($(port_owner "$port"))"; fi
        done
        [ -z "$conflict" ] && break
        fail "already in use by another program:$conflict"
        if confirm "Choose the ports and the HTTPS mode again?" y; then choose_mode; break; fi
        retry_or_quit "Free the port, then press Enter to check again"
    done
fi
case $MODE in
    caddy) ok "HTTPS by Caddy; host ports HTTP ${HTTP_BIND}, HTTPS ${HTTPS_BIND}" ;;
    external) ok "HTTPS by your reverse proxy, forwarding to Tailsa on ${HTTP_BIND}" ;;
    *) ok "HTTPS by $MODE (certbot), forwarding to Tailsa on ${HTTP_BIND}" ;;
esac

# ===========================================================================
step 4 "Configuration"
# ===========================================================================
[ -z "$HAD_ENV" ] || ok ".env exists: keeping it and adding what is missing"

[ -n "$(env_get TESLA_DOMAIN || true)" ] || env_set TESLA_DOMAIN "$DOMAIN"
[ -n "$(env_get TESLA_PUBLIC_BASE_URL || true)" ] || env_set TESLA_PUBLIC_BASE_URL "https://$DOMAIN"

TZ_VALUE=$(env_get TESLA_TIMEZONE || true)
if [ -z "$TZ_VALUE" ]; then
    host_tz=${TZ:-}
    [ -n "$host_tz" ] || host_tz=$(timedatectl show -p Timezone --value 2>/dev/null || true)
    [ -n "$host_tz" ] || host_tz=$(cat /etc/timezone 2>/dev/null || true)
    [ -n "$host_tz" ] || host_tz=Europe/Paris
    while :; do
        TZ_VALUE=$(ask "Time zone for statistics" "$host_tz")
        if [ ! -d /usr/share/zoneinfo ] || [ -f "/usr/share/zoneinfo/$TZ_VALUE" ]; then break; fi
        fail "unknown time zone \"$TZ_VALUE\" (use a name like Europe/Paris or America/New_York)"
    done
    env_set TESLA_TIMEZONE "$TZ_VALUE"
fi
ok "time zone $TZ_VALUE"

[ -n "$(env_get POSTGRES_PASSWORD || true)" ] || env_set POSTGRES_PASSWORD "$(random_hex 24)"
[ -n "$(env_get TAILSA_SERVER_VERSION || true)" ] || env_set TAILSA_SERVER_VERSION "${TAILSA_SERVER_VERSION:-latest}"
[ -n "$(env_get TAILSA_WEB_IMAGE || true)" ] || env_set TAILSA_WEB_IMAGE "${TAILSA_WEB_IMAGE:-ghcr.io/jcollonville/tailsa-web:latest}"
[ -n "$(env_get BACKUP_KEEP_DAYS || true)" ] || env_set BACKUP_KEEP_DAYS 14
# Known setup code: the installer answers the first-run wizard itself.
SETUP_CODE=$(env_get TESLA_SETUP_CODE || true)
if [ -z "$SETUP_CODE" ]; then
    SETUP_CODE=$(random_hex 12 | tr 'a-f' 'A-F' | sed 's/\(....\)/\1-/g; s/-$//')
    env_set TESLA_SETUP_CODE "$SETUP_CODE"
fi
mkdir -p backups
chmod 700 backups

while ! sh ./check-env.sh .env >"$TMP/check" 2>&1; do
    fail "the image versions in .env are not valid:"
    sed 's/^/    /' "$TMP/check"
    hint "edit $DIR/.env (TAILSA_SERVER_VERSION, TAILSA_WEB_IMAGE), for example latest"
    retry_or_quit
done
ok "secrets generated, .env written (mode 600)"
info "images: server $(env_get TAILSA_SERVER_VERSION), web $(env_get TAILSA_WEB_IMAGE)"

# ===========================================================================
step 5 "Start Tailsa"
# ===========================================================================
while ! dc pull --quiet 2>"$TMP/pull.err"; do
    fail "could not download the images"
    sed 's/^/    /' "$TMP/pull.err" | tail -n 8
    hint "check the internet connection, and the image versions in .env"
    retry_or_quit
done
ok "images downloaded"

while ! dc up -d --remove-orphans 2>"$TMP/up.err"; do
    fail "could not start the containers"
    sed 's/^/    /' "$TMP/up.err" | tail -n 12
    retry_or_quit
done
ok "containers started"

wait_healthy() {
    # wait_healthy <service> <seconds>
    _svc=$1 _limit=$2 _t=0
    while [ "$_t" -lt "$_limit" ]; do
        _s=$(container_status "$_svc")
        case $_s in
            running/healthy|running/none) return 0 ;;
            restarting/*|exited/*|dead/*) return 1 ;;
        esac
        sleep 2
        _t=$((_t + 2))
    done
    return 1
}

for svc in postgres tailsa-server tailsa-web caddy; do
    while ! wait_healthy "$svc" 120; do
        fail "$svc did not start ($(container_status "$svc"))"
        dc logs --no-color --tail 25 "$svc" 2>/dev/null | sed 's/^/    /'
        hint "the log lines above usually say why; then: docker compose up -d"
        retry_or_quit
        dc up -d >/dev/null 2>&1 || true
    done
    ok "$svc is running"
done

# ===========================================================================
step 6 "HTTPS"
# ===========================================================================
# https_ok: Tailsa itself answers https://DOMAIN with a valid certificate, through this host
# (LOCAL_TLS = local port to connect to) or through the public address (LOCAL_TLS empty).
https_ok() {
    set -- -fsS --max-time 8
    if [ -n "$LOCAL_TLS" ]; then set -- "$@" --connect-to "$DOMAIN:443:127.0.0.1:$LOCAL_TLS"; fi
    _b=$(curl "$@" "https://$DOMAIN/healthz" 2>/dev/null) || return 1
    [ "$_b" = ok ] || [ "$_b" = setup ]
}

# Through the host's web server on port 80 (follows its redirect to HTTPS once there is one).
http_proxy_ok() {
    _b=$(curl -fsSL --max-time 8 --connect-to "$DOMAIN:80:127.0.0.1:80" --connect-to "$DOMAIN:443:127.0.0.1:443" \
        "http://$DOMAIN/healthz" 2>/dev/null) || return 1
    [ "$_b" = ok ] || [ "$_b" = setup ]
}

offer_firewall() {
    if command -v ufw >/dev/null 2>&1 && systemctl is-active --quiet ufw 2>/dev/null; then
        if ! $SUDO ufw status 2>/dev/null | grep -Eq '^(443(/tcp)?|80,443/tcp|Nginx Full|Nginx HTTPS|Apache Full|Apache Secure|WWW Full|WWW Secure)[[:space:]]+ALLOW'; then
            if confirm "The ufw firewall is active and does not allow HTTPS: allow TCP 80 and 443?" y; then
                $SUDO ufw allow 80/tcp >/dev/null && $SUDO ufw allow 443/tcp >/dev/null && ok "ufw: TCP 80 and 443 allowed"
            fi
        fi
    elif systemctl is-active --quiet firewalld 2>/dev/null; then
        if ! $SUDO firewall-cmd --list-services 2>/dev/null | grep -qw https; then
            if confirm "firewalld is active and does not allow HTTPS: allow http and https?" y; then
                $SUDO firewall-cmd --permanent --add-service=http --add-service=https >/dev/null \
                    && $SUDO firewall-cmd --reload >/dev/null && ok "firewalld: http and https allowed"
            fi
        fi
    fi
}

MARK="# Managed by the Tailsa installer (install.sh). certbot adds the TLS lines."

# install_site <file> <generated>: writes our site file, or updates the port in one written
# before (certbot has edited it since, so it is not rewritten). Refuses a foreign file.
install_site() {
    if $SUDO test -f "$1"; then
        if ! $SUDO grep -qF "$MARK" "$1"; then
            fail "$1 already exists and was not written by this installer"
            hint "rename or remove it, or choose \"a reverse proxy I configure myself\""
            return 1
        fi
        $SUDO sed -i -E "s#(http|ws)://127\.0\.0\.1:[0-9]+#\1://127.0.0.1:$PORT#g" "$1"
        ok "site file $1 kept (port checked)"
    else
        $SUDO install -m 644 "$2" "$1"
        ok "site file $1 written"
    fi
}

setup_nginx() {
    if [ -d /etc/nginx/sites-available ] && [ -d /etc/nginx/sites-enabled ]; then
        SITE_CONF=/etc/nginx/sites-available/tailsa-$DOMAIN.conf
        _link=/etc/nginx/sites-enabled/tailsa-$DOMAIN.conf
    else
        SITE_CONF=/etc/nginx/conf.d/tailsa-$DOMAIN.conf _link=''
    fi
    _others=$($SUDO grep -rlsE "server_name[^;]*[[:space:]]$DOMAIN[[:space:];]" /etc/nginx 2>/dev/null \
        | grep -v "tailsa-$DOMAIN.conf" || true)
    if [ -n "$_others" ] && ! $SUDO test -f "$SITE_CONF"; then
        warn "$DOMAIN is already configured in nginx: $(printf '%s' "$_others" | tr '\n' ' ')"
        hint "nginx would use only one of them; remove the other server block for $DOMAIN"
        confirm "Add the Tailsa site anyway?" n || return 1
    fi
    _map=tailsa_$(printf '%s' "$PROJECT" | tr -c 'a-z0-9\n' '_')_upgrade
    _v6=''
    [ -f /proc/net/if_inet6 ] && _v6="    listen [::]:80;"
    cat > "$TMP/site.conf" <<NGINX
$MARK
# Tailsa at https://$DOMAIN -> Caddy on 127.0.0.1:$PORT (project $PROJECT).
map \$http_upgrade \$$_map {
    default upgrade;
    ''      close;
}

server {
    listen 80;
$_v6
    server_name $DOMAIN;
    client_max_body_size 64m;

    location / {
        proxy_pass http://127.0.0.1:$PORT;
        proxy_http_version 1.1;
        proxy_set_header Host \$host;
        proxy_set_header X-Real-IP \$remote_addr;
        proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header X-Forwarded-Host \$host;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection \$$_map;
        proxy_read_timeout 1h;
        proxy_send_timeout 1h;
        proxy_buffering off;
    }
}
NGINX
    install_site "$SITE_CONF" "$TMP/site.conf" || return 1
    [ -z "$_link" ] || $SUDO ln -sf "$SITE_CONF" "$_link"
    if ! $SUDO nginx -t >"$TMP/conftest" 2>&1; then
        fail "nginx refuses the configuration:"
        sed 's/^/    /' "$TMP/conftest" | tail -n 8
        return 1
    fi
    $SUDO systemctl reload nginx 2>/dev/null || $SUDO nginx -s reload
    ok "nginx reloaded"
}

setup_apache() {
    if [ -d /etc/apache2/sites-available ]; then
        SITE_CONF=/etc/apache2/sites-available/tailsa-$DOMAIN.conf _svc=apache2 _ctl=apache2ctl
    else
        SITE_CONF=/etc/httpd/conf.d/tailsa-$DOMAIN.conf _svc=httpd _ctl=apachectl
    fi
    cat > "$TMP/site.conf" <<APACHE
$MARK
# Tailsa at https://$DOMAIN -> Caddy on 127.0.0.1:$PORT (project $PROJECT).
<VirtualHost *:80>
    ServerName $DOMAIN
    ProxyRequests Off
    ProxyPreserveHost On
    ProxyTimeout 3600
    LimitRequestBody 67108864
    RequestHeader set X-Forwarded-Proto "expr=%{REQUEST_SCHEME}"
    RewriteEngine On
    RewriteCond %{HTTP:Upgrade} =websocket [NC]
    RewriteRule ^/(.*) ws://127.0.0.1:$PORT/\$1 [P,L]
    ProxyPass / http://127.0.0.1:$PORT/
    ProxyPassReverse / http://127.0.0.1:$PORT/
</VirtualHost>
APACHE
    install_site "$SITE_CONF" "$TMP/site.conf" || return 1
    if [ "$_svc" = apache2 ]; then
        $SUDO a2enmod -q proxy proxy_http proxy_wstunnel headers rewrite >/dev/null
        $SUDO a2ensite -q "tailsa-$DOMAIN" >/dev/null
    fi
    if ! $SUDO "$_ctl" configtest >"$TMP/conftest" 2>&1; then
        fail "Apache refuses the configuration:"
        sed 's/^/    /' "$TMP/conftest" | tail -n 8
        return 1
    fi
    $SUDO systemctl reload "$_svc"
    ok "Apache reloaded"
}

ensure_certbot() {
    while ! $SUDO certbot plugins 2>/dev/null | grep -q "^\* $MODE"; do
        fail "certbot with its $MODE plugin is not installed"
        _pkg="certbot python3-certbot-$MODE"
        _cmd=''
        if command -v apt-get >/dev/null 2>&1; then _cmd="apt-get update -q && apt-get install -y $_pkg"
        elif command -v dnf >/dev/null 2>&1; then _cmd="dnf install -y $_pkg"
        elif command -v yum >/dev/null 2>&1; then _cmd="yum install -y $_pkg"
        fi
        if [ -n "$_cmd" ] && confirm "Install it now ($_pkg)?" y; then
            $SUDO sh -c "$_cmd" >"$TMP/pkg" 2>&1 || { tail -n 5 "$TMP/pkg" | sed 's/^/    /'; fail "installation failed"; retry_or_quit; }
            continue
        fi
        hint "install certbot and its $MODE plugin: https://certbot.eff.org/instructions"
        retry_or_quit
    done
    ok "certbot and its $MODE plugin"
}

get_certificate() {
    EMAIL=$(env_get TAILSA_ACME_EMAIL || true)
    if [ -z "$EMAIL" ]; then
        EMAIL=$(ask "Email for Let's Encrypt expiry notices (optional, empty for none)" "")
        env_set TAILSA_ACME_EMAIL "${EMAIL:-none}"
    fi
    set -- "--$MODE" -d "$DOMAIN" --non-interactive --agree-tos --keep-until-expiring --redirect
    if [ -n "$EMAIL" ] && [ "$EMAIL" != none ]; then set -- "$@" -m "$EMAIL"; else set -- "$@" --register-unsafely-without-email; fi
    info "certbot asks Let's Encrypt for a certificate for $DOMAIN…"
    if $SUDO certbot "$@" >"$TMP/certbot" 2>&1; then return 0; fi
    fail "certbot could not get the certificate:"
    grep -vE '^\s*$|^Saving debug log' "$TMP/certbot" | tail -n 10 | sed 's/^/    /'
    hint "Let's Encrypt must reach http://$DOMAIN on port 80 of this machine:"
    hint "- the DNS record of $DOMAIN points at this machine's public address"
    hint "- the router forwards TCP 80 and 443 to this machine; the firewall lets them in"
    return 1
}

check_renewal() {
    if systemctl list-timers --all 2>/dev/null | grep -q certbot || [ -f /etc/cron.d/certbot ]; then
        ok "certbot renews the certificate automatically"
    else
        warn "no automatic certbot renewal found"
        hint "add one: echo '0 3 * * * root certbot renew --quiet' | sudo tee /etc/cron.d/certbot"
    fi
}

case $MODE in
caddy)
    LOCAL_TLS=${HTTPS_BIND##*:}
    if [ "$HTTPS_BIND" = 443 ]; then ports_text="ports 80/443"; else ports_text="public ports 80/443 (forwarded to $HTTP_BIND/$HTTPS_BIND)"; fi
    info "Caddy asks Let's Encrypt for a certificate for $DOMAIN; this proves that the"
    info "$ports_text reach this machine from the internet (up to 3 minutes)…"
    while :; do
        t=0
        while [ "$t" -lt 180 ] && ! https_ok; do sleep 5; t=$((t + 5)); done
        if https_ok; then ok "valid HTTPS certificate for $DOMAIN (renewed by Caddy)"; break; fi
        fail "no certificate for $DOMAIN yet"
        dc logs --no-color --tail 200 caddy 2>/dev/null | grep -iE 'error|fail|challenge|timeout|refused' \
            | tail -n 6 | cut -c1-300 | sed 's/^/    /'
        hint "Let's Encrypt could not reach this machine at http://$DOMAIN (port 80) or https (443)."
        hint "- the DNS record of $DOMAIN must point at the public address of this network"
        if [ "$HTTPS_BIND" = 443 ]; then
            hint "- the router must forward TCP 80 and 443 to this machine"
        else
            hint "- the router must forward public TCP 80 to port $HTTP_BIND and 443 to port $HTTPS_BIND here"
        fi
        hint "- a cloud firewall / security group must allow them (Docker ports bypass ufw)"
        hint "- several failures in a row: Let's Encrypt waits before retrying (rate limit)"
        retry_or_quit "Press Enter to restart Caddy and try again"
        dc restart caddy >/dev/null 2>&1 || true
    done
    ;;
nginx|apache)
    PORT=${HTTP_BIND##*:}
    say "  The installer configures $MODE on this machine (it needs sudo for that):"
    say "  a site for $DOMAIN forwarding to Tailsa on 127.0.0.1:$PORT, then a certificate."
    while ! $SUDO true; do fail "sudo is needed to configure $MODE"; retry_or_quit; done
    offer_firewall
    while ! "setup_$MODE"; do retry_or_quit; done
    env_set TAILSA_PROXY_CONF "$SITE_CONF"
    while ! http_proxy_ok; do
        fail "$MODE does not forward http://$DOMAIN to Tailsa"
        hint "check $SITE_CONF, and that no other site of $MODE answers for $DOMAIN"
        retry_or_quit
    done
    ok "$MODE forwards $DOMAIN to Tailsa"
    LOCAL_TLS=443
    if https_ok; then
        ok "a valid certificate for $DOMAIN is already in place"
    else
        ensure_certbot
        while ! get_certificate; do retry_or_quit "Press Enter to run certbot again"; done
        while ! https_ok; do
            fail "https://$DOMAIN does not reach Tailsa after certbot"
            hint "check the TLS server block certbot wrote in $SITE_CONF"
            retry_or_quit
        done
        ok "valid HTTPS certificate for $DOMAIN"
    fi
    check_renewal
    ;;
external)
    PORT=${HTTP_BIND##*:}
    say ""
    say "  Configure your reverse proxy for ${B}https://$DOMAIN${N}:"
    say "    - target          http://127.0.0.1:$PORT (or this machine's address, port $PORT)"
    say "    - certificate     valid for $DOMAIN, on the public port 443 (Tesla requires it)"
    say "    - every path      /, /api, /auth, /.well-known… all go to the target"
    say "    - headers         keep Host; set X-Forwarded-For and X-Forwarded-Proto: https"
    say "    - WebSocket       allow the Upgrade (/api/v1/ws), with a long read timeout"
    say ""
    say "  ${DIM}nginx example:  location / { proxy_pass http://127.0.0.1:$PORT; proxy_http_version 1.1;${N}"
    say "  ${DIM}  proxy_set_header Host \$host; proxy_set_header X-Forwarded-For \$proxy_add_x_forwarded_for;${N}"
    say "  ${DIM}  proxy_set_header X-Forwarded-Proto https; proxy_set_header Upgrade \$http_upgrade;${N}"
    say "  ${DIM}  proxy_set_header Connection \"upgrade\"; proxy_read_timeout 1h; }${N}"
    pause "Press Enter once the proxy is configured"
    while :; do
        LOCAL_TLS=443
        https_ok && break
        LOCAL_TLS=''
        https_ok && break
        fail "https://$DOMAIN does not reach Tailsa with a valid certificate"
        hint "test it: curl https://$DOMAIN/healthz should print \"setup\" or \"ok\""
        retry_or_quit
    done
    ok "your proxy serves Tailsa at https://$DOMAIN with a valid certificate"
    ;;
esac

while :; do
    set -- -fsS --max-time 8
    if [ -n "$LOCAL_TLS" ]; then set -- "$@" --connect-to "$DOMAIN:443:127.0.0.1:$LOCAL_TLS"; fi
    if curl "$@" "https://$DOMAIN/.well-known/appspecific/com.tesla.3p.public-key.pem" 2>/dev/null \
        | grep -q 'BEGIN PUBLIC KEY'; then
        ok "Tesla public key served at https://$DOMAIN/.well-known/appspecific/com.tesla.3p.public-key.pem"
        break
    fi
    fail "the Tesla public key is not served"
    dc logs --no-color --tail 20 tailsa-server 2>/dev/null | sed 's/^/    /'
    retry_or_quit
done

if curl -fsS --max-time 8 -o /dev/null "https://$DOMAIN/healthz" 2>/dev/null; then
    ok "https://$DOMAIN answers through the public address"
else
    warn "this machine cannot reach https://$DOMAIN through its public address"
    hint "common at home (the router does not loop back) and harmless if the certificate was issued"
fi

# ===========================================================================
# Setup state: 200 = the first-run wizard is waiting, 404 = done.
# ===========================================================================
setup_state() {
    _c=$(api GET /api/v1/setup)
    case $_c in
        200) echo pending ;;
        404) echo done ;;
        *) echo "unreachable ($_c)" ;;
    esac
}
SETUP=$(setup_state)
while [ "$SETUP" != pending ] && [ "$SETUP" != done ]; do
    fail "the Tailsa server does not answer over HTTPS: $SETUP"
    dc logs --no-color --tail 20 tailsa-server 2>/dev/null | sed 's/^/    /'
    retry_or_quit
    SETUP=$(setup_state)
done
NEEDS_TESLA=false NEEDS_ADMIN=false
if [ "$SETUP" = pending ]; then
    api GET /api/v1/setup >/dev/null
    grep -q '"tesla":true' "$TMP/body" && NEEDS_TESLA=true
    grep -q '"admin":true' "$TMP/body" && NEEDS_ADMIN=true
fi

# ===========================================================================
step 7 "Tesla developer application"
# ===========================================================================
CLIENT_ID='' CLIENT_SECRET='' REGION=''
if [ "$NEEDS_TESLA" != true ]; then
    ok "already configured"
else
    REGION=$(env_get TAILSA_REGION || true)
    [ -n "$REGION" ] || REGION=$(region_of "$(env_get TESLA_FLEET_AUDIENCE || true)")
    if [ -z "$(audience_for "${REGION:-x}")" ]; then
        say "  Region of your Tesla account (where the car was delivered):"
        say "    eu = Europe, Middle East, Africa    na = Americas, Asia-Pacific (not China)    cn = China"
        while :; do
            REGION=$(ask "Region (eu, na or cn)" "eu" | tr 'A-Z' 'a-z')
            [ -n "$(audience_for "$REGION")" ] && break
            fail "answer eu, na or cn"
        done
        env_set TAILSA_REGION "$REGION"
    fi
    AUDIENCE=$(audience_for "$REGION")
    ok "Tesla region $REGION"
    if [ "$REGION" = cn ]; then PORTAL=https://developer.tesla.cn/; TOKEN_URL=https://auth.tesla.cn/oauth2/v3/token
    else PORTAL=https://developer.tesla.com/en_US/dashboard; TOKEN_URL=https://fleet-auth.prd.vn.cloud.tesla.com/oauth2/v3/token; fi
    say ""
    say "  Tailsa talks to your car through Tesla's Fleet API, with your own (free) Tesla"
    say "  developer application. Sign in with your Tesla account at:"
    say ""
    say "      ${B}$PORTAL${N}"
    say ""
    say "  and create an application (\"Create Application\") with these values:"
    say ""
    say "    ${B}Application name${N}      anything WITHOUT the word \"tesla\" (Tesla refuses it), e.g. Tailsa Home"
    say "    ${B}Description/purpose${N}   Personal logbook of my own vehicles (self-hosted)"
    say "    ${B}OAuth grant type${N}      Authorization code and machine-to-machine"
    say "    ${B}Allowed origin${N}        ${C}https://$DOMAIN${N}"
    say "    ${B}Allowed redirect URI${N}  ${C}https://$DOMAIN/auth/callback${N}"
    say "    ${B}Allowed returned URL${N}  (leave empty)"
    say "    ${B}Scopes${N}                Vehicle Information, Vehicle Location,"
    say "                          Vehicle Commands, Vehicle Charging Management"
    say ""
    say "  Tesla may ask for billing details: personal use stays within the free monthly credit."
    say "  When the application is created, open it (\"View details\" > \"Credentials & APIs\")"
    say "  and copy the Client ID and the Client Secret."
    open_url "$PORTAL"
    say ""
    while :; do
        CLIENT_ID=$(ask "Client ID" "")
        CLIENT_SECRET=$(ask_secret "Client Secret (hidden)")
        if [ -z "$CLIENT_ID" ] || [ -z "$CLIENT_SECRET" ]; then fail "both values are required"; continue; fi
        if has_ctrl "$CLIENT_ID$CLIENT_SECRET"; then fail "the values contain control characters; copy them again"; continue; fi
        info "checking the credentials with Tesla…"
        printf '%s' "$CLIENT_ID" > "$TMP/cid"
        printf '%s' "$CLIENT_SECRET" > "$TMP/csec"
        code=$(curl -sS --max-time 20 -o "$TMP/token" -w '%{http_code}' \
            --data-urlencode grant_type=client_credentials \
            --data-urlencode "client_id@$TMP/cid" \
            --data-urlencode "client_secret@$TMP/csec" \
            --data-urlencode "scope=openid vehicle_device_data" \
            --data-urlencode "audience=$AUDIENCE" \
            "$TOKEN_URL" 2>"$TMP/curl.err") || true
        code=${code:-000}
        rm -f "$TMP/cid" "$TMP/csec"
        if [ "$code" = 200 ] && grep -q '"access_token"' "$TMP/token"; then
            rm -f "$TMP/token"
            ok "Tesla accepted the client ID and secret"
            break
        fi
        why=$(json_field "$TMP/token" error_description)
        [ -n "$why" ] || why=$(json_field "$TMP/token" error)
        rm -f "$TMP/token"
        if [ "$code" = 000 ]; then
            fail "could not reach Tesla ($TOKEN_URL): $(cat "$TMP/curl.err")"
            retry_or_quit "Press Enter to try again"
        else
            fail "Tesla refused these credentials (HTTP $code${why:+: $why})"
            hint "copy the Client ID and Client Secret again from the application's Credentials page;"
            hint "a newly created application can take a minute to become active."
        fi
    done
fi

# ===========================================================================
step 8 "Tailsa administrator account"
# ===========================================================================
if [ "$SETUP" = pending ]; then
    if [ "$NEEDS_ADMIN" = true ]; then
        say "  This is the account you will use to sign in to Tailsa."
        while :; do
            ADMIN_USER=$(ask "User name" "admin")
            printf '%s' "$ADMIN_USER" | grep -Eq '^[A-Za-z0-9._-]{2,64}$' && break
            fail "2 to 64 letters, digits, dots, hyphens or underscores"
        done
        while :; do
            ADMIN_PASS=$(ask_secret "Password, 12 characters or more (empty = generate one)")
            if [ -z "$ADMIN_PASS" ]; then
                ADMIN_PASS=$(random_password)
                say ""
                say "    Generated password: ${B}$ADMIN_PASS${N}"
                say "    ${Y}Write it down now (password manager): it is not stored anywhere else.${N}"
                pause "Press Enter once it is saved"
                break
            fi
            if has_ctrl "$ADMIN_PASS"; then fail "no control characters (tab…) please"; continue; fi
            if [ "$(printf '%s' "$ADMIN_PASS" | wc -m)" -lt 12 ]; then fail "at least 12 characters"; continue; fi
            again=$(ask_secret "Password again")
            [ "$again" = "$ADMIN_PASS" ] && break
            fail "the passwords do not match"
        done
    fi
    while :; do
        printf '{"code":"%s","domain":"%s","region":"%s","client_id":"%s","client_secret":"%s","username":"%s","password":"%s","password_again":"%s"}' \
            "$SETUP_CODE" "$DOMAIN" "$REGION" "$(json_escape "$CLIENT_ID")" "$(json_escape "$CLIENT_SECRET")" \
            "$(json_escape "$ADMIN_USER")" "$(json_escape "$ADMIN_PASS")" "$(json_escape "$ADMIN_PASS")" > "$TMP/setup.json"
        code=$(api POST /api/v1/setup "$TMP/setup.json")
        rm -f "$TMP/setup.json"
        [ "$code" = 204 ] && break
        fail "the server refused the setup (HTTP $code): $(api_error)"
        if grep -q 'setup code' "$TMP/body" 2>/dev/null; then
            hint "TESLA_SETUP_CODE in .env differs from the server's: recreating the server container"
            dc up -d --force-recreate tailsa-server >/dev/null 2>&1 || true
            wait_healthy tailsa-server 120 || true
        fi
        retry_or_quit "Press Enter to send it again"
    done
    info "configuration saved; the server restarts in normal mode…"
    t=0
    while [ "$t" -lt 120 ]; do
        [ "$(setup_state)" = done ] && break
        sleep 3; t=$((t + 3))
    done
    while [ "$(setup_state)" != done ]; do
        fail "the server did not leave setup mode"
        dc logs --no-color --tail 25 tailsa-server 2>/dev/null | sed 's/^/    /'
        retry_or_quit
    done
    ok "Tailsa is configured"
fi

if [ -z "$ADMIN_USER" ]; then
    say "  Sign in with the Tailsa administrator account to check the Tesla connection."
fi
while :; do
    if [ -z "$ADMIN_USER" ] || [ -z "$ADMIN_PASS" ]; then
        ADMIN_USER=$(ask "Administrator user name" "admin")
        ADMIN_PASS=$(ask_secret "Password")
    fi
    if sign_in_quiet; then ok "signed in to Tailsa as $ADMIN_USER"; break; fi
    case $(api_error) in
        *"too many"*) fail "too many attempts: wait a few minutes"; retry_or_quit; continue ;;
    esac
    if grep -q '"signed_in":true' "$TMP/body" 2>/dev/null; then
        fail "$ADMIN_USER is not an administrator"
    else
        fail "sign-in refused (wrong user name or password, or two-factor code needed)"
        ADMIN_TOTP=$(ask "Two-factor code, if your account has one (else empty)" "")
    fi
    ADMIN_USER='' ADMIN_PASS=''
done

while ! refresh_connection; do
    fail "could not read the Tesla connection status (HTTP $(api GET /api/v1/connection)): $(api_error)"
    retry_or_quit
done

# ===========================================================================
step 9 "Register the application with Tesla"
# ===========================================================================
set -- $(connection_step partner)
while [ "${1:-}" != done ]; do
    info "registering $DOMAIN with Tesla (Tesla downloads the public key from it)…"
    code=$(api POST /api/v1/connection/partner)
    if [ "$code" = 204 ]; then
        for _ in 1 2 3 4 5; do
            refresh_connection || true
            set -- $(connection_step partner)
            [ "${1:-}" = done ] && break
            sleep 3
        done
        [ "${1:-}" = done ] && break
        ok "Tesla accepted the registration (status: ${2:-pending check})"
        break
    else
        fail "Tesla refused the registration (HTTP $code): $(api_error)"
    fi
    hint "- the application's Allowed origin must be exactly https://$DOMAIN"
    hint "- https://$DOMAIN/.well-known/appspecific/com.tesla.3p.public-key.pem must load from the internet"
    hint "- the application must be created in the Tesla account's region (developer.tesla.cn for China)"
    retry_or_quit
    refresh_connection || true
    set -- $(connection_step partner)
done
ok "application registered with Tesla"

# ===========================================================================
step 10 "Sign in with your Tesla account"
# ===========================================================================
set -- $(connection_step account)
if [ "${1:-}" != done ]; then
    say ""
    say "  This last sign-in happens in your browser (Tesla's sign-in page):"
    say ""
    say "    1. open ${B}${C}https://$DOMAIN/connection${N}"
    say "    2. sign in to Tailsa as ${B}$ADMIN_USER${N}"
    say "    3. click \"Connect the Tesla account\", sign in at Tesla,"
    say "       and ${B}tick every permission${N} Tesla shows (vehicle information, location,"
    say "       commands, charging)"
    say ""
    open_url "https://$DOMAIN/connection"
    info "waiting for the Tesla account (this checks every 5 seconds)…"
fi
last=''
while [ "${1:-}" != done ]; do
    t=0
    while [ "$t" -lt 600 ]; do
        refresh_connection || true
        set -- $(connection_step account)
        [ "${1:-}" = done ] && break
        if [ "${2:-}" != "$last" ]; then
            case ${2:-} in
                missing_scopes) warn "Tesla gave fewer permissions than needed: sign in again and tick them all" ;;
                expired) warn "the Tesla sign-in expired: connect again" ;;
                unreadable) warn "stored Tesla tokens cannot be read: connect again" ;;
            esac
            last=${2:-}
        fi
        sleep 5; t=$((t + 5))
    done
    [ "${1:-}" = done ] && break
    fail "no Tesla account linked yet (${2:-unknown})"
    hint "open https://$DOMAIN/connection, sign in as $ADMIN_USER and connect the Tesla account"
    hint "Tesla says the redirect URI is invalid? Add https://$DOMAIN/auth/callback to the application"
    retry_or_quit "Press Enter to keep waiting"
done
ok "Tesla account linked"

# ===========================================================================
step 11 "Virtual key on the car"
# ===========================================================================
KEY_SKIPPED=''
set -- $(connection_step key)
if [ "${1:-}" != done ]; then
    pair=$(sed -n 's/.*"pair_url":"\([^"]*\)".*/\1/p' "$TMP/connection" | head -n 1)
    [ -n "$pair" ] || pair="https://tesla.com/_ak/$DOMAIN"
    say ""
    say "  Tailsa needs its virtual key on each car (for live data and commands)."
    say "  On the phone that has the Tesla app, near the car, open:"
    say ""
    say "      ${B}${C}$pair${N}"
    say ""
    if command -v qrencode >/dev/null 2>&1; then
        qrencode -t ansiutf8 -m 2 "$pair" | sed 's/^/    /'
    else
        hint "(or scan the QR code shown on https://$DOMAIN/connection)"
    fi
    say "  then approve the key in the Tesla app (and on the car's screen if asked)."
    info "waiting for the key (the car may need to wake up; this checks every 10 seconds)…"
fi
while [ "${1:-}" != done ]; do
    t=0
    while [ "$t" -lt 600 ]; do
        refresh_connection || true
        set -- $(connection_step key)
        [ "${1:-}" = done ] && break
        [ "${2:-}" = no_vehicle ] && break
        sleep 10; t=$((t + 10))
    done
    [ "${1:-}" = done ] && break
    if [ "${2:-}" = no_vehicle ]; then
        fail "the Tesla account has no vehicle visible to Tailsa"
        hint "check that you signed in with the account that owns the car, then connect again"
        hint "on https://$DOMAIN/connection"
    else
        fail "the virtual key is not detected yet (${2:-unknown})"
        hint "approve the key in the Tesla app; wake the car (open the app) so Tailsa sees it"
    fi
    a=$(ask "Enter to keep waiting, l to finish now and pair the key later" "")
    case $a in l|L|later) KEY_SKIPPED=1; break ;; esac
done
if [ -z "$KEY_SKIPPED" ]; then ok "virtual key paired"; fi

# ===========================================================================
say ""
if [ -z "$KEY_SKIPPED" ]; then
    say "${B}${G}Tailsa is installed and running.${N}"
else
    say "${B}${Y}Tailsa is installed and running; the virtual key is still to pair.${N}"
    say "  Pair it from https://$DOMAIN/connection, then run ${B}sh install.sh${N} again to check."
fi
say ""
say "  Open           ${B}${C}https://$DOMAIN${N}  (user ${B}$ADMIN_USER${N})"
case $MODE in
    caddy)
        say "  HTTPS          Caddy, certificate renewed automatically"
        [ "$HTTPS_BIND" = 443 ] || say "  Ports          router: public 80 -> $HTTP_BIND, public 443 -> $HTTPS_BIND"
        ;;
    external) say "  HTTPS          your reverse proxy -> Tailsa on $HTTP_BIND" ;;
    *) say "  HTTPS          $MODE ($SITE_CONF), certbot certificate -> Tailsa on $HTTP_BIND" ;;
esac
say "  Containers     project $PROJECT (docker compose ps, in $DIR)"
say "  Backups        $DIR/backups (daily; copy them off this machine)"
say "  Update         cd $DIR && docker compose pull && docker compose up -d"
say "  Logs           cd $DIR && docker compose logs -f tailsa-server"
say "  Check again    cd $DIR && sh install.sh"
say ""
