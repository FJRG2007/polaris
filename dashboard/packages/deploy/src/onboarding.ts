/**
 * Idempotent server-onboarding script. Streamed over SSH to a freshly added
 * remote server to make it ready to run Polaris deployments: install Docker if
 * missing, create the shared proxy network, prepare the deploy/volume roots, and
 * start a Traefik proxy with Let's Encrypt. Pure - it only builds the script text;
 * the caller runs it and streams the output. Written to be safe to re-run.
 *
 * **The edge it starts belongs to the server, not to Polaris.** That is the whole
 * design: a domain on a remote server resolves to that server and is served by
 * that server's Traefik, so an app deployed there keeps answering when the control
 * plane is switched off, unreachable, or at the end of somebody's home broadband.
 * Polaris pushes configuration to it and is never in the request path.
 *
 * Two providers, because they answer different halves of that. The **docker**
 * provider reads the labels a deployed container carries, which is what makes a
 * service routed and firewalled the moment it starts, with nothing to push. The
 * **file** provider reads a directory Polaris writes into over SSH, which is where
 * anything a label cannot express goes - a route that has to dial somewhere other
 * than the container it describes, which is what response rewriting needs.
 */

import { quoteArg } from "./shell.js";
import { PRIVATE_NETWORK_LABEL, REMOTE_EDGE_CONTAINERS } from "./networks.js";

export interface OnboardingOptions {
    /** Shared proxy network name (must match the target's proxyNetwork). */
    readonly proxyNetwork: string;
    /** Contact email for Let's Encrypt registration. */
    readonly acmeEmail: string;
    readonly deployRoot?: string;
    readonly volumeRoot?: string;
    readonly traefikImage?: string;
    /** Image for the co-located WAF sentinel Traefik forwardAuths to. */
    readonly guardImage?: string;
    /** Shared HMAC secret (POLARIS_AUTH_SECRET) so the guard verifies edge tokens
     *  offline. When omitted, the guard is not started - allowlist-only WAF rules
     *  still work natively, but denylist/require-login rules need this. */
    readonly authSecret?: string;
    /** Polaris base URL the guard redirects to for require-login sign-in. */
    readonly publicUrl?: string;
    /**
     * The login Polaris connects as, when the script runs as root on its behalf.
     *
     * Everything after setup - writing a compose file, pushing a route, running
     * `docker compose` - happens as that login, not as root. So the directories
     * it writes into are handed to it, and it joins the docker group, or the
     * server is set up and the first deploy to it still fails on a permission.
     */
    readonly owner?: string;
}

/**
 * Where this server's edge reads the routes Polaris pushes it.
 *
 * Exported because the thing that writes into it over SSH has to name the same
 * directory, and two spellings of a path is how a route silently lands nowhere.
 */
export const DYNAMIC_DIR = "/var/lib/polaris/traefik/dynamic";
/** The file that hands certificate challenges to the edge's private entrypoint. */
export const CHALLENGE_ROUTES_FILE = "polaris-acme.yml";
/** The entrypoint Traefik answers its own challenges on: unpublished, because the
 *  router it adds there outranks everything and answers 404 for a token it does not
 *  hold, which on `web` would stop a challenge meant for a name this edge relays. */
const CHALLENGE_ENTRYPOINT = "acme";
const CHALLENGE_PORT = 8081;
/** Under a relayed hostname's route (200), over every app's (at most 106). */
const CHALLENGE_PRIORITY = 150;

/** The route from port 80 to the challenge entrypoint. */
export function renderChallengeRoutes(): string {
    return [
        "http:",
        "  routers:",
        "    polaris-acme:",
        "      rule: 'PathPrefix(`/.well-known/acme-challenge/`)'",
        "      entryPoints: [web]",
        "      service: polaris-acme",
        `      priority: ${CHALLENGE_PRIORITY}`,
        "  services:",
        "    polaris-acme:",
        "      loadBalancer:",
        "        servers:",
        `          - url: "http://127.0.0.1:${CHALLENGE_PORT}"`,
        ""
    ].join("\n");
}

/**
 * Where this server's guard reads the firewall's address list and the accounts
 * Polaris has re-decided - bans, Tor exits, revoked sessions - pushed over SSH.
 *
 * On disk, not asked for: the guard keeps enforcing the last list it read for as long
 * as Polaris is unreachable, and a ban written with an end time still ends on time.
 */
export const EDGE_INTEL_DIR = "/var/lib/polaris/edge-intel";

/** The snapshot's file name, the same one the local guard reads. */
export const EDGE_INTEL_FILE = "waf-intel.json";

