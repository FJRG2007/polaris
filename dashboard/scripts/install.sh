#!/bin/sh
# Polaris dashboard one-command installer AND updater. Run the same line to set
# it up or to update later: it pulls the latest source, adds any new settings to
# .env automatically, rebuilds, and restarts (applying migrations). Nothing else
# to manage.
#
#   curl -fsSL https://raw.githubusercontent.com/FJRG2007/polaris/main/dashboard/scripts/install.sh | sh
#
# One command, no flags, one kind of deployment: the privileged host daemon, the
# in-band self-update, the local Docker host, and the dedicated SSH access the
# dashboard uses to drive the host's Docker Engine are all part of an install.
# There is nothing to opt into, so there is nothing an operator can end up
# without by not knowing the flag for it.
#
# Idempotent: re-running reconciles the stack and never overwrites an existing
# .env. Everything is wrapped in main() so a truncated download cannot execute a
# partial script.
#
# Also the library the updater borrows: sourced with POLARIS_INSTALL_LIB set, it
# defines its helpers and stops short of running main(), so update.sh reconciles
# .env and writes the update command with this exact code instead of a second copy
# of it that could drift. It stays standalone for `curl | sh`, which has no other
# file to read.
set -eu

REPO_URL="${POLARIS_REPO_URL:-https://github.com/FJRG2007/polaris.git}"
# Fixed, $HOME-independent default so the same line resolves to the same place no
# matter who runs it (a user, or root via sudo - which changes $HOME). An already
# running deployment is found via Docker regardless of this (see main).
INSTALL_DIR="${POLARIS_INSTALL_DIR:-/opt/polaris}"

log() { printf 'polaris: %s\n' "$1"; }

# After pulling an existing checkout the installer re-execs the fresh copy of
# itself, which walks the same path again. Only the first pass says so.
log_once() { [ -n "${POLARIS_INSTALL_REEXEC:-}" ] || log "$1"; }

# Running the installer over an existing install is an update; say how to do it
# next time without the download.
update_hint() {
    [ "${1:-}" = 1 ] || return 0
    log "next time, 'polaris update' (or 'plr update') does the same"
}
err() { printf 'polaris: %s\n' "$1" >&2; }

# Durable store for generated deployment secrets. The database lives in a
# persistent Docker volume, but POLARIS_MASTER_KEY (which envelope-encrypts stored
# credentials) lived only in .env - so a deleted or regenerated .env would mint a
# NEW key and orphan every already-encrypted credential in that surviving volume.
# This store keeps those secrets outside .env so they are REUSED across installs:
# only genuinely-new secrets are generated, existing ones are never changed. A
# fixed, $HOME-independent path so sudo and non-sudo runs share one store (writes
# are best-effort; when the path is not writable the Docker-based recovery in
# durable_secret still keeps the key stable). Override with POLARIS_SECRETS_FILE.
SECRETS_STORE="${POLARIS_SECRETS_FILE:-/var/lib/polaris/secrets.env}"

# Echo a remembered secret's value for KEY (empty if the store has none).
recall_secret() {
    [ -f "$SECRETS_STORE" ] || return 0
    sed -n "s/^$1=//p" "$SECRETS_STORE" | head -n1
}

# Persist KEY=VALUE in the store (created 0600), replacing any prior line for KEY.
# Best-effort: if the store path is not writable (e.g. a fixed system path under a
# non-root run), skip silently - the Docker-based recovery still keeps keys stable.
remember_secret() {
    key="$1"
    value="$2"
    dir=$(dirname -- "$SECRETS_STORE")
    { [ -d "$dir" ] || mkdir -p "$dir" 2>/dev/null; } || return 0
    { [ -f "$SECRETS_STORE" ] || : > "$SECRETS_STORE" 2>/dev/null; } || return 0
    chmod 600 "$SECRETS_STORE" 2>/dev/null || true
    tmp=$(mktemp 2>/dev/null) || return 0
    grep -v "^${key}=" "$SECRETS_STORE" 2>/dev/null > "$tmp" || true
    printf '%s=%s\n' "$key" "$value" >> "$tmp"
    cat "$tmp" > "$SECRETS_STORE" 2>/dev/null || true
    rm -f "$tmp"
}

# Generate a random secret of the requested kind.
gen_secret() {
    case "$1" in
        b64_32) openssl rand -base64 32 ;;
        b64_48) openssl rand -base64 48 ;;
        hex_24) openssl rand -hex 24 ;;
    esac
}

# Recover a secret from the currently-running Polaris deployment (its web
# container's environment). Docker volumes are global to the `polaris` compose
# project, so the live master key is identical no matter which directory or user
# runs the installer - reusing it is what stops a fresh .env from orphaning the
# database's encrypted credentials. Empty if Docker is absent or nothing runs.
docker_recover_env() {
    command -v docker >/dev/null 2>&1 || return 0
    cid=$(docker ps -q \
        --filter "label=com.docker.compose.project=polaris" \
        --filter "label=com.docker.compose.service=web" 2>/dev/null | head -n1)
    [ -n "$cid" ] || return 0
    docker inspect "$cid" --format '{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null \
        | sed -n "s/^$1=//p" | head -n1
}

