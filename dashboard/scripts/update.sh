#!/bin/sh
# Polaris dashboard updater.
#
# An update is a PULL by default, not a build. CI publishes every image on push, so
# the usual work here is fetching what it published and moving the deployment onto
# it: a build in the update path takes ten minutes and races CI, and the dashboard
# offers an update only once the image it would pull actually exists (see
# lib/update-service.ts), so there is normally nothing to build.
#
# A deployment can ask for the other kind - Settings > Update with > "Build on this
# host" - and then the checkout is the update: this script advances it and builds
# the image here. That is what a fork, a patched deployment, or a machine that
# cannot reach the registry needs. The choice is a single word on the shared volume
# (see update_source below), because the dashboard cannot pass this script
# arguments and should not be able to.
#
# The dashboard is rolled over with no downtime: the new container starts and has to
# pass its healthcheck while the current one keeps serving, and only then is the old
# one retired. Traefik discovers both by their labels and load-balances across them
# for those few seconds. If the new build never becomes healthy, it is removed and
# the old one stays up - a failed update leaves a serving dashboard, not a broken one.
#
# Everything except the dashboard is converged before the rollover, so nothing
# touches the web service after it is done.
#
# Run by hostd's POST /v1/update (see POLARIS_HOSTD_UPDATE_CMD in install.sh) or by
# hand from a checkout: `sh dashboard/scripts/update.sh`.
set -eu

# --- Live log ---------------------------------------------------------------
# When POLARIS_UPDATE_LOG is set, this script owns that file: it timestamps every
# line and writes them itself, rather than being redirected into it by whoever
# started it. That matters because the caller is a shell inside the hostd container,
# and an update can recreate hostd - which killed the redirect mid-update and left
# the dashboard tailing a log that had stopped growing, with no exit marker, on
# "Updating..." forever. Writing the file from inside the updater container makes the
# log (and the outcome) independent of anything the update itself restarts.
#
# The timestamps are the same RFC 3339 shape docker uses for container logs, so the
# dashboard's log viewer renders both the same way.
if [ -n "${POLARIS_UPDATE_LOG:-}" ] && [ -z "${POLARIS_UPDATE_NESTED:-}" ]; then
    mkdir -p "$(dirname -- "$POLARIS_UPDATE_LOG")" 2>/dev/null || true
    # Truncate: each run starts a clean log, which is what the dashboard's
    # byte-offset tail expects.
    : > "$POLARIS_UPDATE_LOG"
    POLARIS_UPDATE_NESTED=1 sh "$0" "$@" 2>&1 \
        | awk '{ printf("%s %s\n", strftime("%Y-%m-%dT%H:%M:%SZ", systime()), $0); fflush() }' \
        >> "$POLARIS_UPDATE_LOG"
    # The nested run stamps the exit marker the dashboard reads, so this wrapper's
    # own status carries nothing and must not fail the caller.
    exit 0
fi

# This script lives in dashboard/scripts/; the dashboard dir is its parent, and the
# repository root is the dashboard's parent (where .git lives).
dash_dir=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
repo_root=$(CDPATH= cd -- "$dash_dir/.." && pwd)

# Reuse the installer's helpers instead of a second copy of them: it is the one
# place that knows how to reconcile .env, keep the durable secrets, and write the
# update command. Sourced with POLARIS_INSTALL_LIB set, which stops it running its
# own main().
POLARIS_INSTALL_LIB=1 . "$dash_dir/scripts/install.sh"

# How long the new dashboard has to become healthy before the update is called off.
# Generous: it applies pending migrations before it starts serving.
READY_TIMEOUT=${POLARIS_UPDATE_TIMEOUT:-300}

# Where the dashboard leaves the kind of update this deployment wants. It shares
# this volume with the container running this script; the dashboard cannot pass an
# argument to a command that runs as root on the host, so it writes one word here
# and only the two words below are ever honoured.
SOURCE_FILE=${POLARIS_UPDATE_SOURCE_FILE:-/run/polaris/update.source}

# image - pull what CI published (the default, and what an unwritten file means).
# build - fast-forward this checkout and build the image on this host.
# POLARIS_UPDATE_SOURCE overrides the file, for a run started by hand.
update_source() {
    chosen=${POLARIS_UPDATE_SOURCE:-}
    if [ -z "$chosen" ] && [ -r "$SOURCE_FILE" ]; then
        chosen=$(head -n1 "$SOURCE_FILE" 2>/dev/null | tr -d '[:space:]')
    fi
    case "$chosen" in
        build) echo build ;;
        *) echo image ;;
    esac
}