/** How much of its own output each part of the edge keeps: 50 MB, the oldest going
 *  first. Nobody tidies a server up while Polaris is away, and the driver is named
 *  because its options are refused under another one. */
const EDGE_LOGGING = "--log-driver json-file --log-opt max-size=10m --log-opt max-file=5";

const DEFAULT_DEPLOY_ROOT = "/var/lib/polaris/deploy";
const DEFAULT_VOLUME_ROOT = "/var/lib/polaris/volumes";
// The release the local edge runs (the dashboard's compose file). A Traefik
// before v3.6 cannot negotiate the API version of a current Docker Engine and
// discovers no services.
const DEFAULT_TRAEFIK_IMAGE = "traefik:v3.7.22";
const DEFAULT_GUARD_IMAGE = "ghcr.io/fjrg2007/polaris-edge-guard:latest";

/**
 * The builder that turns a repository with no Dockerfile into an image, and the
 * version Polaris expects of it.
 *
 * Pinned and upgraded rather than "whatever is on the box", because this one
 * choice decides which language runtimes exist. A nixpacks from 2024 knows Node
 * 18, 20 and 22 and pins each to one release from its own era; a project asking
 * for Node >=22.12 gets 22.3 and fails its own engine check, and asking that old
 * build for a newer major does not error - it silently falls back to Node 18.
 * Every workaround for that is a worse version of upgrading the tool.
 */
export const NIXPACKS_VERSION = "1.41.0";

/** The one line that brings a machine's builder up to what Polaris expects.
 *  Shown wherever a build fails for want of it, because the operator reading that
 *  is already on a shell and the useful thing to hand them is the command. */
export const BUILDER_UPGRADE_COMMAND = `NIXPACKS_VERSION=${NIXPACKS_VERSION} bash -c "$(curl -fsSL https://nixpacks.com/install.sh)"`;

/**
 * Hand what the login writes into over to it.
 *
 * Only the directories, never what is inside the volume root: that is each
 * container's own data, owned by whatever user the container runs as, and a
 * recursive chown there would break every database on the machine. The deploy
 * root holds only compose files and the dynamic directory only route files, so
 * those are handed over whole. The ACME store under `traefik/` stays root's.
 */
function ownerSteps(owner: string | undefined, deployRoot: string, volumeRoot: string): string[] {
    if (!owner || owner === "root") return [];
    const login = quoteArg(owner);
    return [
        `chown ${login} /var/lib/polaris ${deployRoot} ${volumeRoot}`,
        `chown -R ${login} ${deployRoot} ${DYNAMIC_DIR} ${EDGE_INTEL_DIR}`,
        // Takes effect on the login's next connection, which is every command
        // Polaris sends after this one.
        `if ! id -nG ${login} | tr ' ' '\\n' | grep -qx docker; then usermod -aG docker ${login} 2>/dev/null || addgroup ${login} docker 2>/dev/null || echo "could not add the login to the docker group" >&2; fi`
    ];
}

