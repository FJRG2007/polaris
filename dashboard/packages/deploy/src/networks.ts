/**
 * Which networks a deployed service joins.
 *
 * Every service used to join the one shared proxy network, which meant any
 * container Polaris ran could reach any other by name: a database in one project
 * was a connection string away from an application in somebody else's. An
 * environment now chooses how its services see each other:
 *
 * - `shared` is what every environment made before this does, unchanged.
 * - `environment` gives the environment a private network every service in it
 *   joins. Its services reach each other by name; nothing outside it can.
 * - `links` gives each service a network of its own, and a service joins the
 *   networks of the ones its canvas links point at - so only linked services can
 *   reach each other, and a link drawn on the board is a connection made.
 * - `limited` is `environment` with no way out of the server but the environment's
 *   outgoing proxy, which lets through the addresses its owner listed.
 *
 * In both private modes a service never joins the shared proxy network, routed
 * or not: a routed service on it was reachable by address from every other
 * project's routed services there. The edge reaches it on its private network
 * instead - the daemon attaches this machine's edge (and the dashboard) to every
 * private network it creates, and another server's deploy script and onboarding
 * attach that server's edge - so a domain still answers, and only the services
 * beside it (or linked to it) can dial it.
 *
 * Beside those, every service gets private names - `<name>.polaris.internal`
 * and the bare `<name>` - on a network that carries nothing else: its
 * environment's names network, or in `links` mode one of its own that the
 * services linking to it join. The names are chosen by the service's owner, so
 * Polaris's own containers (the dashboard, the edge) never join these: a name
 * somebody picked can never answer a lookup the stack makes for its own.
 *
 * Pure: the names are derived from ids, so a network is found again by name on
 * every deploy, and the daemon that creates it recognizes the shape.
 */

import { shortHash } from "./naming.js";

export const NETWORK_MODES = ["shared", "environment", "links", "limited"] as const;
export type NetworkMode = (typeof NETWORK_MODES)[number];

/** The prefix every private network carries - the only names the daemon creates. */
export const PRIVATE_NETWORK_PREFIX = "polaris-net-";

/** The private network an environment's services share. */
export function environmentNetwork(environmentId: string): string {
    return `${PRIVATE_NETWORK_PREFIX}e${shortHash(`environment:${environmentId}`, 10)}`;
}

/** The private network one service answers on in `links` mode. */
export function serviceNetwork(serviceId: string): string {
    return `${PRIVATE_NETWORK_PREFIX}s${shortHash(`service:${serviceId}`, 10)}`;
}

/** The network an environment's services carry their private names on. */
export function namesNetwork(environmentId: string): string {
    return `${PRIVATE_NETWORK_PREFIX}n${shortHash(`names:${environmentId}`, 10)}`;
}

/** The network one service carries its private names on in `links` mode. */
export function serviceNamesNetwork(serviceId: string): string {
    return `${PRIVATE_NETWORK_PREFIX}p${shortHash(`names:${serviceId}`, 10)}`;
}

/** The network a link between two projects runs over: only its two services. */
export function crossLinkNetwork(linkId: string): string {
    return `${PRIVATE_NETWORK_PREFIX}x${shortHash(`link:${linkId}`, 10)}`;
}

/** The network the services of an environment that limits its outgoing
 *  connections share: created with no route off the server. */
export function limitedNetwork(environmentId: string): string {
    return `${PRIVATE_NETWORK_PREFIX}c${shortHash(`limited:${environmentId}`, 10)}`;
}

/** The same environment's names network, with no route off the server either. */
export function limitedNamesNetwork(environmentId: string): string {
    return `${PRIVATE_NETWORK_PREFIX}m${shortHash(`limited-names:${environmentId}`, 10)}`;
}

/** Whether a network is created with no route off the server. */
export function isRoutelessNetwork(name: string): boolean {
    return /^polaris-net-[icm][a-f0-9]{10}$/.test(name);
}

/** Whether a name is one of these, in exactly the shape the daemon accepts. */
export function isPrivateNetwork(name: string): boolean {
    return /^polaris-net-[esnpxcm][a-f0-9]{10}$/.test(name);
}