# Return a durable secret for KEY: reuse the remembered value, else adopt the
# value from a Polaris deployment already running on this host, else generate one
# of KIND. Each source is remembered. This is what makes a regenerated .env - or a
# fresh checkout in another directory - recover the SAME master key.
durable_secret() {
    key="$1"
    existing=$(recall_secret "$key")
    if [ -n "$existing" ]; then
        printf '%s' "$existing"
        return 0
    fi
    recovered=$(docker_recover_env "$key")
    if [ -n "$recovered" ]; then
        remember_secret "$key" "$recovered"
        printf '%s' "$recovered"
        return 0
    fi
    value=$(gen_secret "$2")
    remember_secret "$key" "$value"
    printf '%s' "$value"
}

# Seed the durable store from an existing .env: the first run of this hardened
# installer captures the CURRENT master key (and other durable secrets) so a
# later .env loss recovers them instead of minting new ones. Never overwrites a
# value already in the store.
seed_store_from_env() {
    target="$1"
    for key in POLARIS_MASTER_KEY POLARIS_AUTH_SECRET POSTGRES_PASSWORD; do
        [ -n "$(recall_secret "$key")" ] && continue
        cur=$(sed -n "s/^${key}=//p" "$target" | head -n1)
        case "$cur" in "" | REPLACE_ME_*) continue ;; esac
        remember_secret "$key" "$cur"
    done
}

# The host directory of a Polaris deployment already running here (its compose
# working dir, i.e. the `docker/` folder). Used so a bare `curl | sh` updates that
# deployment in place instead of cloning a divergent checkout into $HOME/polaris -
# which, sharing the global Docker volumes, would run a fresh master key against
# the existing database and orphan its encrypted credentials. Empty if none runs.
existing_deployment_dir() {
    command -v docker >/dev/null 2>&1 || return 0
    cid=$(docker ps -q \
        --filter "label=com.docker.compose.project=polaris" \
        --filter "label=com.docker.compose.service=web" 2>/dev/null | head -n1)
    [ -n "$cid" ] || return 0
    docker inspect "$cid" \
        --format '{{index .Config.Labels "com.docker.compose.project.working_dir"}}' 2>/dev/null
}

need() {
    if ! command -v "$1" >/dev/null 2>&1; then
        err "required command not found: $1"
        err "$2"
        exit 1
    fi
}

# Where the Polaris developer CLI (`plr`, served by a Polaris at /cli) is
# installed on this machine, or nothing. It answers to the same two commands
# this installer puts in /usr/local/bin, so the two are not installed side by
# side. Found by the marker its installer writes into every file, never by name:
# this script's own `polaris` must not be mistaken for it. Looked for in the
# account running this and, under sudo, in the account that ran sudo.
developer_cli() {
    for name in polaris plr; do
        found=$(command -v "$name" 2>/dev/null || true)
        if [ -n "$found" ] && [ -f "$found" ] && grep -q "polaris-developer-cli" "$found" 2>/dev/null; then
            printf '%s' "$found"
            return 0
        fi
    done
    homes="$HOME"
    if [ -n "${SUDO_USER:-}" ] && command -v getent >/dev/null 2>&1; then
        homes="$homes $(getent passwd "$SUDO_USER" | cut -d: -f6)"
    fi
    for home in $homes; do
        for marker in "$home/.local/share/polaris-cli/polaris-cli.json" "$home/.local/bin/plr"; do
            if [ -f "$marker" ] && grep -q "polaris-developer-cli" "$marker" 2>/dev/null; then
                printf '%s' "$marker"
                return 0
            fi
        done
    done
    return 1
}

# Resolve the docker compose invocation (v2 plugin only; the legacy v1 binary
# is unsupported). Echoes the base command for the caller to extend.
compose_cmd() {
    if docker compose version >/dev/null 2>&1; then
        echo "docker compose"
    else
        err "'docker compose' (v2) is required but not available"
        err "install Docker Engine with the Compose plugin: https://docs.docker.com/engine/install/"
        exit 1
    fi
}

# Map polaris / polaris.local to loopback on this machine so it resolves even
# without mDNS (the compose `mdns` service advertises polaris.local LAN-wide).
# Best effort and idempotent: needs root, so it warns rather than fails.
setup_hostnames() {
    hosts_file="/etc/hosts"
    marker="# polaris-dashboard"
    entry="127.0.0.1 polaris polaris.local ${marker}"
    if grep -q "$marker" "$hosts_file" 2>/dev/null; then
        return 0
    fi
    if [ -w "$hosts_file" ]; then
        printf '%s\n' "$entry" >> "$hosts_file"
    elif command -v sudo >/dev/null 2>&1; then
        printf '%s\n' "$entry" | sudo tee -a "$hosts_file" >/dev/null 2>&1 || {
            err "could not edit $hosts_file; add manually: $entry"
            return 0
        }
    else
        err "could not add polaris/polaris.local to $hosts_file (need root); add manually:"
        err "  $entry"
        return 0
    fi
    log "mapped polaris and polaris.local to 127.0.0.1 in $hosts_file"
}

