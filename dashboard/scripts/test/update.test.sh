#!/bin/sh
# Exercises the two update.sh code paths that only run against a live Docker
# engine: the dashboard rollover's compose-hash comparison, and the
# absent-service retry. Docker cannot be started on this development machine,
# so this fakes `docker` and the compose command as shell functions and pulls
# the real function bodies out of update.sh with sed, so the test runs the
# current source verbatim rather than a reimplementation of it.
#
# Run with: sh dashboard/scripts/test/update.test.sh
set -eu

self_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
update_sh="$self_dir/../update.sh"

pass=0
fail=0
ok() { pass=$((pass + 1)); printf 'ok - %s\n' "$1"; }
bad() { fail=$((fail + 1)); printf 'not ok - %s\n' "$1"; }

log() { :; }
err() { :; }

extract() {
    sed -n "/^$1() {/,/^}/p" "$update_sh"
}

eval "$(extract compose_hash)"
eval "$(extract container_hash)"
eval "$(extract container_image)"
eval "$(extract container_ref)"
eval "$(extract image_id)"
eval "$(extract container_ready)"
eval "$(extract wait_ready)"
eval "$(extract retire)"
eval "$(extract roll_over)"
eval "$(extract roll_dashboard)"
eval "$(extract container_networks)"
eval "$(extract connect_networks)"
eval "$(extract recreate_in_place)"
eval "$(extract in_list)"
eval "$(extract replace_service)"
eval "$(sed -n '/^ROLLING_SERVICES=/p; /^SINGLE_INSTANCE_SERVICES=/p; /^HANDOFF_SERVICES=/p' "$update_sh")"
eval "$(extract roll_service)"
eval "$(extract room_to_update)"
MIN_FREE_KB=$((5 * 1024 * 1024))

for fn in compose_hash container_hash container_image container_ref image_id container_ready wait_ready retire roll_over roll_dashboard container_networks connect_networks recreate_in_place in_list replace_service roll_service room_to_update; do
    if ! command -v "$fn" >/dev/null 2>&1; then
        printf 'setup failed: %s was not extracted from %s\n' "$fn" "$update_sh" >&2
        exit 2
    fi
done
if [ -z "${ROLLING_SERVICES:-}" ] || [ -z "${SINGLE_INSTANCE_SERVICES:-}" ] || [ -z "${HANDOFF_SERVICES:-}" ]; then
    printf 'setup failed: the service lists were not extracted from %s\n' "$update_sh" >&2
    exit 2
fi

READY_TIMEOUT=3
compose=compose

# --- fakes -------------------------------------------------------------
# Controlled per test via the globals below; every docker/compose call the
# code under test makes is answered from here, nothing hits a real engine.
scaled=0
started=""
retired=""
IMG_OLD=img-a
IMG_TARGET=img-a
HASH_OLD=hash-a
HASH_WANT=hash-a

compose() {
    case "$1 ${2:-}" in
        "ps -q")
            if [ "$scaled" = "1" ]; then
                printf 'old1\nnew1\n'
            else
                printf 'old1\n'
            fi
            ;;
        "config --hash")
            printf 'web %s\n' "$HASH_WANT"
            ;;
        "up -d")
            started="$started $*"
            case "$*" in
                *--scale*) scaled=1 ;;
            esac
            ;;
    esac
}

docker() {
    case "$1 ${2:-}" in
        "inspect --format")
            fmt="$3"
            id="$4"
            case "$fmt" in
                *.Image*)
                    case "$id" in
                        old1) printf '%s' "$IMG_OLD" ;;
                        new1) printf '%s' "$IMG_TARGET" ;;
                    esac
                    ;;
                *config-hash*)
                    case "$id" in
                        old1) printf '%s' "$HASH_OLD" ;;
                        new1) printf '%s' "$HASH_WANT" ;;
                    esac
                    ;;
                *State.Status*) printf 'running' ;;
                *State.Health*) printf 'healthy' ;;
                *NetworkSettings*) : ;;
                *range*) printf 'traefik.enable=true\n' ;;
            esac
            ;;
        "image inspect")
            printf '%s' "$IMG_TARGET"
            ;;
        "stop -t")
            retired="$retired ${4:-}"
            ;;
        "rm -f") : ;;
        "logs --tail") : ;;
    esac
}

reset_fakes() {
    scaled=0
    started=""
    retired=""
    IMG_OLD=img-a
    IMG_TARGET=img-a
    HASH_OLD=hash-a
    HASH_WANT=hash-a
}