/** Whether a private network carries names a service's owner chose - the kind
 *  Polaris's own containers never join. */
export function isNamesNetwork(name: string): boolean {
    return /^polaris-net-[npxm][a-f0-9]{10}$/.test(name);
}

/** A link on an environment's canvas, from one service to another. */
export interface ServiceLink {
    readonly source: string;
    readonly target: string;
}

/** The links an environment's stored canvas layout holds. Anything malformed is
 *  read as no links, which in `links` mode means no service reaches another. */
export function linksOfLayout(layout: string | null | undefined): ServiceLink[] {
    if (!layout) return [];
    try {
        const parsed = JSON.parse(layout) as { links?: unknown };
        if (!Array.isArray(parsed.links)) return [];
        return parsed.links.flatMap((link: unknown) => {
            const entry = link as { source?: unknown; target?: unknown } | null;
            return entry && typeof entry.source === "string" && typeof entry.target === "string"
                ? [{ source: entry.source, target: entry.target }]
                : [];
        });
    } catch {
        return [];
    }
}

export interface NetworkPlanInput {
    readonly mode: NetworkMode;
    /** The shared proxy network the target's edge routes through. */
    readonly proxyNetwork: string;
    readonly environmentId: string;
    readonly serviceId: string;
    /** @deprecated Ignored: `shared` mode joins the proxy network whatever it
     *  says, and a private mode never does (see the module notes). */
    readonly joinsProxy?: boolean;
    /** The canvas links, for `links` mode. */
    readonly links?: readonly ServiceLink[];
    /** Whether the service carries private names: the target makes names
     *  networks. Off leaves the networks exactly as they were before names. */
    readonly names?: boolean;
    /** The networks of the links to other projects this service is on. */
    readonly crossLinks?: readonly string[];
}

/**
 * The networks one service joins, proxy first when it joins it at all, so the
 * edge's routing is exactly as it was for every service that still needs it.
 */
export function serviceNetworks(input: NetworkPlanInput): string[] {
    // Nothing with a route out, a link to another project included.
    if (input.mode === "limited")
        return [
            limitedNetwork(input.environmentId),
            ...(input.names ? [limitedNamesNetwork(input.environmentId)] : [])
        ];
    // The names networks go last, so the edge - which takes a service's first
    // network as the one it dials it on - never picks one it is not on.
    const names = input.names ? [...namesNetworksOf(input), ...(input.crossLinks ?? [])] : [];
    if (input.mode === "shared") return [input.proxyNetwork, ...names];
    // Private: the edge dials the first network, which it is attached to.
    if (input.mode === "environment")
        return [environmentNetwork(input.environmentId), ...names];
    // Its own, so what links to it can reach it, and each one it links to. A link
    // in either direction is a connection both ways, because a reply travels the
    // same network the request came in on.
    return [
        serviceNetwork(input.serviceId),
        ...linkedPeers(input).map(serviceNetwork),
        ...names
    ];
}

/** The services one service links to on its environment's canvas, sorted. */
function linkedPeers(input: Pick<NetworkPlanInput, "serviceId" | "links">): string[] {
    const peers = new Set<string>();
    for (const link of input.links ?? []) {
        if (link.source === input.serviceId && link.target !== input.serviceId)
            peers.add(link.target);
    }
    return [...peers].sort();
}

/**
 * The names networks a service joins: the one its own names are on, then - in
 * `links` mode - the names networks of the services it links to, so it can call
 * them by name. Never a network Polaris's own containers are on.
 */
function namesNetworksOf(
    input: Pick<NetworkPlanInput, "mode" | "environmentId" | "serviceId" | "links">
): string[] {
    if (input.mode !== "links") return [namesNetwork(input.environmentId)];
    return [serviceNamesNetwork(input.serviceId), ...linkedPeers(input).map(serviceNamesNetwork)];
}

/** The network a service's own private names go on (see `namesNetworksOf`). */
export function ownNamesNetwork(
    input: Pick<NetworkPlanInput, "mode" | "environmentId" | "serviceId">
): string {
    if (input.mode === "limited") return limitedNamesNetwork(input.environmentId);
    return input.mode === "links"
        ? serviceNamesNetwork(input.serviceId)
        : namesNetwork(input.environmentId);
}

