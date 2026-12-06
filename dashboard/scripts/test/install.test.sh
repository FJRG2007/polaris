#!/bin/sh
# Exercises the installer helpers that only matter against a live Docker engine,
# which cannot be started on this development machine. `docker` is faked as a
# shell function and the real function bodies are pulled out of install.sh with
# sed, so the test runs the current source verbatim rather than a copy of it.
#
# Run with: sh dashboard/scripts/test/install.test.sh
set -eu

self_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
install_sh="$self_dir/../install.sh"

pass=0
fail=0
ok() { pass=$((pass + 1)); printf 'ok - %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf 'not ok - %s\n' "$1"; }

extract() {
    sed -n "/^$1() {/,/^}/p" "$install_sh"
}

eval "$(extract ensure_networks)"

if ! command -v ensure_networks >/dev/null 2>&1; then
    printf 'setup failed: ensure_networks was not extracted from %s\n' "$install_sh" >&2
    exit 2
fi

# Every docker invocation the code under test makes, recorded rather than run.
created=""
docker() {
    case "$1 $2" in
        "network create") created="$created $3" ;;
    esac
}

# Both networks are declared `external` in the compose file, and compose resolves
# every network of every service it starts BEFORE starting one: whichever is
# missing fails the whole `up`, not just the service that named it. hostd creates
# polaris-proxy as well, and that is not enough - it is started by the same `up`,
# and the limited edition has no hostd at all.
ensure_networks
case "$created" in
    *polaris-proxy*) ok "ensure_networks: creates the shared proxy network" ;;
    *) bad "ensure_networks: polaris-proxy was not created (created:$created)" ;;
esac
case "$created" in
    *polaris-hub*) ok "ensure_networks: creates the web<->hub network" ;;
    *) bad "ensure_networks: polaris-hub was not created (created:$created)" ;;
esac

# A network that already exists makes `docker network create` exit non-zero. The
# installer runs under `set -e`, so a helper that does not swallow that failure
# aborts every re-run and every update.
docker() {
    case "$1 $2" in
        "network create") created="$created $3" ;;
    esac
    return 1
}
created=""
if (set -e; ensure_networks); then
    ok "ensure_networks: an existing network is not an error"
else
    bad "ensure_networks: an existing network aborted the install"
fi

# The developer CLI (`plr`) is found by the marker its installer writes, never by
# name: this installer's own `polaris`/`plr` must not be mistaken for it, and a
# machine without it must not be refused.
eval "$(extract developer_cli)"
fake_home=$(mktemp -d)
saved_home=$HOME
saved_path=$PATH
HOME=$fake_home
PATH="/usr/bin:/bin"
mkdir -p "$fake_home/.local/share/polaris-cli" "$fake_home/.local/bin"
if developer_cli >/dev/null; then bad "developer_cli: found a CLI on a clean machine"; else ok "developer_cli: nothing on a clean machine"; fi
printf '#!/bin/sh\n# polaris - manage a Polaris dashboard deployment\n' >"$fake_home/.local/bin/plr"
chmod +x "$fake_home/.local/bin/plr"
PATH="$fake_home/.local/bin:/usr/bin:/bin"
if developer_cli >/dev/null; then bad "developer_cli: mistook the server's own plr for the CLI"; else ok "developer_cli: the server's own plr is not the CLI"; fi
printf '#!/bin/sh\n# polaris-developer-cli: launcher for the Polaris CLI\n' >"$fake_home/.local/bin/plr"
if developer_cli >/dev/null; then ok "developer_cli: finds the CLI's launcher on PATH"; else bad "developer_cli: missed the CLI's launcher on PATH"; fi
rm "$fake_home/.local/bin/plr"
PATH="/usr/bin:/bin"
printf '{"marker": "polaris-developer-cli"}\n' >"$fake_home/.local/share/polaris-cli/polaris-cli.json"
if developer_cli >/dev/null; then ok "developer_cli: finds an install that is not on PATH"; else bad "developer_cli: missed an install that is not on PATH"; fi
HOME=$saved_home
PATH=$saved_path
rm -rf "$fake_home"