# Install the `polaris` (and `plr`) management CLI on the host, baking in this
# deployment's path so `polaris setup`, `polaris logs`, etc. just work. Must run
# from the docker workdir so ../cli resolves; best effort (needs root).
install_cli() {
    src="../cli/polaris"
    [ -f "$src" ] || return 0
    root=$(cd ../.. && pwd)
    tmp=$(mktemp)
    sed "s|__POLARIS_INSTALL_DIR__|${root}|" "$src" > "$tmp"
    dest="/usr/local/bin"
    # 0755 explicitly, NOT `chmod +x`: the installer usually runs as root (directly or
    # via the in-band updater container), and under a restrictive root umask (077) the
    # copied file is 0600 and `+x` only makes it 0700 - a root-only CLI the login user
    # cannot even read ("cannot open .../polaris: Permission denied"). A management CLI
    # must be runnable by the operator, so force world read+execute.
    if [ -w "$dest" ]; then
        cp "$tmp" "$dest/polaris" && chmod 755 "$dest/polaris" && ln -sf "$dest/polaris" "$dest/plr" \
            && log "installed the 'polaris' (and 'plr') command"
    elif command -v sudo >/dev/null 2>&1; then
        sudo cp "$tmp" "$dest/polaris" && sudo chmod 755 "$dest/polaris" && sudo ln -sf "$dest/polaris" "$dest/plr" \
            && log "installed the 'polaris' (and 'plr') command"
    else
        err "could not install the polaris CLI to $dest (need root); copy $src there by hand"
    fi
    rm -f "$tmp"
}

# The two networks the compose file declares as `external`, created before any
# `up` because compose resolves every network of every service it starts BEFORE
# it starts one: a missing external network is a hard error ("network
# polaris-proxy declared as external, but could not be found") that stops the
# whole stack, not just the service that referenced it.
#
# polaris-proxy is also created by hostd at startup, and that is not enough on
# its own: hostd is started BY the same `up` that fails, so on a first install
# nothing has ever created it - and the limited edition has no hostd at all.
# Idempotent; a second create only reports that it already exists.
ensure_networks() {
    # Shared with deployed apps and the edge, for name-based routing.
    docker network create polaris-proxy >/dev/null 2>&1 || true
    # Dedicated web<->hub network a local app joins to reach the web by service
    # DNS.
    docker network create polaris-hub >/dev/null 2>&1 || true
}

# Fill the secrets in a freshly copied .env, in place, using # as the sed
# delimiter so base64 '/' characters pass through untouched.
#
# Every secret gets a placeholder of its own, and that is load-bearing: sed
# substitutes per line, so two keys sharing one placeholder are written the same
# value and each ends up holding a key that belongs to something else.
generate_env() {
    example="$1"
    target="$2"
    # Durable across installs, so a regenerated .env keeps decrypting existing
    # data and keeps the DB password stable. The setup token is intentionally
    # ephemeral (it is inert once an administrator exists).
    master_key=$(durable_secret POLARIS_MASTER_KEY b64_32)
    auth_secret=$(durable_secret POLARIS_AUTH_SECRET b64_48)
    pg_password=$(durable_secret POSTGRES_PASSWORD hex_24)
    setup_token=$(openssl rand -hex 24)
    # And its own for the same reason: it is handed to whatever drives
    # /api/cron/*, while the master key it used to be written from is what
    # envelope-encrypts every credential this instance stores.
    cron_secret=$(durable_secret POLARIS_CRON_SECRET b64_32)

    sed \
        -e "s#REPLACE_ME_openssl_rand_base64_32#${master_key}#" \
        -e "s#REPLACE_ME_long_random_string#${auth_secret}#" \
        -e "s#REPLACE_ME_cron_secret#${cron_secret}#" \
        -e "s#REPLACE_ME_setup_token#${setup_token}#" \
        -e "s#REPLACE_ME_strong_password#${pg_password}#g" \
        "$example" > "$target"

    chmod 600 "$target"
}

# Substitute a known secret placeholder with a value, or echo it unchanged. Keeps
# updates hands-off: new secrets appear automatically. Durable secrets (master
# key, auth secret, DB password) are reused from the store if known, so a key
# that was dropped from .env is restored rather than regenerated. KEY is the .env
# key being filled; PLACEHOLDER is its example value.
materialize() {
    key="$1"
    case "$2" in
        REPLACE_ME_openssl_rand_base64_32) durable_secret "$key" b64_32 ;;
        REPLACE_ME_long_random_string) durable_secret "$key" b64_48 ;;
        REPLACE_ME_cron_secret) durable_secret "$key" b64_32 ;;
        REPLACE_ME_strong_password) durable_secret "$key" hex_24 ;;
        REPLACE_ME_setup_token) openssl rand -hex 24 ;;
        *) printf '%s' "$2" ;;
    esac
}

# Reconcile an existing .env against the example: append any keys that were added
# in a newer version (generating their secrets), so re-running the installer to
# update never requires the user to touch .env by hand. Existing values are kept.
reconcile_env() {
    example="$1"
    target="$2"
    added=""
    while IFS= read -r line; do
        case "$line" in ""|\#*) continue ;; esac
        case "$line" in *=*) ;; *) continue ;; esac
        key=${line%%=*}
        if ! grep -q "^${key}=" "$target" 2>/dev/null; then
            value=$(materialize "$key" "${line#*=}")
            printf '%s=%s\n' "$key" "$value" >> "$target"
            added="$added $key"
        fi
    done < "$example"
    chmod 600 "$target"
    if [ -n "$added" ]; then
        log "added new settings to .env (auto-generated):$added"
    fi
}

# Upsert KEY=VALUE in the env file, replacing any existing line for KEY. The
# value is written verbatim (never through sed), so it may safely contain spaces
# and shell metacharacters - as the generated update command does.
set_env_var() {
    file="$1"
    key="$2"
    value="$3"
    tmp=$(mktemp)
    grep -v "^${key}=" "$file" 2>/dev/null > "$tmp" || true
    printf '%s=%s\n' "$key" "$value" >> "$tmp"
    cat "$tmp" > "$file"
    rm -f "$tmp"
    chmod 600 "$file"
}