# --- roll_dashboard: unchanged image, unchanged compose definition ---------
# Both the image and the definition compose would create the service from
# agree with what the running container has, so nothing should be started.
reset_fakes
roll_dashboard "repo/web:tag" >/dev/null
if [ -z "$started" ]; then
    ok "roll_dashboard: matching image and hash starts nothing"
else
    bad "roll_dashboard: matching image and hash started:$started"
fi

# --- roll_dashboard: unchanged image, DIFFERENT compose definition ---------
# This is the call-server fault: the image is byte-identical but the release
# changed the service's wiring (e.g. added a volume mount), so the container
# has to be recreated even though the image comparison alone would say no.
reset_fakes
HASH_WANT=hash-b
roll_dashboard "repo/web:tag" >/dev/null
case "$started" in
    *--scale*) ok "roll_dashboard: changed compose hash triggers a rollover despite an unchanged image" ;;
    *) bad "roll_dashboard: changed compose hash did not start a new container (started:$started)" ;;
esac
case "$retired" in
    *old1*) ok "roll_dashboard: the stale-wiring container is retired once the new one is healthy" ;;
    *) bad "roll_dashboard: old container was not retired (retired:$retired)" ;;
esac

# --- roll_dashboard: compose too old to report a hash ----------------------
# An empty answer from compose_hash cannot prove the wiring is unchanged, so
# the "nothing to roll over" skip must not fire - the rollover goes ahead,
# which the code's own comment calls the harmless direction to be wrong in.
reset_fakes
HASH_WANT=""
HASH_OLD=""
roll_dashboard "repo/web:tag" >/dev/null
case "$started" in
    *--scale*) ok "roll_dashboard: an unreadable compose-hash does not short-circuit the rollover" ;;
    *) bad "roll_dashboard: an unreadable compose-hash started:$started" ;;
esac

# --- roll_dashboard: nothing is retired before the new one is healthy -------
# A release that changed the edge labels used to stop the previous dashboard
# first, which was downtime for the whole boot of the new one.
reset_fakes
HASH_WANT=hash-b
events=""
(
    wait_ready() { events="$events ready"; return 0; }
    retire() { events="$events retire:$1"; }
    roll_dashboard "repo/web:tag" >/dev/null
    [ "$events" = " ready retire:old1" ]
) && ok "roll_dashboard: the previous container goes only after the new one is ready" \
    || bad "roll_dashboard: the previous container was retired out of order"

# --- absent-service retry ---------------------------------------------------
# The retry block lives inline in main() rather than in its own function, so
# it is pulled out by line range and run against a fake compose whose `ps -aq`
# reports one of two services as never having gotten a container - exactly
# the call-server fault, where a batch `compose up` silently skips a service
# this release adds.
retry_block=$(sed -n '/^        absent=""$/,/^        fi$/p' "$update_sh")
if [ -z "$retry_block" ]; then
    printf 'setup failed: could not extract the absent-service retry block from %s\n' "$update_sh" >&2
    exit 2
fi

others="web callserver"
build_flag=""
retry_started=""
retry_absent=""
compose() {
    case "$1 ${2:-}" in
        "ps -aq")
            [ "${3:-}" = "callserver" ] && return 0
            printf 'existing-id\n'
            ;;
        "up -d")
            retry_started="$retry_started ${*}"
            ;;
    esac
}
err() { retry_absent="$retry_absent|$1"; }

eval "$retry_block"

case "$retry_started" in
    *callserver*) ok "absent-service retry: a service with no container is retried on its own" ;;
    *) bad "absent-service retry: callserver was not retried (started:$retry_started)" ;;
esac
case "$retry_started" in
    *"web "*|*" web"*)
        bad "absent-service retry: a service that already has a container was retried too (started:$retry_started)" ;;
    *) ok "absent-service retry: a service that already has a container is left alone" ;;
esac
case "$retry_absent" in
    *"no container for: callserver"*|*"no container for:"*callserver*) ok "absent-service retry: the missing service is named in the log" ;;
    *) bad "absent-service retry: missing service was not named (logged:$retry_absent)" ;;
esac

# --- roll_service -----------------------------------------------------------
# What decides whether a supporting service is recreated. The service this is
# really about is the call server: it is host-networked and carries every call in
# the deployment, so recreating that container drops all of them mid-sentence.
# Doing it because some other service moved - or because a stale local image made
# it look necessary - is a cost nobody agreed to pay.
#
# The fakes below are their own, because the ones above answer `*.Image*` for any
# inspect format and that pattern also matches `.Config.Image`, which is the
# reference rather than the digest. Here the two are told apart, which is the
# whole mechanism being tested.
svc_started=""
SVC_CONTAINER=live1
SVC_WANT_HASH=hash-a
SVC_HAVE_HASH=hash-a
SVC_REF="livekit/livekit-server:v1.13"
SVC_RUNNING=sha-a
SVC_RESOLVES=sha-a