/**
 * Whether a service in a private mode has to be on the proxy network: never any
 * more. The edge reaches it on the private network it is attached to (see the
 * module notes), so staying on the proxy only let other projects reach it.
 *
 * @deprecated Always false; kept for callers that still ask.
 */
export function joinsProxy(_service: {
    readonly local: boolean;
    readonly published: boolean;
    readonly routed: boolean;
}): boolean {
    return false;
}

/** The label every private network is created with - the daemon uses the same -
 *  so the ones nothing wants any more can be found without touching anyone else's. */
export const PRIVATE_NETWORK_LABEL = "polaris.network=private";

/** The containers another server's edge runs as (see `onboardingScript`). They
 *  dial services by name, so they join every private network on that server - a
 *  domain added after a deploy is then reachable without redeploying the service. */
export const REMOTE_EDGE_CONTAINERS = ["polaris-traefik", "polaris-edge-guard"] as const;

/** How many subnets are tried before giving up. */
const SUBNET_ATTEMPTS = 32;

/** FNV-1a over the name, the daemon's own hash, so a network asks for the same
 *  range on every server and every attempt order matches. */
function nameHash(name: string): number {
    let hash = 0x811c9dc5;
    for (const byte of Buffer.from(name, "utf8")) {
        hash ^= byte;
        hash = Math.imul(hash, 0x01000193) >>> 0;
    }
    return hash >>> 0;
}

/**
 * The `/24` a network tries on its `attempt`th go, out of Polaris's own range
 * (10.208.0.0/12, the daemon's `subnets.rs`). Never left to the engine, whose
 * default pools include 192.168.0.0/16 and with it a Starlink dish's address.
 */
export function privateSubnet(name: string, attempt: number): string {
    const slot = ((nameHash(name) + attempt) >>> 0) % 4096;
    return `10.${208 + (slot >> 8)}.${slot % 256}.0/24`;
}

/**
 * The shell statements that make sure each private network exists on another
 * server before compose is asked to join it, and that its edge is on it.
 *
 * The same thing the daemon does on this machine, in a form an SSH session can
 * run: create the network when it is missing, on a subnet of Polaris's own range
 * that the server has no route into, and fail with a sentence when none works.
 * Only names in the private shape are ever acted on.
 */
export function ensurePrivateNetworksScript(names: readonly string[], swarm: boolean): string[] {
    const driver = swarm ? "--driver overlay --attachable" : "--driver bridge";
    const statements: string[] = [];
    for (const name of [...new Set(names)].filter(isPrivateNetwork)) {
        const routeless = isRoutelessNetwork(name);
        const create = `docker network create --label ${PRIVATE_NETWORK_LABEL} ${routeless ? "--internal " : ""}${driver}`;
        const ranges = Array.from({ length: SUBNET_ATTEMPTS }, (_, attempt) =>
            privateSubnet(name, attempt)
        );
        // A range the server already routes (its LAN, a VPN) is passed over.
        const routed = `ip -4 route show root "$s" 2>/dev/null; ip -4 route show match "$s" 2>/dev/null | grep -v '^default'`;
        // A bridge is asked for dual stack first, as the daemon does; an engine
        // that cannot give it one refuses and the network is made IPv4-only.
        const dual = swarm ? "" : `${create} --ipv6 --subnet "$s" ${name} >/dev/null 2>&1 || `;
        const missing = [
            `for s in ${ranges.join(" ")}; do [ -z "$( { ${routed}; } )" ] || continue; { ${dual}${create} --subnet "$s" ${name} >/dev/null 2>&1; } && break; done`,
            `docker network inspect ${name} >/dev/null 2>&1 || { echo "could not create network ${name}: this server has no address range left for another network" >&2; exit 1; }`
        ];
        statements.push(
            `if ! docker network inspect ${name} >/dev/null 2>&1; then ${missing.join("; ")}; fi`
        );
        if (routeless)
            statements.push(
                `test "$(docker network inspect --format '{{.Internal}}' ${name})" = true || { echo "network ${name} has a route out of this server" >&2; exit 1; }`
            );
        // The edge dials containers by the names Polaris gave them, so it never
        // joins a network that carries names somebody chose.
        if (!isNamesNetwork(name)) {
            statements.push(
                `for c in ${REMOTE_EDGE_CONTAINERS.join(" ")}; do docker network connect ${name} "$c" >/dev/null 2>&1 || true; done`
            );
        }
    }
    return statements;
}