# On EXIT: hand the checkout back to whoever owns it, THEN emit a completion marker
# with the exit code as the very last line, so the dashboard's live update log can
# tell success from failure and stop tailing (the trap fires on any exit, including
# a `set -e` abort).
#
# The chown fixes a recurring "update keeps failing" cause: the updater runs as ROOT
# (a container), so the git objects and .env files it writes are root-owned. A later
# NON-root update - a manual `polaris update` or `git pull` by the login user - then
# aborts with "insufficient permission for adding an object to repository database
# .git/objects" and no update can complete. Restoring the tree to its owning user
# after a root run keeps every update path able to write it. Best-effort and only
# when root; a normal user run already owns its files.
on_exit() {
    rc=$?
    if [ "$(id -u)" = "0" ]; then
        owner=$(stat -c '%u:%g' "$repo_root" 2>/dev/null || true)
        [ -n "${owner:-}" ] && chown -R "$owner" "$repo_root" 2>/dev/null || true
    fi
    echo "POLARIS_UPDATE_EXIT=$rc"
}
trap on_exit EXIT

# The image a container is actually running, and the image a tag resolves to now.
# Comparing the two is how "is there anything to deploy" is answered without
# trusting the tag to have moved.
container_image() {
    docker inspect --format '{{.Image}}' "$1" 2>/dev/null || true
}

image_id() {
    docker image inspect --format '{{.Id}}' "$1" 2>/dev/null || true
}

# Whether a container is serving. A healthcheck is the answer when it has one;
# without one, running is all there is to go on.
container_ready() {
    [ "$(docker inspect --format '{{.State.Status}}' "$1" 2>/dev/null || true)" = "running" ] || return 1
    health=$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{end}}' "$1" 2>/dev/null || true)
    [ -n "$health" ] || return 0
    [ "$health" = "healthy" ]
}

# Wait for a container to pass its healthcheck. Fails fast if it exits instead -
# a container that has stopped will never become healthy, and waiting out the full
# timeout only delays the rollback.
wait_ready() {
    id="$1"
    waited=0
    while [ "$waited" -lt "$READY_TIMEOUT" ]; do
        if container_ready "$id"; then
            return 0
        fi
        case "$(docker inspect --format '{{.State.Status}}' "$id" 2>/dev/null || true)" in
            exited | dead)
                return 1
                ;;
        esac
        sleep 3
        waited=$((waited + 3))
    done
    return 1
}

# Move a service onto its new image or definition without dropping a request: start
# the new container beside the running one, wait for it to pass its healthcheck, then
# retire the old one. While they overlap both are reachable - the dashboard through
# the edge's labels (identical on both, one load-balanced service), the edge guard
# through the network alias both containers carry - so requests keep being served
# throughout.
#
# The new dashboard applies pending migrations on boot, while the old one is still
# serving - which is why migrations have to stay readable by the previous build for
# the few seconds an update overlaps. For that same window both builds run their
# background evaluators; those are database-guarded, so the overlap is idle work
# rather than divergence.
#
# $1 the service, $2 the image reference it should run, $3 what to call it in the
# log. Returns 1, with the previous container still serving, when the new one never
# became healthy.
roll_over() {
    svc="$1"
    image="$2"
    label="$3"
    target=$(image_id "$image")
    old=$($compose ps -q "$svc" 2>/dev/null | tr '\n' ' ')

    if [ -z "$(printf '%s' "$old" | tr -d ' ')" ]; then
        log "the $label is not running; starting it"
        $compose up -d --no-deps "$svc"
        return 0
    fi

    first=$(printf '%s' "$old" | tr ' ' '\n' | head -n1)
    # The image is only half of what makes a container current. A release that changes
    # the service's DEFINITION - a volume it has to mount, a variable, a label - leaves
    # the image byte-identical and still has to recreate the container, and skipping on
    # the image alone is how a deployment ends up running the new build wired the old
    # way. That is not hypothetical: it is how the call server shipped, came up, and
    # found no key - the dashboard writes that key onto a volume the release added, and
    # the dashboard was never recreated to mount it.
    #
    # Compose stamps every container with a hash of the definition it was created from,
    # and will hand back the hash of the definition on disk right now. They have to
    # agree. A compose too old to be asked gives an empty answer and the rollover simply
    # happens, which is the harmless direction to be wrong in.
    want=$(compose_hash "$svc")
    have=$(container_hash "$first")
    if [ -n "$target" ] && [ "$(container_image "$first")" = "$target" ] && [ -n "$want" ] && [ "$want" = "$have" ]; then
        log "the $label already runs the published image and this release's wiring; nothing to roll over"
        return 0
    fi
    if [ -n "$want" ] && [ -n "$have" ] && [ "$want" != "$have" ]; then
        log "the $label's container was not created from the definition on disk; recreating it"
    fi

    log "starting the new $label alongside the running one"
    $compose up -d --no-deps --no-recreate --scale "$svc=2" "$svc"

    new=""
    for id in $($compose ps -q "$svc" 2>/dev/null); do
        case " $old " in
            *" $id "*) continue ;;
        esac
        new="$id"
    done
    if [ -z "$new" ]; then
        err "could not start a second $label container; falling back to an in-place restart"
        recreate_in_place "$svc"
        return 0
    fi

    # Compose gives the new container the networks the compose file names. The
    # private networks of deployed environments are joined later, by the daemon,
    # so without this the new one could not reach a service whose port is closed
    # until the next network reconcile - which is minutes of that service being
    # routed and not reached, after the old container that could reach it is gone.
    connect_networks "$(container_networks "$first")" "$new"

    # Both containers are routed by the edge while they overlap, and the edge drops a
    # router whose definition differs between them ("Router defined multiple times
    # with different configurations") - which would 404 the dashboard for the whole
    # rollover instead of serving it from either container. So when a release changes
    # those labels, the previous container goes first and the gap is the price.
    if [ "$(edge_labels "$first")" != "$(edge_labels "$new")" ]; then
        log "this release changes how the edge routes the $label; retiring the previous container first"
        for id in $old; do
            retire "$id"
        done
        old=""
    fi

    log "waiting for it to pass its healthcheck (up to ${READY_TIMEOUT}s)"
    if ! wait_ready "$new"; then
        err "the new $label did not become healthy; keeping the current one and rolling back"
        err "logs from the build that failed to start:"
        docker logs --tail 40 "$new" 2>&1 || true
        docker rm -f "$new" >/dev/null 2>&1 || true
        return 1
    fi

    if [ -n "$(printf '%s' "$old" | tr -d ' ')" ]; then
        log "the new $label is serving; retiring the previous one"
        for id in $old; do
            retire "$id"
        done
    fi
    return 0
}