compose() {
    case "$1 ${2:-}" in
        "ps -q") [ -n "$SVC_CONTAINER" ] && printf '%s\n' "$SVC_CONTAINER" ;;
        "config --hash") printf '%s %s\n' "${3:-}" "$SVC_WANT_HASH" ;;
        "up -d") svc_started="$svc_started $*" ;;
    esac
}

docker() {
    case "$1 ${2:-}" in
        "inspect --format")
            case "$3" in
                *Config.Image*) printf '%s' "$SVC_REF" ;;
                *config-hash*) printf '%s' "$SVC_HAVE_HASH" ;;
                *.Image*) printf '%s' "$SVC_RUNNING" ;;
            esac
            ;;
        "image inspect") printf '%s' "$SVC_RESOLVES" ;;
    esac
}

reset_service() {
    svc_started=""
    SVC_CONTAINER=live1
    SVC_WANT_HASH=hash-a
    SVC_HAVE_HASH=hash-a
    SVC_REF="livekit/livekit-server:v1.13"
    SVC_RUNNING=sha-a
    SVC_RESOLVES=sha-a
}

build_flag=""

# An update that changed nothing about this service must not touch it. This is
# the case that matters most: every call in the deployment is riding on that
# container staying up.
reset_service
roll_service livekit >/dev/null
if [ -z "$svc_started" ]; then
    ok "roll_service: an unchanged service is left running"
else
    bad "roll_service: an unchanged service was recreated (started:$svc_started)"
fi

# A patch upstream. `v1.13` is a moving tag, so the same name now resolves to a
# different image - but the call server is one process on the host's network, and
# replacing it drops every call in it. An update does not do that for a patch: it
# names the patch in the log and leaves the container running.
reset_service
SVC_RESOLVES=sha-b
held_log=""
log() { held_log="$held_log|$1"; }
roll_service livekit
log() { :; }
if [ -z "$svc_started" ]; then
    ok "roll_service: a patched moving tag does not interrupt the call server"
else
    bad "roll_service: a patched moving tag recreated the call server (started:$svc_started)"
fi
case "$held_log" in
    *"newer livekit/livekit-server:v1.13 was published"*"not applied now"*) ok "roll_service: the held patch is named in the update log" ;;
    *) bad "roll_service: the held patch was not logged (logged:$held_log)" ;;
esac

# The same holds for every service that cannot run twice.
for held in postgres traefik mc-router caddy; do
    reset_service
    SVC_RESOLVES=sha-b
    roll_service "$held" >/dev/null
    if [ -z "$svc_started" ]; then
        ok "roll_service: a patched moving tag leaves $held running"
    else
        bad "roll_service: a patched moving tag recreated $held (started:$svc_started)"
    fi
done

# The remote desktop gateway runs on the dashboard's image, which moves on every
# release, and holds every open browser desktop session. Its code arrives on its
# volume, so a newer image alone must leave it running - recreating it is exactly
# the dropped session this service exists to prevent.
reset_service
SVC_REF="ghcr.io/example/polaris-dashboard:latest"
SVC_RESOLVES=sha-b
held_log=""
log() { held_log="$held_log|$1"; }
roll_service desktop-gateway
log() { :; }
if [ -z "$svc_started" ]; then
    ok "roll_service: a newer dashboard image leaves the desktop gateway running"
else
    bad "roll_service: a newer dashboard image recreated the desktop gateway (started:$svc_started)"
fi
case "$held_log" in
    *"desktop-gateway: a newer"*"leaving it running"*) ok "roll_service: the kept desktop gateway is named in the update log" ;;
    *) bad "roll_service: the kept desktop gateway was not logged (logged:$held_log)" ;;
esac

# An install that predates the gateway has no container for it: the update is
# what creates it, since nobody re-runs the installer.
reset_service
SVC_CONTAINER=""
roll_service desktop-gateway >/dev/null
case "$svc_started" in
    *desktop-gateway*) ok "roll_service: an install without the desktop gateway gets one" ;;
    *) bad "roll_service: the desktop gateway was not started on an install without it (started:$svc_started)" ;;
esac

# A release that changes its definition still recreates it.
reset_service
SVC_WANT_HASH=hash-b
SVC_RESOLVES=sha-b
roll_service desktop-gateway >/dev/null
case "$svc_started" in
    *desktop-gateway*) ok "roll_service: changed wiring recreates the desktop gateway" ;;
    *) bad "roll_service: changed wiring did not recreate the desktop gateway (started:$svc_started)" ;;