# Select the edition by writing the compose profile into .env, so every
# `docker compose` - installer and CLI alike - picks it up. In the full edition
# also write the in-band update command with this host's repo path baked in:
# hostd (in its container) launches a throwaway updater container that
# bind-mounts this repo and the docker socket and re-runs the updater script
# (git pull -> reconcile .env -> pull images -> migrate -> redeploy -> verify).
# Limited clears both so a bare `docker compose up` stays sandboxed.
configure_edition() {
    mode="$1"
    env_file="$2"
    if [ "$mode" = "yes" ]; then
        # The updater's bind-mount source must be the HOST repo path even when
        # this installer runs INSIDE the updater container (where the repo is
        # mounted at /polaris, so `cd ../..` would resolve to the wrong path and
        # corrupt the command on the next self-update). hostd passes the real
        # host path back in as POLARIS_HOST_REPO; on a normal host install it is
        # unset and the working tree is correct.
        host_repo="${POLARIS_HOST_REPO:-$(cd ../.. && pwd)}"
        set_env_var "$env_file" "COMPOSE_PROFILES" "full"
        # Detached (`-d`), with the shared polaris-run volume mounted and the log path
        # passed IN rather than redirected: the updater writes /run/polaris/update.log
        # itself, timestamped, and stamps POLARIS_UPDATE_EXIT=<code> when it ends.
        #
        # Both details exist because the caller is a shell inside hostd. Attached, a
        # `docker run` whose client dies - which is what happens when the update
        # recreates hostd - takes the output redirect with it: the log stopped growing
        # mid-update, no exit marker was ever written, and the dashboard sat on
        # "Updating..." until someone reloaded. Detached and self-logging, the update
        # and its log outlive anything the update itself restarts.
        #
        # The volume carries the compose project prefix, and both web and hostd mount
        # it at /run/polaris - which is where the dashboard reads the log from. No `$`
        # in this value, so Compose never tries to interpolate it.
        #
        # The explicit `docker pull` is there because `docker run` reuses whatever
        # copy of `:latest` the host already has: the updater is the one image no
        # update can refresh (it is what performs the update), so without it a
        # deployment keeps running the updater it was installed with forever, and
        # every fix to the update path lands everywhere except where it is needed.
        #
        # A pull rather than `--pull=always`, so a fetch that fails falls through to
        # the copy already here instead of failing the run outright. A deployment
        # that builds from its own checkout needs no registry at all, and
        # `--pull=always` would take its update button away whenever ghcr.io is
        # unreachable.
        update_cmd="docker rm -f polaris-updater >/dev/null 2>&1; docker pull ghcr.io/fjrg2007/polaris-updater:latest >/dev/null 2>&1 || true; docker run -d --name polaris-updater --rm -e POLARIS_HOST_REPO=${host_repo} -e POLARIS_UPDATE_LOG=/run/polaris/update.log -v /var/run/docker.sock:/var/run/docker.sock -v polaris_polaris-run:/run/polaris -v ${host_repo}:/polaris -w /polaris/dashboard ghcr.io/fjrg2007/polaris-updater:latest sh scripts/update.sh"
        set_env_var "$env_file" "POLARIS_HOSTD_UPDATE_CMD" "$update_cmd"
        log "full edition (privileged host daemon, in-band updates, local Docker host)"
    else
        set_env_var "$env_file" "COMPOSE_PROFILES" ""
        set_env_var "$env_file" "POLARIS_HOSTD_UPDATE_CMD" ""
        log "limited edition (no privileged host daemon)"
    fi
}