roll_dashboard() {
    roll_over web "$1" dashboard
}

# The networks a container is attached to, one per line.
container_networks() {
    docker inspect --format '{{range $name, $net := .NetworkSettings.Networks}}{{$name}}{{"\n"}}{{end}}' "$1" 2>/dev/null || true
}

# Attach container $2 to every deployed environment's private network in the list
# $1 it is not on yet - the `polaris-net-` ones the daemon attaches the stack to
# after it starts. Every other network is the compose file's to decide: one a
# release took a service off stays off. A network that has gone since the list was
# read is nothing to restore.
connect_networks() {
    joined=" $(container_networks "$2" | tr '\n' ' ') "
    for net in $1; do
        case "$net" in polaris-net-*) ;; *) continue ;; esac
        case "$joined" in *" $net "*) continue ;; esac
        docker network connect "$net" "$2" >/dev/null 2>&1 || true
    done
}

# Recreate a service's container in place, keeping the networks the previous one
# had been attached to after it started (see `connect_networks`).
recreate_in_place() {
    svc="$1"
    before=$($compose ps -q "$svc" 2>/dev/null | head -n1)
    nets=$([ -n "$before" ] && container_networks "$before" || true)
    # shellcheck disable=SC2086 # deliberate word splitting: a build flag
    $compose up -d --no-deps ${build_flag:-} "$svc" || { err "$svc could not be updated"; return 1; }
    after=$($compose ps -q "$svc" 2>/dev/null | head -n1)
    [ -n "$after" ] && [ -n "$nets" ] && connect_networks "$nets" "$after"
    return 0
}

# How each supporting service can be replaced, which decides what an update may do
# to it. Anything named in neither list is in no request path (hostd, mdns) and is
# recreated in place.
#
# ROLLING_SERVICES are started beside the running container and retire it once
# healthy (`roll_over`), so replacing them costs no request. The edge guard is
# one: the edge asks it about every guarded request and serves rewritten pages and
# the vacant page through it, and an in-place recreate failed requests on deployed
# apps on every update.
ROLLING_SERVICES="edge-guard"

# SINGLE_INSTANCE_SERVICES cannot be doubled: one database, one owner of ports 80
# and 443 or 25565, one media server on the host's network. Replacing one is an
# interruption however it is done, so an update replaces it only when the release
# changed its definition - which cannot be put off, because the dashboard of the
# same release may depend on that change - and never merely because a moving tag
# it was created from was patched upstream. Such a patch is pulled, named in the
# update log, and goes in with the next release that changes that service. A
# restart does not apply it: a container keeps the image it was created from. So
# the compose file pins these to a patch release (`traefik:v3.7.22`), and a
# security fix ships by moving that line, which changes the definition.
SINGLE_INSTANCE_SERVICES="postgres traefik livekit mc-router caddy"