esac

# A service in no request path takes its patch: the daemon's mounts live in the
# host's network namespace, so recreating it interrupts nothing that is deployed.
for moved in hostd mdns; do
    reset_service
    SVC_RESOLVES=sha-b
    roll_service "$moved" >/dev/null
    case "$svc_started" in
        *"$moved"*) ok "roll_service: a newer image recreates $moved" ;;
        *) bad "roll_service: a moved tag did not recreate $moved (started:$svc_started)" ;;
    esac
done

# A definition change to a service that cannot run twice is still applied: the
# dashboard of the same release may depend on it.
reset_service
SVC_WANT_HASH=hash-b
SVC_RESOLVES=sha-b
roll_service traefik >/dev/null
case "$svc_started" in
    *traefik*) ok "roll_service: changed wiring still recreates the edge" ;;
    *) bad "roll_service: changed wiring did not recreate the edge (started:$svc_started)" ;;
esac

# The release changed the service's wiring. The image can be byte-identical and
# the container still has to be recreated - this is the fault that shipped the
# call server with no key, because nothing recreated it to mount the volume the
# release had added.
reset_service
SVC_WANT_HASH=hash-b
roll_service livekit >/dev/null
case "$svc_started" in
    *livekit*) ok "roll_service: changed wiring recreates it despite an identical image" ;;
    *) bad "roll_service: changed wiring did not recreate the service (started:$svc_started)" ;;
esac

# A service this release adds, which has no container to compare against.
reset_service
SVC_CONTAINER=""
roll_service livekit >/dev/null
case "$svc_started" in
    *livekit*) ok "roll_service: a service with no container is started" ;;
    *) bad "roll_service: a service with no container was not started (started:$svc_started)" ;;
esac

# Compose too old to report a hash. It cannot prove the wiring is unchanged, so
# the skip must not fire - the same harmless direction the rollover takes.
reset_service
SVC_WANT_HASH=""
SVC_HAVE_HASH=""
roll_service livekit >/dev/null
case "$svc_started" in
    *livekit*) ok "roll_service: an unreadable hash does not short-circuit the update" ;;
    *) bad "roll_service: an unreadable hash skipped the service (started:$svc_started)" ;;
esac

# An image the engine cannot resolve is no evidence that anything changed, and
# restarting on no evidence is exactly what this exists to stop.
reset_service
SVC_RESOLVES=""
roll_service livekit >/dev/null
if [ -z "$svc_started" ]; then
    ok "roll_service: an unresolvable image leaves the container running"
else
    bad "roll_service: an unresolvable image recreated the service (started:$svc_started)"
fi

# --- the edge guard rolls over --------------------------------------------
# The edge asks the guard about every guarded request, so it is replaced the way
# the dashboard is: the new container starts beside the old one, has to pass its
# healthcheck, and only then is the old one stopped. Both answer to the same
# network alias meanwhile. And the new one joins the private networks of deployed
# environments the old one had been attached to since it started, which compose
# knows nothing about - and only those: a network the compose file no longer gives
# the service (`polaris_apps` here) is not put back.
g_started=""
g_retired=""
g_removed=""
g_connected=""
g_scaled=0
G_HEALTH=healthy
G_WANT_HASH=hash-a
G_HAVE_HASH=hash-a

compose() {
    case "$1 ${2:-}" in
        "ps -q")
            case "$g_scaled" in
                1) printf 'guard1\nguard2\n' ;;
                2) printf 'guard2\n' ;;
                *) printf 'guard1\n' ;;
            esac
            ;;
        "config --hash") printf '%s %s\n' "${3:-}" "$G_WANT_HASH" ;;
        "up -d")
            g_started="$g_started $*"
            case "$*" in *--scale*) g_scaled=1 ;; *) g_scaled=2 ;; esac
            ;;
        "build "*) g_started="$g_started build" ;;
    esac
}