# Keep POLARIS_DATABASE_URL's password in lockstep with POSTGRES_PASSWORD so the
# two can never drift apart (the classic P1000 auth failure). Only rewrites a URL
# that targets the bundled `postgres` service; an external database URL is left
# untouched.
sync_database_url() {
    target="$1"
    pg_user=$(sed -n 's/^POSTGRES_USER=//p' "$target" | head -n1)
    pg_pw=$(sed -n 's/^POSTGRES_PASSWORD=//p' "$target" | head -n1)
    pg_db=$(sed -n 's/^POSTGRES_DB=//p' "$target" | head -n1)
    [ -n "$pg_pw" ] || return 0
    current=$(sed -n 's/^POLARIS_DATABASE_URL=//p' "$target" | head -n1)
    case "$current" in *@postgres:5432/*) ;; *) return 0 ;; esac
    desired="postgresql://${pg_user:-polaris}:${pg_pw}@postgres:5432/${pg_db:-polaris}"
    if [ "$current" != "$desired" ]; then
        sed -i "s#^POLARIS_DATABASE_URL=.*#POLARIS_DATABASE_URL=${desired}#" "$target"
        log "kept POLARIS_DATABASE_URL consistent with POSTGRES_PASSWORD"
    fi
}

# Give KEY a secret of its own when it was written as a copy of PEER's.
#
# Earlier releases filled several keys from a single placeholder, and sed
# substitutes per line: every .env they wrote handed one component another
# component's key. Decided by comparing the two values rather than by looking at
# a version, so an .env carried over from one of those installs is repaired too,
# and done here rather than left to the next reinstall - a shared secret only
# ever spreads further. NOTE is printed when the repair fires, for a key that
# something outside this stack also holds.
separate_secret() {
    target="$1"
    key="$2"
    peer="$3"
    note="${4:-}"
    value=$(sed -n "s/^${key}=//p" "$target" | head -n1)
    [ -n "$value" ] || return 0
    other=$(sed -n "s/^${peer}=//p" "$target" | head -n1)
    [ -n "$other" ] || return 0
    [ "$value" = "$other" ] || return 0
    fresh=$(gen_secret b64_32)
    remember_secret "$key" "$fresh"
    set_env_var "$target" "$key" "$fresh"
    log "gave ${key} a secret of its own (it held a copy of ${peer})"
    if [ -n "$note" ]; then
        err "$note"
    fi
}

# Every pair a shared placeholder aliased. Both keys here are handed to something
# else - the media container, an outside scheduler - so each was holding a secret
# it has no business holding: the string that signs this instance's sessions, and
# the one that envelope-encrypts every credential it stores.
#
# The call secret is read only by the two things that mint join tickets, so
# replacing it costs a call in progress and nothing else. The cron secret is held
# by whatever calls /api/cron/*, which is why replacing it says so.
separate_shared_secrets() {
    target="$1"
    separate_secret "$target" POLARIS_CALL_SERVER_API_SECRET POLARIS_AUTH_SECRET
    separate_secret "$target" POLARIS_CRON_SECRET POLARIS_MASTER_KEY \
        "POLARIS_CRON_SECRET changed: give the new value to whatever calls /api/cron/*. The value it held until now WAS this instance's POLARIS_MASTER_KEY, which encrypts every stored credential - rotating the cron secret does not retire that. Treat it as exposed wherever it was configured, and rotate the master key if it ever left this machine."
}

# Whether the web container is serving. Prefers the container healthcheck; on an
# older image that has none, settles for "running and not restarting".
web_ready() {
    id=$(docker compose ps -q web 2>/dev/null)
    [ -n "$id" ] || return 1
    state=$(docker inspect --format '{{.State.Status}}' "$id" 2>/dev/null || echo "")
    health=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$id" 2>/dev/null || echo "")
    if [ -n "$health" ]; then
        [ "$health" = "healthy" ]
    else
        [ "$state" = "running" ]
    fi
}

# Wait up to ~90s for the web service to come up, so a broken deploy fails loudly
# here instead of silently as a 502. Returns 1 if it never becomes ready.
verify_deploy() {
    i=1
    while [ "$i" -le 45 ]; do
        if web_ready; then
            return 0
        fi
        id=$(docker compose ps -q web 2>/dev/null)
        if [ -n "$id" ] && [ "$(docker inspect --format '{{.State.Status}}' "$id" 2>/dev/null)" = "exited" ]; then
            return 1
        fi
        sleep 2
        i=$((i + 1))
    done
    return 1
}

# True once at least one account exists, so the installer can stop advertising the
# first-run setup token after setup is complete. Unknown (DB not reachable / table
# not yet created on a fresh install) counts as "not done" so a genuine first run
# still shows the link.
setup_done() {
    count=$(docker compose exec -T postgres \
        psql -U "${POSTGRES_USER:-polaris}" -d "${POSTGRES_DB:-polaris}" -tAc 'SELECT count(*) FROM "User";' \
        2>/dev/null | tr -d '[:space:]')
    case "$count" in "" | *[!0-9]*) return 1 ;; esac
    [ "$count" -gt 0 ]
}

# Give Let's Encrypt a contact address, taken from the first administrator's account.
#
# The contact is optional to Let's Encrypt; what it refuses is the reserved address
# this used to default to, which left no account registered and no certificate
# issued. The edge now passes a reserved address as none, and one chosen in
# Admin > Domains replaces this. It is the starting value for an install that has
# not chosen one there.
#
# Never overwrites an address that is already set, and does nothing until an
# administrator exists (a fresh install writes it on its first update instead).
# Returns 0 only when it changed something, so the caller knows to restart the edge.
sync_acme_email() {
    target="$1"
    case "$(sed -n 's/^POLARIS_ACME_EMAIL=//p' "$target" | head -n1)" in
        "" | *example.com | REPLACE_ME*) ;;
        *@*.*) return 1 ;;
        *) ;;
    esac
    user=$(sed -n 's/^POSTGRES_USER=//p' "$target" | head -n1)
    db=$(sed -n 's/^POSTGRES_DB=//p' "$target" | head -n1)
    admin=$(docker compose exec -T postgres \
        psql -U "${user:-polaris}" -d "${db:-polaris}" -tAc \
        'SELECT email FROM "User" WHERE "isAdmin" = true AND "bannedAt" IS NULL ORDER BY "createdAt" LIMIT 1' \
        2>/dev/null | tr -d '[:space:]')
    case "$admin" in
        *@*.*) ;;
        *) return 1 ;;
    esac
    set_env_var "$target" "POLARIS_ACME_EMAIL" "$admin"
    log "using $admin as the certificate contact address (Let's Encrypt requires one)"
    return 0
}

# Make POSTGRES_PASSWORD the single source of truth. Postgres only reads
# POSTGRES_PASSWORD when it first initializes its data volume and ignores it ever
# after, so a regenerated .env - or a database role left at some earlier password -
# drifts from what the web presents and authentication fails (P1000). After the
# stack is up, set the bundled role's password to match .env. The local socket
# uses trust auth, so this needs no old password and loses no data. An external
# database (a URL not pointing at the bundled `postgres`) is left untouched.
align_db_password() {
    pw=$(sed -n 's/^POSTGRES_PASSWORD=//p' .env | head -n1)
    [ -n "$pw" ] || return 0
    case "$(sed -n 's/^POLARIS_DATABASE_URL=//p' .env | head -n1)" in
        *@postgres:5432/*) ;;
        *) return 0 ;;
    esac
    user=$(sed -n 's/^POSTGRES_USER=//p' .env | head -n1)
    user=${user:-polaris}
    db=$(sed -n 's/^POSTGRES_DB=//p' .env | head -n1)
    db=${db:-polaris}
    esc=$(printf '%s' "$pw" | sed "s/'/''/g")
    i=1
    while [ "$i" -le 15 ]; do
        if docker compose exec -T postgres pg_isready -U "$user" -d "$db" >/dev/null 2>&1; then
            if docker compose exec -T postgres psql -U "$user" -d "$db" \
                -c "ALTER USER \"$user\" WITH PASSWORD '$esc';" >/dev/null 2>&1; then
                log "aligned the database password with .env"
                return 0
            fi
        fi
        sleep 2
        i=$((i + 1))
    done
    err "could not align the database password automatically; run 'polaris doctor' if the web fails"
}

# The published dashboard image. CI builds and pushes it on every change to the
# release branch, and an install - like an update - deploys what it published rather
# than building the same thing again locally: a source build takes minutes, needs
# build tooling on the host, and produces an image nobody else has.
#
# A build from source is the FALLBACK, for when the registry cannot be reached at
# all. It is deliberately not used to "catch up" with a checkout that is ahead of the
# published image: the image lands minutes after the commit, and the dashboard's
# update check reads the registry (see lib/update-service.ts), so being briefly
# behind a commit that has not been built yet is reported as such and clears itself
# with no rebuild.
WEB_IMAGE_REPO="ghcr.io/fjrg2007/polaris-dashboard"
WEB_IMAGE="${WEB_IMAGE_REPO}:latest"

# HEAD of the checkout (full sha), or empty when this is not a git checkout. Stamped
# into a fallback source build so it reports the commit it came from, exactly as a
# published image does.
# The address this machine's default route leaves from: a local route lookup,
# nothing is sent. Private on a home server, public on most VPSes.
route_address() {
    ip -4 route get 1.1.1.1 2>/dev/null | sed -n 's/.* src \([0-9.]*\).*/\1/p' | head -n1
}