# HANDOFF_SERVICES run on the dashboard's image but take their code from a volume
# the dashboard refreshes on every boot, and move new work onto it themselves. The
# remote desktop gateway is one: every open browser desktop session is a socket
# held by that container, so recreating it drops all of them. A newer dashboard
# image is therefore never a reason to replace it - the code arrives without that
# - and it is not pulled separately, because its image is the one the dashboard
# step has just pulled or built (on a source build a pull would overwrite the
# local build). It is started when it has no container, which is how an install
# that predates it gets one, and recreated only when the release changes its
# definition.
HANDOFF_SERVICES="desktop-gateway"

# Whether $1 is a word of the list $2.
in_list() {
    case " $2 " in
        *" $1 "*) return 0 ;;
    esac
    return 1
}

# Replace one supporting service the cheapest way it allows. $2 is the image
# reference its running container was created from, which a rollover compares
# the new container against.
replace_service() {
    svc="$1"
    ref="$2"
    if in_list "$svc" "$ROLLING_SERVICES"; then
        if [ -n "${build_flag:-}" ]; then
            # Built first, so the rollover starts the new build rather than the last.
            $compose build "$svc" || err "$svc could not be built; rolling over to what is here"
        fi
        roll_over "$svc" "$ref" "$svc" \
            || err "$svc: the new container did not become healthy; the previous one is still serving"
        return 0
    fi
    recreate_in_place "$svc" || true
}

# Bring one supporting service onto this release, or leave it alone.
#
# The whole point of asking per service is what a recreate costs. This deployment
# is meant to be sitting there all day like any other app somebody has open:
# `livekit` is host-networked and carries every call in it, so recreating that
# container drops all of them mid-sentence, and `postgres` recreating is every
# screen at once. Restarting either because some OTHER service moved is a cost
# nobody agreed to pay for an update that did not touch them.
#
# Two questions, both asked of the engine at the moment of asking - nothing is
# cached, and nothing waits for a later run to notice:
#
#   - Its DEFINITION, as the hash compose stamps on a container it creates. A
#     release that adds a volume, a variable or a label leaves the image
#     byte-identical and still has to recreate the container. That is not
#     hypothetical here: it is how the call server shipped, came up and found no
#     key, because the dashboard was never recreated to mount the volume the
#     release had added.
#   - Its IMAGE, as the reference the running container was created from resolves
#     to right now, after the pull above. A moving tag (`caddy:2-alpine`, or an
#     image an operator set) is rewritten upstream with patches. When
#     one has genuinely moved, a service that can roll over or is in no request
#     path is replaced; one of SINGLE_INSTANCE_SERVICES is left running, because
#     an update must not interrupt what it carries for a patch nobody asked for.
#
# How a service is replaced once it has to be is `replace_service`'s answer.
#
# Anything this cannot answer falls back to recreating, which is the harmless
# direction to be wrong in - except for an image it cannot resolve at all, where
# the honest reading is "no evidence anything changed" and the container keeps
# running what it was created from.
roll_service() {
    svc="$1"
    id=$($compose ps -q "$svc" 2>/dev/null | head -n1)

    # No container at all: a service this release adds, or one somebody stopped.
    # Either way there is nothing to compare and something to start.
    if [ -z "$id" ]; then
        log "$svc: no container yet; starting it"
        # shellcheck disable=SC2086 # deliberate word splitting: a build flag
        $compose up -d --no-deps $build_flag "$svc" || err "$svc could not be started"
        return 0
    fi

    ref=$(container_ref "$id")
    want=$(compose_hash "$svc")
    have=$(container_hash "$id")
    if [ -n "$want" ] && [ -n "$have" ] && [ "$want" != "$have" ]; then
        log "$svc: this release changes how it is wired; recreating it"
        replace_service "$svc" "$ref"
        return 0
    fi
    if [ -z "$want" ] || [ -z "$have" ]; then
        log "$svc: cannot tell what it was created from; letting compose decide"
        replace_service "$svc" "$ref"
        return 0
    fi

    running=$(container_image "$id")
    current=$([ -n "$ref" ] && image_id "$ref" || true)
    if [ -n "$current" ] && [ -n "$running" ] && [ "$current" != "$running" ]; then
        if in_list "$svc" "$SINGLE_INSTANCE_SERVICES"; then
            log "$svc: a newer ${ref} was published; not applied now, because replacing $svc interrupts it - it goes in with the next release that changes $svc"
            return 0
        fi
        if in_list "$svc" "$HANDOFF_SERVICES"; then
            log "$svc: a newer ${ref} is here; leaving it running, because its code arrives on its volume and replacing it would drop its open sessions"
            return 0
        fi
        log "$svc: a newer ${ref} was published; recreating it"
        replace_service "$svc" "$ref"
        return 0
    fi

    log "$svc: unchanged; leaving it running"
    return 0
}