eval "$(extract route_address)"
eval "$(extract is_private_ipv4)"
eval "$(extract setup_links)"
# The first-run link opens from where the reader is (BUG-0315): a VPS prints its
# public address, a home server its LAN name with its own address beside it, and a
# configured domain wins over both.
out=$(setup_links tok "http://polaris.local" "203.0.113.7")
case "$out" in *"https://203.0.113.7/oauth/setup?token=tok"*) ok "setup_links: a public server prints its public address" ;; *) bad "setup_links on a public server said: $out" ;; esac
case "$out" in *"polaris.local"*) bad "setup_links: a public server still offers polaris.local" ;; *) ok "setup_links: a public server does not offer polaris.local" ;; esac
out=$(setup_links tok "http://polaris.local" "192.168.1.20")
case "$out" in *"http://polaris.local/oauth/setup?token=tok"*"https://192.168.1.20/oauth/setup?token=tok"*) ok "setup_links: a home server prints polaris.local and its LAN address" ;; *) bad "setup_links at home said: $out" ;; esac
out=$(setup_links tok "http://polaris.local" "100.101.1.2")
case "$out" in *"polaris.local"*) ok "setup_links: a CGNAT address counts as a network one" ;; *) bad "setup_links on CGNAT said: $out" ;; esac
out=$(setup_links tok "https://polaris.example.org/" "203.0.113.7")
case "$out" in "  https://polaris.example.org/oauth/setup?token=tok") ok "setup_links: a configured domain is the one link" ;; *) bad "setup_links with a domain said: $out" ;; esac
out=$(setup_links tok "" "")
case "$out" in "  http://polaris.local/oauth/setup?token=tok") ok "setup_links: no address known still prints the LAN name" ;; *) bad "setup_links with nothing known said: $out" ;; esac

# One-line functions: extract() reads up to a closing brace on its own line.
eval "$(grep -E '^(log|log_once)\(\) \{' "$install_sh")"
eval "$(extract update_hint)"
# Re-running the installer over an install pulls, then re-execs the pulled copy,
# which walks the same path: the second pass must not say it all again.
out=$(unset POLARIS_INSTALL_REEXEC; log_once "updating existing checkout in /opt/polaris")
case "$out" in "polaris: updating existing checkout in /opt/polaris") ok "log_once: the first pass announces the update" ;; *) bad "log_once on the first pass said: $out" ;; esac
out=$(POLARIS_INSTALL_REEXEC=1 log_once "updating existing checkout in /opt/polaris")
case "$out" in "") ok "log_once: the re-exec'd pass stays quiet" ;; *) bad "log_once on the re-exec'd pass said: $out" ;; esac
reexec_guards=$(grep -c 'POLARIS_INSTALL_REEXEC:-}" ] || git -C' "$install_sh")
if [ "$reexec_guards" -eq 1 ]; then ok "install.sh: the re-exec'd pass does not pull again"; else bad "install.sh: the re-exec'd pass pulls again"; fi
announced=$(grep -c '^ *log "\(found the running Polaris deployment\|updating existing checkout\)' "$install_sh" || true)
if [ "$announced" -eq 0 ]; then ok "install.sh: both update notices go through log_once"; else bad "install.sh: $announced update notice(s) bypass log_once"; fi
# Over an existing install the run ends by naming the command for next time.
out=$(update_hint 1)
case "$out" in *"'polaris update' (or 'plr update')"*) ok "update_hint: an update names polaris update and plr update" ;; *) bad "update_hint on an update said: $out" ;; esac
out=$(update_hint "")
case "$out" in "") ok "update_hint: a fresh install says nothing" ;; *) bad "update_hint on a fresh install said: $out" ;; esac

printf '\n%d passed, %d failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