/** Build the onboarding bash script for a remote server. */
export function onboardingScript(options: OnboardingOptions): string {
    const deployRoot = options.deployRoot ?? DEFAULT_DEPLOY_ROOT;
    const volumeRoot = options.volumeRoot ?? DEFAULT_VOLUME_ROOT;
    const image = options.traefikImage ?? DEFAULT_TRAEFIK_IMAGE;
    const guardImage = options.guardImage ?? DEFAULT_GUARD_IMAGE;
    const net = options.proxyNetwork;
    // The WAF sentinel only starts when a secret is provided; it verifies edge login
    // tokens offline (deny-only rules need no secret but the guard still serves them).
    // Named polaris-edge-guard so the generated forwardAuth address resolves on the
    // proxy network. Not published - reachable only from this server's Traefik.
    const guardSteps = options.authSecret
        ? [
              'echo "== starting WAF guard =="',
              "docker rm -f polaris-edge-guard >/dev/null 2>&1 || true",
              [
                  "docker run -d --name polaris-edge-guard --restart unless-stopped",
                  EDGE_LOGGING,
                  `--network ${net}`,
                  // Read-only: the guard only ever reads the list; Polaris writes it.
                  `-v ${EDGE_INTEL_DIR}:/edge-intel:ro`,
                  `-e POLARIS_EDGE_INTEL_FILE=/edge-intel/${EDGE_INTEL_FILE}`,
                  `-e POLARIS_AUTH_SECRET=${quoteArg(options.authSecret)}`,
                  `-e POLARIS_PUBLIC_URL=${quoteArg(options.publicUrl ?? "")}`,
                  guardImage
              ].join(" ")
          ]
        : [];
    // acmeEmail is validated by the caller; it is only used as a CLI flag value.
    return [
        "set -e",
        'echo "== Polaris server setup =="',
        "if ! command -v docker >/dev/null 2>&1; then",
        '  echo "installing docker...";',
        "  curl -fsSL https://get.docker.com | sh;",
        "fi",
        "docker --version",
        // The builder for repositories with no Dockerfile. Upgraded when it is
        // older than the pin, not merely installed when absent: a machine set up a
        // year ago carries a build that cannot produce a current language runtime,
        // and nothing about that is visible until somebody's app fails its own
        // engine check.
        'echo "== build toolchain =="',
        `NIXPACKS_WANT=${NIXPACKS_VERSION}`,
        "NIXPACKS_HAVE=\"$(nixpacks --version 2>/dev/null | awk '{print $2}')\"",
        'if [ "$NIXPACKS_HAVE" != "$NIXPACKS_WANT" ]; then',
        '  echo "installing nixpacks $NIXPACKS_WANT (found: ${NIXPACKS_HAVE:-none})";',
        // The installer reads the version it should fetch from the environment.
        '  NIXPACKS_VERSION="$NIXPACKS_WANT" bash -c "$(curl -fsSL https://nixpacks.com/install.sh)";',
        "fi",
        "nixpacks --version",
        `mkdir -p ${deployRoot} ${volumeRoot} /var/lib/polaris/traefik ${DYNAMIC_DIR} ${EDGE_INTEL_DIR}`,
        ...ownerSteps(options.owner, deployRoot, volumeRoot),
        `docker network inspect ${net} >/dev/null 2>&1 || docker network create ${net}`,
        // Renamed into place, so the edge never reads half a file.
        `printf %s ${quoteArg(renderChallengeRoutes())} > ${DYNAMIC_DIR}/.${CHALLENGE_ROUTES_FILE}`,
        `mv -f ${DYNAMIC_DIR}/.${CHALLENGE_ROUTES_FILE} ${DYNAMIC_DIR}/${CHALLENGE_ROUTES_FILE}`,
        'echo "== starting Traefik =="',
        "docker rm -f polaris-traefik >/dev/null 2>&1 || true",
        [
            "docker run -d --name polaris-traefik --restart unless-stopped",
            EDGE_LOGGING,
            `--network ${net}`,
            "-p 80:80 -p 443:443",
            "-v /var/run/docker.sock:/var/run/docker.sock:ro",
            "-v /var/lib/polaris/traefik:/traefik",
            `-v ${DYNAMIC_DIR}:/dynamic`,
            image,
            "--providers.docker=true",
            "--providers.docker.exposedbydefault=false",
            `--providers.docker.network=${net}`,
            // Watched rather than read once: Polaris writes into this directory
            // over SSH long after the container started, and a restart to pick up
            // a routing change would be an outage per change.
            "--providers.file.directory=/dynamic",
            "--providers.file.watch=true",
            "--entrypoints.web.address=:80",
            "--entrypoints.websecure.address=:443",
            `--entrypoints.${CHALLENGE_ENTRYPOINT}.address=:${CHALLENGE_PORT}`,
            // Traefik 3 drops a request whose body takes longer than 60 seconds,
            // which cuts any large upload on a slow line; the same bound as the edge
            // on the Polaris host.
            "--entrypoints.web.transport.respondingTimeouts.readTimeout=6h",
            "--entrypoints.websecure.transport.respondingTimeouts.readTimeout=6h",
            "--certificatesresolvers.letsencrypt.acme.httpchallenge=true",
            `--certificatesresolvers.letsencrypt.acme.httpchallenge.entrypoint=${CHALLENGE_ENTRYPOINT}`,
            `--certificatesresolvers.letsencrypt.acme.email=${options.acmeEmail}`,
            "--certificatesresolvers.letsencrypt.acme.storage=/traefik/acme.json",
            // ECDSA keys, the same as the edge on the Polaris host.
            "--certificatesresolvers.letsencrypt.acme.keytype=EC256"
        ].join(" "),
        ...guardSteps,
        // A recreated edge comes back on the proxy network only, and a service kept
        // on its environment's own network is reached by name there - so the edge
        // rejoins every private network already on this server.
        `for n in $(docker network ls -q --filter label=${PRIVATE_NETWORK_LABEL}); do for c in ${REMOTE_EDGE_CONTAINERS.join(" ")}; do docker network connect "$n" "$c" >/dev/null 2>&1 || true; done; done`,
        'echo "== done =="'
    ].join("\n");
}