# Earlier releases wrote `http: {}` for an edge file with no routes. Traefik refuses
# that file, and from 3.7 one refused file means it loads none of the directory - so
# each one is rewritten to a comment, through the dashboard that is still running,
# before the supporting services (the edge among them) are recreated. The new
# dashboard does the same at boot; this closes the gap until it is up.
repair_edge_files() {
    web=$($compose ps -q web 2>/dev/null | head -n1)
    [ -n "$web" ] || return 0
    # shellcheck disable=SC2016 # expanded by the shell inside the container
    fixed=$(docker exec "$web" sh -c '
        dir="${POLARIS_TRAEFIK_DYNAMIC_DIR:-/dynamic}"
        for f in "$dir"/*.yml "$dir"/*.yaml; do
            [ -f "$f" ] || continue
            grep -qvE "^[[:space:]]*(#.*)?$|^[[:space:]]*(http|tcp|udp|tls):[[:space:]]*\{[[:space:]]*\}[[:space:]]*$" "$f" && continue
            grep -qE "^[[:space:]]*(http|tcp|udp|tls):" "$f" || continue
            t="$f.$$.tmp"
            printf "# No routes.\n" > "$t" && mv "$t" "$f" && echo "${f##*/}"
        done' 2>/dev/null) || { err "could not check the edge files for empty sections; continuing"; return 0; }
    [ -z "$fixed" ] || log "rewrote empty edge files: $(printf '%s' "$fixed" | tr '\n' ' ')"
}

# The definition compose would create a service from right now, as the same hash it
# stamps onto a container it creates. Empty when compose is too old to be asked, which
# the caller reads as "cannot tell" rather than as "unchanged".
compose_hash() {
    $compose config --hash "$1" 2>/dev/null | awk 'NR == 1 { print $2 }'
}

# The definition a running container was actually created from.
# The image REFERENCE a container was created from - `livekit/livekit-server:v1.13`,
# not the digest it resolved to. Asking the engine rather than parsing the compose
# file: a running container carries the name it was created from, and where the
# definition is unchanged that name is still the one on disk. It is what makes
# "has this tag moved under us" answerable without a YAML parser or a compose flag
# this script cannot be sure of.
container_ref() {
    docker inspect --format '{{ .Config.Image }}' "$1" 2>/dev/null || true
}

container_hash() {
    docker inspect --format '{{ index .Config.Labels "com.docker.compose.config-hash" }}' "$1" 2>/dev/null
}

# A container's edge-routing labels, as one sorted block to compare against another's.
edge_labels() {
    docker inspect --format '{{range $key, $value := .Config.Labels}}{{$key}}={{$value}}{{"\n"}}{{end}}' "$1" 2>/dev/null \
        | grep '^traefik\.' | sort
}

# Take a container out of service.
#
# Deliberately a plain stop. Disconnecting it from the edge's network first looks
# like the gentler way to drain it, and measurably is not: the edge keeps the
# backend in its pool for about a second after the address goes away, so every
# request it round-robins there in that second fails outright. Stopping it leaves
# it answering until the moment it exits, which the edge learns from the container
# dying - measured over 60 requests through a rollover, one failed against four.
retire() {
    id="$1"
    docker stop -t 20 "$id" >/dev/null 2>&1 || true
    docker rm -f "$id" >/dev/null 2>&1 || true
}

# Put a deployment checkout that will not fast-forward back onto its branch.
#
# Reached on a published deployment and on a source build alike: either way this
# checkout holds no work of its own, is a copy of the release, and the operator
# has never been asked to open it. Left behind, it is not a cosmetic problem - the
# compose file, the settings template and this script all live here, so a release
# that adds a service would never create it and the dashboard would go on
# offering a feature that was never installed; on a source build it also means
# nothing new to build.
#
# A tree that was edited here is what froze the checkout in the first place, so
# refusing to touch one would decline the very case this exists for, and would say
# so by naming a directory the operator has no way to open. The release wins
# instead - but nothing is thrown away: whatever this checkout holds that upstream
# does not is put under a ref of its own before the files go back, and a snapshot
# that cannot be taken abandons the realignment rather than losing the change.
realign_checkout() {
    git -C "$dash_dir" fetch --prune >/dev/null 2>&1 || return 1
    upstream=$(git -C "$dash_dir" rev-parse --abbrev-ref --symbolic-full-name '@{u}' 2>/dev/null || true)
    [ -n "$upstream" ] || return 1

    # Uncommitted and committed alike: a clean tree with commits of its own reads as
    # unmodified to `status`, and is exactly the state the reset below would erase.
    dirty=$(git -C "$dash_dir" status --porcelain 2>/dev/null || printf 'unreadable')
    ahead=$(git -C "$dash_dir" rev-list --count "$upstream..HEAD" 2>/dev/null || printf '0')
    if [ -n "$dirty" ] || [ "$ahead" != "0" ]; then
        keep_checkout || return 1
    fi

    git -C "$dash_dir" reset --hard "$upstream" >/dev/null 2>&1 || return 1
    log "the deployment files had diverged; put back onto $upstream"
    return 0
}