docker() {
    case "$1 ${2:-}" in
        "inspect --format")
            case "$3" in
                *Config.Image*) printf 'ghcr.io/x/polaris-edge-guard:latest' ;;
                *config-hash*) printf '%s' "$G_HAVE_HASH" ;;
                *State.Status*) printf 'running' ;;
                *State.Health*) [ "$4" = "guard2" ] && printf '%s' "$G_HEALTH" || printf 'healthy' ;;
                *NetworkSettings*)
                    case "$4" in
                        guard1) printf 'polaris_default\npolaris-proxy\npolaris_apps\npolaris-net-e0123456789\n' ;;
                        guard2) printf 'polaris_default\npolaris-proxy\n' ;;
                    esac
                    ;;
                *range*) : ;;
                *.Image*) [ "$4" = "guard1" ] && printf 'sha-old' || printf 'sha-new' ;;
            esac
            ;;
        "image inspect") printf 'sha-new' ;;
        "network connect") g_connected="$g_connected $3>$4" ;;
        "stop -t") g_retired="$g_retired ${4:-}" ;;
        "rm -f") g_removed="$g_removed ${3:-}" ;;
        "logs --tail") : ;;
    esac
}

reset_guard() {
    g_started=""
    g_retired=""
    g_removed=""
    g_connected=""
    g_scaled=0
    G_HEALTH=healthy
    G_WANT_HASH=hash-a
    G_HAVE_HASH=hash-a
}

reset_guard
roll_service edge-guard >/dev/null
case "$g_started" in
    *"--no-recreate --scale edge-guard=2 edge-guard"*) ok "edge guard: a newer image starts a second guard beside the running one" ;;
    *) bad "edge guard: no side-by-side start (started:$g_started)" ;;
esac
case "$g_retired" in
    " guard1") ok "edge guard: the previous guard is retired once the new one is healthy" ;;
    *) bad "edge guard: wrong containers retired (retired:$g_retired)" ;;
esac
case "$g_connected" in
    " polaris-net-e0123456789>guard2") ok "edge guard: the new guard joins the private networks the old one was on" ;;
    *) bad "edge guard: private networks not carried over (connected:$g_connected)" ;;
esac

# A new guard that never becomes healthy is removed, and the one that is serving
# stays - the update goes on rather than leaving deployed apps without a guard.
reset_guard
G_HEALTH=unhealthy
if roll_service edge-guard >/dev/null; then
    ok "edge guard: a failed rollover does not abort the update"
else
    bad "edge guard: a failed rollover aborted the update"
fi
if [ -z "$g_retired" ] && [ "$g_removed" = " guard2" ]; then
    ok "edge guard: an unhealthy new guard is removed and the old one keeps serving"
else
    bad "edge guard: unhealthy rollover retired:$g_retired removed:$g_removed"
fi

# On a source build the guard is built before the rollover starts it.
reset_guard
G_WANT_HASH=hash-b
build_flag="--build"
roll_service edge-guard >/dev/null
build_flag=""
case "$g_started" in
    " build "*--scale*) ok "edge guard: a source build builds the guard before rolling it over" ;;
    *) bad "edge guard: source build order wrong (started:$g_started)" ;;
esac

# An in-place recreate keeps the private networks too: the edge itself, when a
# release changes how it is wired, must not come back unable to reach a service
# whose port is closed.
reset_guard
recreate_in_place traefik >/dev/null
case "$g_connected" in
    " polaris-net-e0123456789>guard2") ok "recreate_in_place: the recreated container rejoins its private networks" ;;
    *) bad "recreate_in_place: private networks not restored (connected:$g_connected)" ;;
esac

# The dashboard this update just started redeploys its apps' workers at boot,
# and an image being fetched has no container on it yet: to a prune from out
# here it is unused, and the pull fails on a path that no longer exists. Every
# prune on the machine goes through the dashboard's image-store lock instead.
for script in "$update_sh" "$self_dir/../install.sh"; do
    name=$(basename "$script")
    if grep -v '^[[:space:]]*#' "$script" | grep -Eq 'docker[[:space:]]+(image|system|builder|buildx)[[:space:]]+prune'; then
        bad "$name prunes images behind the dashboard's back"
    else
        ok "$name leaves pruning images to the dashboard, which holds it off a pull"
    fi
done

# An update fetched onto a nearly full disk took the database down with it: it
# stops before fetching anything, and a df it cannot read does not block it.
FREE_KB=""
free_kb() { printf '%s\n' "$FREE_KB"; }
FREE_KB=$((3 * 1024 * 1024))
if room_to_update /x; then bad "room_to_update: 3 GB free let an update through"; else ok "room_to_update: 3 GB free stops the update"; fi
FREE_KB=$((20 * 1024 * 1024))
if room_to_update /x; then ok "room_to_update: 20 GB free lets it through"; else bad "room_to_update: 20 GB free stopped it"; fi
FREE_KB=""
if room_to_update /x; then ok "room_to_update: an unreadable df does not block an update"; else bad "room_to_update: an unreadable df blocked it"; fi

printf '\n%d passed, %d failed\n' "$pass" "$fail"
[ "$fail" -eq 0 ]