# Whether an IPv4 address is one a phone on the same network uses, rather than
# one the internet does (RFC 1918, CGNAT, link-local, loopback).
is_private_ipv4() {
    printf '%s' "$1" | grep -qE '^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2[0-9]|3[01])\.|100\.(6[4-9]|[7-9][0-9]|1[01][0-9]|12[0-7])\.)'
}

# The first-run links that actually open from where the reader is (BUG-0315):
# the configured address when it is a real one; otherwise the LAN name, and
# this machine's own address - which on a VPS is its public IP, the only one
# that opens from anywhere. `$1` is the token, `$2` POLARIS_APP_URL, `$3` the
# route address (empty to look it up).
setup_links() {
    token=$1; app=${2:-}; addr=${3:-$(route_address)}
    path="/oauth/setup?token=$token"
    case "$app" in
        "" | http://polaris.local | https://polaris.local | *example.com*) ;;
        *) printf '  %s%s\n' "${app%/}" "$path"; return 0 ;;
    esac
    if [ -n "$addr" ] && ! is_private_ipv4 "$addr"; then
        printf '  https://%s%s\n' "$addr" "$path"
        printf '  This is a public server: open the link above from any browser. It warns about\n'
        printf '  the certificate until Polaris has a domain - add one in Admin > Domains.\n'
        printf '  Only the browser that opens this link can reach Polaris on that address.\n'
        return 0
    fi
    printf '  http://polaris.local%s\n' "$path"
    [ -n "$addr" ] && printf '  https://%s%s   (if polaris.local does not open)\n' "$addr" "$path"
    return 0
}

head_sha() {
    command -v git >/dev/null 2>&1 || return 0
    git rev-parse HEAD 2>/dev/null || true
}