/** The label of a project's own default network that Polaris gave a range to. */
const OWN_DEFAULT_LABEL = "polaris.network=default";

/**
 * The shell statements that give a project's default network a range when the
 * engine has none left to hand out - some thirty for every network on the
 * server, after which another project could not start. The daemon does the same
 * on Polaris's own machine (`networks.rs`, `default_subnet`).
 *
 * They leave `$polaris_net` empty, and compose to do as it always did, unless the
 * engine has run out or the network already has a range from here; then it names
 * a second compose file holding that range, written at `file`.
 */
export function defaultNetworkScript(project: string, file: string): string[] {
    if (!/^[a-z0-9][a-z0-9-]{0,63}$/.test(project)) throw new Error("not a project name");
    const name = `${project}_default`;
    const probe = `polaris-range-probe-${nameHash(name).toString(16).padStart(8, "0")}`;
    const ranges = Array.from({ length: SUBNET_ATTEMPTS }, (_, attempt) =>
        privateSubnet(name, attempt)
    );
    const routed = `ip -4 route show root "$s" 2>/dev/null; ip -4 route show match "$s" 2>/dev/null | grep -v '^default'`;
    const remove = `docker network rm ${probe} >/dev/null 2>&1 || true`;
    const look = `docker network inspect --format '{{index .Labels "polaris.network"}} {{range .IPAM.Config}}{{.Subnet}} {{end}}' ${name} 2>/dev/null`;
    const pick = `for s in ${ranges.join(" ")}; do [ -z "$( { ${routed}; } )" ] || continue; if docker network create --subnet "$s" ${probe} >/dev/null 2>&1; then ${remove}; polaris_range=$s; break; fi; done`;
    const body = `networks:\\n  default:\\n    labels:\\n      - "${OWN_DEFAULT_LABEL}"\\n    ipam:\\n      config:\\n        - subnet: "%s"\\n`;
    return [
        "polaris_net=; polaris_range=",
        `if polaris_has=$(${look}); then case "$polaris_has" in "default "*) set -- $polaris_has; polaris_range=\${2:-};; esac; elif polaris_said=$(docker network create ${probe} 2>&1); then ${remove}; else case "$polaris_said" in *"fully subnetted"*) ${pick};; esac; fi`,
        `if [ -n "$polaris_range" ]; then polaris_net="${file}"; printf '${body}' "$polaris_range" > "$polaris_net"; fi`
    ];
}

/**
 * The shell statements that close a link between two projects on another server
 * at once - the same as the daemon's `cut`: every container on the link's network
 * is disconnected, and the statements fail unless nothing is left on it. Only a
 * link network is ever named; one that is not there is nothing to close.
 */
export function cutLinkNetworkScript(name: string): string[] {
    if (!/^polaris-net-x[a-f0-9]{10}$/.test(name))
        throw new Error("only a link network can be cut");
    const attached = `docker network inspect --format '{{range $id, $c := .Containers}}{{$id}} {{end}}' ${name}`;
    return [
        `if docker network inspect ${name} >/dev/null 2>&1; then ` +
            `for c in $(${attached}); do docker network disconnect -f ${name} "$c" || exit 1; done; ` +
            `test -z "$(${attached} | tr -d ' ')" || { echo "${name} still has containers on it" >&2; exit 1; }; fi`
    ];
}

/** The private networks in a list, in order - what a connector or an edge has to
 *  join to reach a service by name once it has left the proxy network. Never a
 *  names network: those are for the services beside it alone. */
export function privateNetworksOf(networks: readonly string[]): string[] {
    return [...new Set(networks.filter((name) => isPrivateNetwork(name) && !isNamesNetwork(name)))];
}