# Preserve what this checkout holds, as a commit reachable from a ref of its own.
#
# A stash commit carries the working tree and has HEAD for a parent, so one object
# covers an edit made by hand and a commit made here at the same time; a tree with
# nothing uncommitted produces none, and HEAD is already that object. The identity
# is supplied on the command line because this runs as root inside a container,
# where git has none configured and would refuse to write the commit.
keep_checkout() {
    snapshot=$(git -C "$dash_dir" -c user.name="Polaris" -c user.email="polaris@localhost" \
        stash create "superseded by an update" 2>/dev/null || true)
    [ -n "$snapshot" ] || snapshot=$(git -C "$dash_dir" rev-parse HEAD 2>/dev/null || true)
    if [ -z "$snapshot" ] \
        || ! git -C "$dash_dir" update-ref "refs/polaris/superseded/$snapshot" "$snapshot" >/dev/null 2>&1; then
        err "the deployment files were changed here and that state could not be preserved; leaving them alone"
        return 1
    fi
    log "the deployment files were changed here; keeping that state as $snapshot before restoring the release's"
    return 0
}

# Free kilobytes on the filesystem holding a path, or nothing when df cannot say.
# The checkout is bind-mounted from the host, so this is the host's disk - the
# one Docker and the database live on in a standard install.
free_kb() {
    df -Pk "$1" 2>/dev/null | awk 'NR==2 {print $4}'
}

# Whether there is room to fetch an update without starving the database.
#
# An update pulled a 1.7 GB dashboard image onto a disk at 97%, the database's
# next checkpoint could not be written ("No space left on device"), and it went
# down with every screen behind it. So below MIN_FREE_KB nothing is fetched and
# the update stops with nothing changed. Nothing is pruned from here: that goes
# through the dashboard's image-store lock (see the test), and its Free up space
# is what the message sends the reader to.
MIN_FREE_KB=$(( ${POLARIS_UPDATE_MIN_FREE_GB:-5} * 1024 * 1024 ))
room_to_update() {
    free=$(free_kb "$1")
    case "$free" in ''|*[!0-9]*) return 0 ;; esac
    [ "$free" -ge "$MIN_FREE_KB" ] && return 0
    err "not enough free disk space to update safely: $((free / 1024 / 1024)) GB free, $((MIN_FREE_KB / 1024 / 1024)) GB needed so the database keeps room to write. Use Free up space on this server in Servers, then update again; nothing has been changed"
    return 1
}