main() {
    # No options. An install is an install: everything below is provisioned every
    # time. Arguments are still rejected rather than ignored, so a line copied
    # from an older set of instructions says so instead of quietly installing
    # something other than what it asks for.
    for arg in "$@"; do
        case "$arg" in
            --full | --limited | --ssh)
                err "$arg no longer exists: an install now provisions all of it"
                exit 1 ;;
            *) err "unknown argument: $arg"; exit 1 ;;
        esac
    done

    need docker "install Docker Engine: https://docs.docker.com/engine/install/"
    need openssl "install openssl (used to generate deployment secrets)"
    compose="$(compose_cmd)"

    # The developer CLI and a server do not share a machine: both are `polaris`
    # and `plr`, and one would silently shadow the other. A fresh install stops
    # here and says how to remove the CLI; an existing deployment is still
    # updated - refusing that would strand a running server - with a warning.
    if cli_found=$(developer_cli); then
        if [ -n "$(existing_deployment_dir)" ] || [ -d "$INSTALL_DIR/.git" ]; then
            err "the Polaris developer CLI is installed on this machine ($cli_found)."
            err "its 'polaris' and 'plr' commands collide with this server's; remove it with 'plr uninstall --yes'."
        else
            err "the Polaris developer CLI is installed on this machine ($cli_found)."
            err "a server installs its own 'polaris' and 'plr' commands, and the two would collide."
            err "remove the CLI first with 'plr uninstall --yes', then run this again. Nothing was changed."
            exit 1
        fi
    fi

    # Locate the compose directory: run in place if we are already inside a
    # checkout, otherwise clone (or update) one into the install dir.
    if [ -f "docker/docker-compose.yml" ] && [ -f "docker/.env.example" ]; then
        workdir="docker"
    elif [ -f "docker-compose.yml" ] && [ -f ".env.example" ]; then
        workdir="."
    else
        # Prefer a deployment already running on this host: update IT in place so a
        # bare `curl | sh` (run from any directory or user) never spins up a second,
        # divergent checkout with a fresh master key against the shared volumes.
        running_dir=$(existing_deployment_dir)
        if [ -n "$running_dir" ] && [ -f "$running_dir/docker-compose.yml" ]; then
            INSTALL_DIR=$(cd "$running_dir/../.." && pwd)
            log_once "found the running Polaris deployment at $INSTALL_DIR; updating it in place"
        fi
        need git "install git so the installer can fetch the Polaris repository"
        if [ -d "$INSTALL_DIR/.git" ]; then
            log_once "updating existing checkout in $INSTALL_DIR"
            # The re-exec'd pass runs from what the first pass just pulled.
            [ -n "${POLARIS_INSTALL_REEXEC:-}" ] || git -C "$INSTALL_DIR" pull --ff-only
            # The pull may have updated THIS script. A shell keeps executing the
            # version it already parsed, so any fix in the new installer would only
            # take effect one run later. Re-exec the freshly pulled copy once (a
            # guard env var prevents a loop) so the newest logic always runs now.
            if [ -z "${POLARIS_INSTALL_REEXEC:-}" ] && [ -f "$INSTALL_DIR/dashboard/scripts/install.sh" ]; then
                POLARIS_INSTALL_REEXEC=1
                export POLARIS_INSTALL_REEXEC
                exec sh "$INSTALL_DIR/dashboard/scripts/install.sh" "$@"
            fi
        else
            log "cloning $REPO_URL into $INSTALL_DIR"
            git clone --depth 1 "$REPO_URL" "$INSTALL_DIR"
        fi
        workdir="$INSTALL_DIR/dashboard/docker"
    fi

    cd "$workdir"

    if [ ! -f ".env" ]; then
        log "generating .env with fresh secrets"
        generate_env ".env.example" ".env"
        err "review .env and set POLARIS_SITE_ADDRESS / POLARIS_APP_URL to your domain"
    else
        log ".env present; reconciling any new settings"
        existing_install=1
        # Capture the current durable secrets before touching anything, so this
        # host's existing master key survives a future .env loss.
        seed_store_from_env ".env"
        reconcile_env ".env.example" ".env"
    fi

    # Guarantee the app's database URL and the Postgres password always agree.
    sync_database_url ".env"
    separate_shared_secrets ".env"

    # The placeholder example.com domain can never get a certificate (RFC 2606
    # reserves it), so leaving it makes Caddy loop on ACME forever while the site
    # is unreachable - every time. Rewrite it to a working LAN default; a real
    # domain a user actually configured is never example.com, so this is safe.
    if grep -qE '^POLARIS_SITE_ADDRESS=.*example\.com' .env || grep -qE '^POLARIS_APP_URL=.*example\.com' .env; then
        sed -i 's#^POLARIS_SITE_ADDRESS=.*#POLARIS_SITE_ADDRESS=:80#' .env
        sed -i 's#^POLARIS_APP_URL=.*#POLARIS_APP_URL=http://polaris.local#' .env
        log "replaced the placeholder example.com address with the LAN default (:80, http://polaris.local)"
    fi

    # The ACME contact address needs nothing here. It is optional to Let's Encrypt,
    # the edge passes a reserved one (example.com) as none rather than have the
    # account refused, and it is chosen in Admin > Domains.

    setup_hostnames
    install_cli

    # The web container always bind-mounts this directory read-only; keep it
    # present (empty is fine) so `up` never fails when SSH access is not set up.
    mkdir -p secrets/ssh

    # The dashboard's own key for the host's Docker Engine, provisioned on every
    # install: a dedicated ed25519 key locked to `docker system dial-stdio`, so
    # the deployment can drive this machine's containers without the docker socket
    # being mounted into the web container.
    #
    # Best-effort, deliberately. It needs OpenSSH and a host that answers on 22,
    # and neither is Polaris' to guarantee; a machine without them still gets a
    # working deployment, which is why this must not be the step that fails an
    # install. What it costs is said out loud rather than discovered later.
    log "provisioning the dashboard's SSH access to the host Docker Engine"
    if ! POLARIS_ENV_FILE="$(pwd)/.env" sh ../scripts/setup-ssh-access.sh; then
        err "could not provision SSH access to this host's Docker Engine."
        err "the deployment is fine; the host's own containers are reached through the host daemon instead."
    fi

    # Write the compose profile and the in-band update command into .env, so every
    # `docker compose` after this one - the CLI, the next update - runs the same
    # set of services.
    configure_edition "yes" ".env"

    # Honour the profile deterministically: export it for every compose call below.
    # Relying on COMPOSE_PROFILES from .env alone is not reliable across Docker
    # Compose versions - when it is ignored, the full edition's privileged daemon
    # (hostd, in the `full` profile) never starts and the dashboard is stuck on the
    # limited edition, so the local Docker host never appears.
    COMPOSE_PROFILES=$(sed -n 's/^COMPOSE_PROFILES=//p' .env | head -n1)
    export COMPOSE_PROFILES

    # Deploy what CI published. A source build happens only when the registry cannot
    # be reached, so an install still works offline - it just takes the slow path.
    build_flag=""
    if $compose pull 2>/dev/null; then
        log "starting from the published images (also applies database migrations)"
    else
        log "registry unavailable; building from source (also applies migrations)"
        build_flag="--build"
        target=$(head_sha)
        [ -n "$target" ] && { POLARIS_BUILD_SHA="$target"; export POLARIS_BUILD_SHA; }
        # Do not let compose's always-pull replace the image we just built.
        POLARIS_WEB_PULL_POLICY="never"; export POLARIS_WEB_PULL_POLICY
    fi

    ensure_networks

    # Bring up the database first and align its password with .env BEFORE anything
    # connects. Postgres only reads POSTGRES_PASSWORD at first init, so a drifted
    # volume password would otherwise make the web fail auth on startup (P1000) and
    # restart in a loop; aligning first means the web connects cleanly the first
    # time - no race, no restart churn.
    $compose up -d $build_flag postgres
    align_db_password

    # With the database up, the certificate contact address can be taken from the
    # administrator's own account - before the edge starts, so it registers with it.
    sync_acme_email ".env" || true

    # Now bring up the rest against the already-aligned database.
    $compose up -d $build_flag --remove-orphans

    # Confirm the privileged daemon actually started - a silently-missing hostd is
    # exactly what leaves the dashboard without in-band updates and without the
    # local Docker host. Warn loudly (do not fail the whole deploy).
    if [ -z "$($compose ps -q hostd 2>/dev/null)" ]; then
        err "the polaris-hostd service is not running."
        err "recent hostd logs:"
        $compose logs --tail 20 hostd >&2 2>/dev/null || true
        err "the local Docker host needs hostd; inspect with 'polaris status' / 'docker compose ps'."
    fi

    # The Caddyfile is bind-mounted, so `up -d` does NOT restart Caddy when it
    # changes - which is why a proxy/TLS change from an update would silently not
    # take effect. Reload its config live (fast, no downtime); if that is not
    # possible, recreate the container so the new Caddyfile is always applied.
    $compose exec -T caddy caddy reload --config /etc/caddy/Caddyfile >/dev/null 2>&1 \
        || $compose up -d --force-recreate caddy >/dev/null 2>&1 || true

    # Reclaim what this update superseded, automatically, so the disk cannot creep
    # to full over many updates (a full disk is exactly what took the dashboard
    # down). Everything here is conservative and best-effort - cleanup must never
    # fail an otherwise-successful update, and must never touch data:
    #   - unused networks: prune keeps any network that still has a container
    # Images and build cache are not pruned here: the dashboard just started
    # redeploys its apps' workers, and a prune from out here takes the layers of
    # an image still being fetched. The dashboard hands those back itself,
    # through the lock that holds a prune off a pull (image-store-lock.ts).
    docker network prune -f >/dev/null 2>&1 || true
    # Orphan (anonymous) volumes only, and only on Docker >= 23 where `volume prune`
    # defaults to anonymous-only - named volumes (how Polaris names every app/data
    # volume) are NOT removed. On older Docker `volume prune` would also take named
    # volumes, so skip it there rather than risk deleting an app's data.
    dver="$(docker version --format '{{.Server.Version}}' 2>/dev/null | cut -d. -f1)"
    case "$dver" in
        ''|*[!0-9]*) : ;;
        *) [ "$dver" -ge 23 ] && docker volume prune -f >/dev/null 2>&1 || true ;;
    esac

    url=$(sed -n 's#^POLARIS_APP_URL=##p' .env | head -n1)

    # Verify the deploy actually came up rather than reporting success blindly.
    if ! verify_deploy; then
        err "the web service did not become healthy. Recent logs:"
        $compose logs --tail 30 web >&2 || true
        err "diagnose with 'polaris doctor' (or 'polaris logs web'); the stack is left running so you can inspect it"
        exit 1
    fi

    log "done. Polaris is running at: ${url:-your configured POLARIS_APP_URL}"
    # Only advertise the first-run setup link while setup is still pending; once an
    # administrator exists, registration is invite-only and the token is inert.
    if ! setup_done; then
        setup_token=$(sed -n 's#^POLARIS_SETUP_TOKEN=##p' .env | head -n1)
        printf '\npolaris: ----------------------------------------------------------\n' >&2
        printf 'polaris: First run - open this link to create the administrator:\n' >&2
        setup_links "$setup_token" "$url" | sed 's/^/polaris: /' >&2
        printf 'polaris: The token is already in the link. Nothing else to edit or type.\n' >&2
        printf "polaris: Lost it? Run 'polaris setup' to print it again.\n" >&2
        printf 'polaris: ----------------------------------------------------------\n\n' >&2
    fi
    log "check status with: polaris status"
    update_hint "${existing_install:-}"
}

# Sourced as a library (update.sh), or run as the installer.
[ -n "${POLARIS_INSTALL_LIB:-}" ] || main "$@"