main() {
    need docker "install Docker Engine: https://docs.docker.com/engine/install/"
    compose="$(compose_cmd)"

    source=$(update_source)

    # Keep the deployment's own files current. This is a fast-forward of a checkout
    # that is already here, never a clone, and it is not how the new code arrives on
    # an image update - the compose stack, the settings template and this script all
    # live in the checkout rather than in any image, so a release that changes how
    # the deployment is wired only reaches it through here.
    #
    # Which is why a checkout that cannot be advanced is realigned onto upstream
    # (`realign_checkout`) rather than left behind, on either kind of deployment.
    # One that still cannot be realigned is only reported on an image update, which
    # goes on with what CI published, but is fatal on a source build: there, the
    # checkout IS the update, and building an unchanged one would report success
    # having installed nothing.
    if git -C "$dash_dir" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
        log "syncing the deployment files"
        before=$(git -C "$dash_dir" rev-parse HEAD 2>/dev/null || true)
        # --quiet, because this is one repository for the whole product: a
        # fast-forward prints a diffstat of everything the release touched, and most
        # of it - the browser extension, the tests, the docs - has nothing to do with
        # this machine and is not what arrived here. That list went into a log read in
        # the dashboard by somebody who was promised they would never read one, and it
        # reads like the update is installing source it is not. What actually moved is
        # reported below as a single line; a pull that fails still explains itself on
        # stderr, which is the part an operator needs.
        if ! git -C "$dash_dir" pull --ff-only --quiet; then
            # A source build realigns too: upstream history that was rewritten can
            # never be fast-forwarded, and failing here would strand the deployment
            # on a checkout nobody can repair from the dashboard. Whatever this
            # checkout held is kept under its own ref first, as on an image update.
            if ! realign_checkout; then
                if [ "$source" = "build" ]; then
                    err "could not fast-forward the checkout, and this deployment builds its own image"
                    err "resolve the checkout at $repo_root, or switch Settings back to the published build"
                    exit 1
                fi
                err "could not fast-forward the checkout; continuing with the published images"
            fi
        fi
        after=$(git -C "$dash_dir" rev-parse HEAD 2>/dev/null || true)
        if [ -n "$after" ] && [ "$before" != "$after" ]; then
            log "the deployment files are now at $(printf '%.8s' "$after")"
        fi
        # The sync may have replaced this very script. A shell keeps running the copy
        # it already parsed, so re-exec once (guarded against a loop) to be sure the
        # newest updater does the work.
        if [ "$before" != "$after" ] && [ -z "${POLARIS_UPDATE_REEXEC:-}" ]; then
            log "the updater itself changed; continuing with the new one"
            POLARIS_UPDATE_REEXEC=1
            export POLARIS_UPDATE_REEXEC
            trap - EXIT
            exec sh "$dash_dir/scripts/update.sh" "$@"
        fi
    elif [ "$source" = "build" ]; then
        err "this deployment builds its own image, but $repo_root is not a git checkout"
        exit 1
    fi

    cd "$dash_dir/docker"

    # A release can add a service on one of the external networks, and an install
    # from before they were created here has neither. Missing, compose refuses the
    # whole `up` rather than the one service, so the update would fail with nothing
    # deployed. Idempotent, so it costs nothing on a deployment that has them.
    ensure_networks

    # New settings introduced by this release are added to .env automatically, with
    # their secrets generated, so an update never asks the operator to edit a file.
    if [ -f ".env" ]; then
        log "reconciling .env with this release's settings"
        seed_store_from_env ".env"
        reconcile_env ".env.example" ".env"
        sync_database_url ".env"
        separate_shared_secrets ".env"
    else
        err "no .env in $(pwd); run the installer first"
        exit 1
    fi

    # Re-derive the edition's generated values, keeping the edition it already has.
    # This is how a deployment picks up a better updater: the update command hostd
    # runs lives in .env, so a release that improves it rewrites it here.
    profiles=$(sed -n 's/^COMPOSE_PROFILES=//p' .env | head -n1)
    case "$profiles" in
        *full*) configure_edition "yes" ".env" ;;
        *) configure_edition "no" ".env" ;;
    esac

    COMPOSE_PROFILES=$(sed -n 's/^COMPOSE_PROFILES=//p' .env | head -n1)
    export COMPOSE_PROFILES

    # Before the edge is brought up below, so a deployment that has been running
    # without a certificate contact address gets one and can finally be issued a
    # certificate. Takes it from the administrator's account; never overwrites one.
    sync_acme_email ".env" || true

    tag=$(sed -n 's/^POLARIS_IMAGE_TAG=//p' .env | head -n1)
    web_image="${WEB_IMAGE_REPO}:${tag:-latest}"

    room_to_update "$dash_dir" || exit 1

    # The dashboard image is the update, however it is obtained. Either way it is
    # done on its own first and stops the run when it fails - otherwise the rollover
    # would find the image unchanged, correctly report nothing to do, and read as an
    # update that succeeded and changed nothing.
    if [ "$source" = "build" ]; then
        # Stamped with the commit being built, exactly as CI stamps a published
        # image, so the deployment reports the build it is actually running and the
        # update check can place it. Compose tags what it builds with the service's
        # `image:`, so the rollover below finds it under the same name a pull would
        # have left; `never` is what stops the following `up` replacing it with a
        # registry `latest` that may lag this checkout.
        target=$(head_sha)
        [ -n "$target" ] && { POLARIS_BUILD_SHA="$target"; export POLARIS_BUILD_SHA; }
        POLARIS_WEB_PULL_POLICY="never"; export POLARIS_WEB_PULL_POLICY
        log "building the dashboard image from this checkout${target:+ (${target})}"
        if ! $compose build web; then
            err "the dashboard image could not be built; nothing has been changed"
            exit 1
        fi
    else
        log "pulling the published dashboard image"
        # Up to three tries. A prune elsewhere on the host (a deploy's tidy, the
        # disk sweep) can take a layer while it is being stored, which fails the
        # pull with `commit failed: rename .../ingest/... no such file or
        # directory` though the image is fine; the layers already stored stay,
        # so a retry fetches only what was lost.
        pulled=0
        for attempt in 1 2 3; do
            if docker pull "$web_image"; then
                pulled=1
                break
            fi
            if [ "$attempt" -lt 3 ]; then
                log "the pull failed (try ${attempt} of 3); trying again"
                sleep 5
            fi
        done
        if [ "$pulled" -ne 1 ]; then
            err "could not fetch ${web_image}; nothing has been changed"
            exit 1
        fi
    fi

    # Everything but the dashboard first, so the rollover is the last thing that
    # happens and nothing recreates the web container behind it. --no-deps keeps
    # `depends_on: web` from pulling the dashboard into this step.
    others=$($compose config --services 2>/dev/null | grep -v '^web$' | tr '\n' ' ')

    # The supporting images, best-effort: one the registry cannot serve right now
    # must not abort an update whose point has already been fetched or built. The
    # dashboard is excluded by name - it has just been dealt with, and on a source
    # build pulling it would fetch the very image the build replaced. The same
    # goes for HANDOFF_SERVICES, which run on that image.
    if [ -n "$(printf '%s' "$others" | tr -d ' ')" ]; then
        log "pulling the supporting images"
        pulled=""
        for service in $others; do
            in_list "$service" "$HANDOFF_SERVICES" || pulled="$pulled $service"
        done
        # shellcheck disable=SC2086 # deliberate word splitting: a service list
        [ -z "$pulled" ] || $compose pull $pulled || err "some supporting images could not be pulled; continuing with what is here"

        # On a source build the checkout IS the update, so the sidecars have to be
        # rebuilt from it as well. Without this, compose keeps whatever image it built
        # once and the sidecars silently fall behind the dashboard - which is how an
        # edge guard older than the routes the dashboard writes for it ends up serving
        # 502s for a healthy app. Published deployments need none of this: the pull
        # above already advanced them.
        build_flag=""
        [ "$source" = "build" ] && build_flag="--build"

        # Service by service rather than as a batch, so that what gets recreated
        # is decided by whether THAT service moved - see `roll_service`. A batch
        # `up` reaches the same answer in the ordinary case, but it reaches it
        # silently: this says which container is being replaced and why, which is
        # the difference between an update that can be read afterwards and one
        # that has to be inferred from what broke.
        repair_edge_files

        log "updating the supporting services"
        for service in $others; do
            roll_service "$service"
        done

        # Which of them actually exist afterwards. A batch `up` reports one failure
        # for the whole list, so on its own the line above leaves the operator to
        # guess which service it meant - and the case that matters most, a service
        # this release ADDS and that never gets created, looks exactly like one that
        # was already running. Named here, the update log says which, the dashboard's
        # own screen for it agrees, and the retry gives the common cause (a pull that
        # had not finished when the batch ran) a second chance.
        absent=""
        for service in $others; do
            [ -n "$($compose ps -aq "$service" 2>/dev/null)" ] || absent="$absent $service"
        done
        if [ -n "$absent" ]; then
            err "no container for:$absent"
            for service in $absent; do
                log "starting $service on its own"
                # shellcheck disable=SC2086 # deliberate word splitting: a build flag
                $compose up -d --no-deps $build_flag "$service" || err "$service could not be started"
            done
        fi
    else
        err "could not list the stack's services; only the dashboard is being updated"
    fi

    # Postgres only reads POSTGRES_PASSWORD when it first initializes its volume, so
    # keep the role's password in step with .env before the new dashboard tries to
    # connect with it (the classic P1000 auth failure).
    align_db_password

    log "rolling the dashboard over to the new build"
    if ! roll_dashboard "$web_image"; then
        repair_edge_files
        err "the update did not complete; the previous dashboard is still serving"
        exit 1
    fi

    # No prune here. The dashboard just started redeploys its apps' workers at
    # boot, and an image still being fetched has no container on it: a prune from
    # out here took its layers mid-pull, and the deploy failed with a rename into
    # a path that no longer existed - on every update. What this update
    # superseded is handed back by the dashboard itself, after each deploy and on
    # its timer, through the lock that holds a prune off a pull
    # (apps/web/src/lib/deploy/image-store-lock.ts).

    running=$($compose ps -q web 2>/dev/null | head -n1)
    build=$(docker inspect "$running" --format '{{range .Config.Env}}{{println .}}{{end}}' 2>/dev/null \
        | sed -n 's/^POLARIS_BUILD_SHA=//p' | head -n1)
    log "update complete${build:+ - now running ${build}}"
}

main "$@"
