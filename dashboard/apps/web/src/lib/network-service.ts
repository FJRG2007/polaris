/**
 * Network topology and exposure strategy. Classifies the box Polaris runs on -
 * cloud VM, VPS, home LAN behind a router, or a carrier-NAT line (the
 * `ServerEnvironment` taxonomy in @polaris/core, which registered SSH hosts share)
 * - and derives how auto-generated domains should be exposed so an app never gets
 * a subdomain that silently does not work off the LAN.
 *
 * Detection is a starting point, not the truth: the operator can answer where the
 * box lives and can override the exposure mode and wildcard domain. Config lives
 * in the Setting table (no schema change).
 */

import { getSetting, setSetting } from "./setting-store";
import { actingEnvironment, INBOUND_KEY, lineIsCgnat, readReach } from "./backup-access/inbound";
import { deployZoneBase, zoneDnsVerified } from "./domain-zones";
import { DEFAULT_SUBDOMAIN_BASE, magicDomain, normalizeZoneName } from "@polaris/deploy";
import { HostdClient } from "@polaris/hostd-client";
import { deployBase, duckdnsConfigured, getPublicIp } from "./domain-service";
import {
    isCarrierGradeNat,
    isIpv4,
    isPrivateIp,
    isPublicIpv4,
    SERVER_ENVIRONMENTS,
    serverEnvironmentGroup,
    type ServerEnvironment
} from "@polaris/core";

/**
 * - `auto`     : classify from detection (public IP -> public, else LAN-only).
 * - `lan`      : free subdomains embed the LAN IP; reachable only on the network.
 * - `public`   : the box's IP is internet-reachable; free subdomains get real TLS.
 * - `wildcard` : the operator points `*.<domain>` at their public IP; Polaris
 *                mints `<app>.<domain>` and gets a Let's Encrypt cert.
 * - `tunnel`   : public access is via a Cloudflare/ngrok tunnel per service; the
 *                auto domain stays LAN-only and the UI points at the tunnel.
 */
export type NetworkMode = "auto" | "lan" | "public" | "wildcard" | "tunnel";
export type EffectiveMode = Exclude<NetworkMode, "auto">;

export const MODES: NetworkMode[] = ["auto", "lan", "public", "wildcard", "tunnel"];

const KEYS = {
    mode: "network.mode",
    wildcardDomain: "network.wildcardDomain",
    detectedIp: "network.detectedPublicIp",
    detectedAt: "network.detectedPublicIpAt",
    history: "network.publicIpHistory",
    environment: "network.environment",
    detectedEnvironment: "network.detectedEnvironment",
    detectedEnvironmentAt: "network.detectedEnvironmentAt",
    detectedEnvironmentIp: "network.detectedEnvironmentIp",
    detectedEnvironmentVersion: "network.detectedEnvironmentVersion"
} as const;

/**
 * Bumped whenever the classification rules change, so a detection stored by an
 * older rule set is ignored and run again instead of being trusted. Version 2:
 * an address-shape guess is no longer a detection (a VPS whose dashboard only
 * sees its docker bridge was stored as a home LAN).
 */
const DETECTION_VERSION = "2";

/** Where Polaris is hosted, inferred from cloud signals. */
export type ServerPlacement = "cloud" | "home" | "unknown";

/** True when a cloud metadata service answers on the 169.254.169.254 link-local
 *  address (200 on IMDSv1, 401 on IMDSv2, 403/404 elsewhere - any answer counts):
 *  only a cloud network routes it, so this is the strongest "this is a VM" signal. */
async function cloudMetadataReachable(): Promise<boolean> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 1500);
    try {
        await fetch("http://169.254.169.254/latest/meta-data/", {
            cache: "no-store",
            signal: controller.signal,
            headers: { "Metadata-Flavor": "Google" }
        });
        return true;
    } catch {
        return false;
    } finally {
        clearTimeout(timer);
    }
}

/** A stored setting read back as an environment, or null when absent or from a
 *  version that knew a value this one does not. */
function asEnvironment(value: string | null): ServerEnvironment | null {
    return value && SERVER_ENVIRONMENTS.includes(value as ServerEnvironment)
        ? (value as ServerEnvironment)
        : null;
}

/** The last detection, or null when none is stored or it was made by an older
 *  rule set (see `DETECTION_VERSION`). */
async function storedDetection(): Promise<ServerEnvironment | null> {
    if ((await getSetting(KEYS.detectedEnvironmentVersion)) !== DETECTION_VERSION) return null;
    return asEnvironment(await getSetting(KEYS.detectedEnvironment));
}

/** The addresses on the host's own interfaces, read by the host daemon, or null
 *  when there is no daemon (limited edition), it predates the endpoint, or it
 *  failed. The dashboard's own interfaces are a docker bridge and say nothing. */
async function hostInterfaceAddresses(): Promise<string[] | null> {
    try {
        const client = new HostdClient();
        if (!(await client.configured())) return null;
        return await client.hostAddresses();
    } catch {
        return null;
    }
}

export interface EnvironmentSignals {
    /** A cloud metadata service answered. */
    metadata: boolean;
    /** The host's own interface addresses, null when they could not be read. */
    hostAddresses: string[] | null;
    /** The address the internet sees this box as, null when nobody answered. */
    externalIp: string | null;
    /** The stored inbound verdict says this external address is a carrier NAT. */
    reachCgnat: boolean;
}

/**
 * Classify from what was observed, answering "unknown" rather than guessing:
 * - a metadata service is a cloud VM;
 * - the external address held on one of the host's own interfaces is a machine
 *   that owns its public address (VPS, dedicated server);
 * - carrier-NAT space, or an inbound verdict that says so, is a CGNAT line;
 * - a host whose addresses are all private while the internet sees another one is
 *   behind a router doing NAT (home or office LAN);
 * - anything else, including a host whose addresses could not be read, is unknown.
 *   A VPS provider can also NAT a private interface, which looks exactly like a
 *   home router from inside, so that case only ever reaches home-nat when the host
 *   holds no public address at all.
 */
export function classifyEnvironment(signals: EnvironmentSignals): ServerEnvironment {
    const { metadata, hostAddresses, externalIp, reachCgnat } = signals;
    if (metadata) return "cloud";
    const held = externalIp?.toLowerCase();
    if (held && hostAddresses?.some((address) => address.toLowerCase() === held)) return "vps";
    if (externalIp && (isCarrierGradeNat(externalIp) || reachCgnat)) return "home-cgnat";
    const v4 = (hostAddresses ?? []).filter(isIpv4);
    if (externalIp && v4.length > 0 && v4.every((address) => isPrivateIp(address)))
        return "home-nat";
    return "unknown";
}

/**
 * Classify the box Polaris runs on from the cloud-metadata probe, the host's own
 * interface addresses (read by the host daemon, which is on the host network)
 * and the address the internet sees it as. See `classifyEnvironment`.
 *
 * A `cloud` answer reads the network itself and a VM does not move, so it is kept
 * for the life of the machine. Everything else is kept for the detection TTL and
 * is run again as soon as the external address changes. A detection stored by an
 * older rule set is ignored, so a box misclassified before is re-evaluated on its
 * own.
 */
export async function detectLocalEnvironment(force = false): Promise<ServerEnvironment> {
    const externalIp = await detectPublicIp(force);
    if (!force) {
        const cached = await storedDetection();
        if (cached === "cloud") return cached;
        if (cached) {
            const at = Number(await getSetting(KEYS.detectedEnvironmentAt));
            const from = await getSetting(KEYS.detectedEnvironmentIp);
            const fresh = Number.isFinite(at) && Date.now() - at < DETECT_TTL_MS;
            if (fresh && from === (externalIp ?? "")) return cached;
        }
    }
    const [metadata, hostAddresses] = await Promise.all([
        cloudMetadataReachable(),
        hostInterfaceAddresses()
    ]);
    // The echo services see the carrier's shared address on a CGNAT line, which
    // looks public: the stored inbound verdict for that same address is what tells
    // the two apart.
    const reach = readReach(await getSetting(INBOUND_KEY));
    const environment = classifyEnvironment({
        metadata,
        hostAddresses,
        externalIp,
        reachCgnat: Boolean(externalIp) && lineIsCgnat(reach) && reach?.publicIp === externalIp
    });
    await setSetting(KEYS.detectedEnvironment, environment);
    await setSetting(KEYS.detectedEnvironmentAt, String(Date.now()));
    await setSetting(KEYS.detectedEnvironmentIp, externalIp ?? "");
    await setSetting(KEYS.detectedEnvironmentVersion, DETECTION_VERSION);
    return environment;
}

export interface LocalEnvironment {
    /** The classification to act on: the operator's answer, else the detection. */
    environment: ServerEnvironment;
    /** What Polaris detected on its own, offered as the default when asking. */
    detected: ServerEnvironment;
    /** True when the operator answered, so the value is not just a guess. */
    confirmed: boolean;
    /** What safety decisions act on: a carrier NAT detected now wins over an
     *  answer given while the line was another one. */
    acting: ServerEnvironment;
}

/** Where the Polaris box lives, preferring the operator's answer over detection:
 *  no probe can see a router's port forwarding or a CGNAT line from the inside. */
export async function getLocalEnvironment(force = false): Promise<LocalEnvironment> {
    const stored = asEnvironment(await getSetting(KEYS.environment));
    const answered = stored && stored !== "unknown" ? stored : null;
    // An answered box never pays for the probes: the answer wins anyway and the
    // suggestion is only offered while there is none. Report the last detection as
    // it stands rather than running a fresh one behind a render.
    if (answered && !force) {
        const detected = (await storedDetection()) ?? "unknown";
        const reach = readReach(await getSetting(INBOUND_KEY));
        return {
            environment: answered,
            detected,
            confirmed: true,
            acting: actingEnvironment(answered, detected, reach)
        };
    }
    const detected = await detectLocalEnvironment(force);
    const reach = readReach(await getSetting(INBOUND_KEY));
    return {
        environment: answered ?? detected,
        detected,
        confirmed: Boolean(answered),
        acting: actingEnvironment(answered, detected, reach)
    };
}

/** Store the operator's answer for the local box ("unknown" clears it, so
 *  detection takes over again). */
export async function setLocalEnvironment(environment: ServerEnvironment): Promise<void> {
    await setSetting(KEYS.environment, environment === "unknown" ? null : environment);
}

/**
 * Coarse hosting group for the exposure guidance, derived from the environment.
 * Never probes on its own: `getNetworkStatus` is awaited on request paths that
 * must stay fast (share links, domain resolution), so this reads the operator's
 * answer and the last detection and settles for "unknown" rather than blocking a
 * request on the metadata and echo-service walks. Pass `force` from an explicit
 * re-detect action to refresh it.
 */
export async function detectPlacement(force = false): Promise<ServerPlacement> {
    let environment: ServerEnvironment;
    if (force) {
        environment = (await getLocalEnvironment(true)).environment;
    } else {
        const answered = asEnvironment(await getSetting(KEYS.environment));
        const detected = await storedDetection();
        // Nothing known yet (a fresh install): warm the cache in the background so
        // the next load is classified, rather than reporting "unknown" until
        // someone opens Servers or hits re-detect.
        if (!answered && !detected) void detectLocalEnvironment().catch(() => undefined);
        environment = answered ?? detected ?? "unknown";
    }
    const group = serverEnvironmentGroup(environment);
    if (group === "datacenter") return "cloud";
    return group === "home" ? "home" : "unknown";
}

/** Re-detect the public IP if the cached value is older than this. */
const DETECT_TTL_MS = 6 * 60 * 60 * 1000;

/** The echo services asked for the public address, in the order a plain lookup tries them. */
const ECHO_SERVICES = [
    "https://api.ipify.org",
    "https://ifconfig.me/ip",
    "https://icanhazip.com"
] as const;

/** How many addresses this box answered on before the current one are remembered. */
const HISTORY_SIZE = 10;

/**
 * Ask the echo services for the public address, starting at `first` and walking
 * round the list, and answer null when none of them gave one. Never falls back
 * to a remembered value: a caller about to rewrite DNS must be able to tell "the
 * address is X" from "nobody answered". Starting two reads at different services
 * makes them independent.
 */
export async function probePublicIp(first = 0): Promise<string | null> {
    for (let step = 0; step < ECHO_SERVICES.length; step += 1) {
        const url = ECHO_SERVICES[(first + step) % ECHO_SERVICES.length] ?? ECHO_SERVICES[0];
        try {
            const controller = new AbortController();
            const timer = setTimeout(() => controller.abort(), 4000);
            const res = await fetch(url, { cache: "no-store", signal: controller.signal });
            clearTimeout(timer);
            if (!res.ok) continue;
            const ip = (await res.text()).trim();
            if (/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) return ip;
        } catch {
            // Try the next provider (offline, blocked, or a slow endpoint).
        }
    }
    return null;
}

/**
 * The addresses this box answered on before, newest first. Written whenever a
 * detection finds a new address, so the DNS follower can still recognize a record
 * as one of ours after something else has refreshed the remembered address.
 */
export async function publicIpHistory(): Promise<string[]> {
    try {
        const parsed: unknown = JSON.parse((await getSetting(KEYS.history)) ?? "[]");
        return Array.isArray(parsed)
            ? parsed.filter((entry): entry is string => typeof entry === "string")
            : [];
    } catch {
        return [];
    }
}

/** Remember a freshly detected address, keeping the one it replaces in the history. */
export async function rememberPublicIp(ip: string): Promise<void> {
    const previous = await getSetting(KEYS.detectedIp);
    if (previous && previous !== ip) {
        const history = [
            previous,
            ...(await publicIpHistory()).filter((entry) => entry !== previous && entry !== ip)
        ];
        await setSetting(KEYS.history, JSON.stringify(history.slice(0, HISTORY_SIZE)));
    }
    await setSetting(KEYS.detectedIp, ip);
    await setSetting(KEYS.detectedAt, String(Date.now()));
}

let probing: Promise<string | null> | null = null;

/** Ask an echo service now, once at a time however many screens ask together. */
function probeAndRemember(): Promise<string | null> {
    probing ??= probePublicIp()
        .then(async (ip) => {
            if (ip) await rememberPublicIp(ip);
            return ip ?? getSetting(KEYS.detectedIp);
        })
        .finally(() => {
            probing = null;
        });
    return probing;
}

/**
 * The box's external public IP, from an echo service, cached with a TTL.
 *
 * A known address is answered at once, and an old one is checked again behind
 * it: the settings screen asked for this on every visit, and once the six hours
 * were up it waited on up to three HTTP timeouts before drawing. Only a box that
 * has never detected one, or `force`, waits for the probe.
 */
export async function detectPublicIp(force = false): Promise<string | null> {
    if (!force) {
        const at = Number(await getSetting(KEYS.detectedAt));
        const cached = await getSetting(KEYS.detectedIp);
        if (cached) {
            if (!Number.isFinite(at) || Date.now() - at >= DETECT_TTL_MS)
                void probeAndRemember().catch(() => undefined);
            return cached;
        }
    }
    return probeAndRemember();
}

/**
 * The address this network reaches the internet from, as last detected, without
 * ever probing on the way.
 *
 * For the pages that pair it with a private address: a device seen at
 * 10.0.1.131 reached Polaris over the local network, so it is on that
 * network, and what the internet sees of it is what the internet sees of this
 * box. Saying only "10.0.1.131" leaves a person unable to connect the phone
 * on the sofa with the three sessions listed under a public address, which are
 * the same phone.
 *
 * A split-tunnel VPN is the case this is wrong for - a client that is on the
 * network but does not leave through it - which is why it is shown as the
 * network's address rather than the device's, and why it never decides anything.
 *
 * `detectPublicIp` is the one that goes out to an echo service; this reads what
 * that last found and refreshes it behind the render, because a session list
 * must not wait on three HTTP timeouts to draw a table.
 */
export async function networkPublicIp(): Promise<string | null> {
    const [cached, at] = await Promise.all([
        getSetting(KEYS.detectedIp),
        getSetting(KEYS.detectedAt)
    ]);
    const stamp = Number(at);
    if (!Number.isFinite(stamp) || Date.now() - stamp >= DETECT_TTL_MS) {
        void detectPublicIp().catch(() => undefined);
    }
    return cached || null;
}

export interface NetworkStatus {
    /** The stored mode (may be "auto"). */
    mode: NetworkMode;
    /** The resolved mode after auto-classification. */
    effectiveMode: EffectiveMode;
    /** The IP free subdomains embed today (the box's LAN IP on a home server). */
    subdomainIp: string | null;
    /** The box's external public IP, when detectable. */
    publicIp: string | null;
    /** True when the subdomain IP is private, so auto subdomains are LAN-only. */
    natted: boolean;
    /** True when the subdomain IP is itself internet-reachable. */
    autoSubdomainsPublic: boolean;
    /** The wildcard base domain the operator configured (empty if none). */
    wildcardDomain: string;
    /** True when it comes from the zone layout, so editing it here would be ignored. */
    wildcardManaged: boolean;
    /** True when the wildcard can be handed out: a zone's DNS has been seen resolving
     *  here, or the domain was named by hand and is the operator's own statement. */
    wildcardReady: boolean;
    /** The free-subdomain magic base (sslip.io by default). */
    subdomainBase: string;
    /** Whether the box looks like a cloud VM or a home/office server. */
    placement: ServerPlacement;
    /** Whether a DuckDNS subdomain + token are configured. */
    duckdns: boolean;
}

export async function getNetworkStatus(): Promise<NetworkStatus> {
    const [
        storedMode,
        storedWildcard,
        zoneBase,
        zoneVerified,
        subdomainIp,
        publicIp,
        base,
        placement,
        duckdns
    ] = await Promise.all([
        getSetting(KEYS.mode),
        getSetting(KEYS.wildcardDomain),
        deployZoneBase(),
        zoneDnsVerified(),
        getPublicIp(),
        detectPublicIp(),
        deployBase(),
        detectPlacement(),
        duckdnsConfigured()
    ]);
    // The zone layout is the source of truth once a base domain is configured: the
    // guided setup writes it, and every deploy zone already carries its own wildcard
    // record. The standalone field stays as the fallback for setups that predate it.
    const wildcard = zoneBase ?? storedWildcard;
    const mode = MODES.includes(storedMode as NetworkMode) ? (storedMode as NetworkMode) : "auto";
    // IPv4 only: the free subdomain encodes the address in a DNS label, which a
    // public IPv6 cannot survive - treating one as reachable would mint a hostname
    // with colons in it and ask Let's Encrypt to certify it.
    const autoSubdomainsPublic = Boolean(subdomainIp) && isPublicIpv4(subdomainIp!);
    const natted = !autoSubdomainsPublic || (Boolean(publicIp) && publicIp !== subdomainIp);
    // A zone layout is an intention until its wildcard has been seen resolving to this
    // server, so the wildcard is only exposed once the DNS check has passed: minting
    // `<app>.plr.example.com` before the record exists hands out a hostname nothing
    // resolves and asks Let's Encrypt to validate it, once per service. Until then the
    // free subdomain stays, and the mode flips on its own when the check succeeds. The
    // legacy standalone field is the operator's own statement about DNS they manage, so
    // it needs no proof - but it does not promote the mode on its own either.
    const wildcardReady = zoneBase ? zoneVerified : Boolean(storedWildcard);
    const fallbackMode: EffectiveMode = autoSubdomainsPublic ? "public" : "lan";
    const effectiveMode: EffectiveMode =
        mode === "auto"
            ? zoneBase && zoneVerified
                ? "wildcard"
                : fallbackMode
            : mode === "wildcard" && !wildcardReady
              ? fallbackMode
              : mode;
    return {
        mode,
        effectiveMode,
        subdomainIp,
        publicIp,
        natted,
        autoSubdomainsPublic,
        wildcardDomain: wildcard ?? "",
        wildcardManaged: Boolean(zoneBase),
        wildcardReady,
        subdomainBase: base,
        placement,
        duckdns
    };
}

export async function setNetworkConfig(input: {
    mode?: NetworkMode;
    wildcardDomain?: string;
}): Promise<void> {
    if (input.mode !== undefined && MODES.includes(input.mode))
        await setSetting(KEYS.mode, input.mode);
    if (input.wildcardDomain !== undefined) {
        const clean = input.wildcardDomain
            .trim()
            .replace(/^https?:\/\//, "")
            .replace(/^\*\./, "")
            .replace(/\/+$/, "");
        await setSetting(KEYS.wildcardDomain, clean || null);
    }
}

/** How a new auto domain should be exposed, decided from the topology and mode. */
export interface AutoDomainPlan {
    hostname: string;
    cert: "internal" | "le" | "none";
    /** "lan" marks a subdomain that only resolves on the local network. */
    kind: "auto" | "lan";
}

/**
 * Resolve the hostname + cert for a service's free auto domain from the network
 * mode, so it is honest about reachability: a wildcard/public setup mints a real,
 * internet-reachable name with Let's Encrypt; otherwise a LAN-only sslip.io name
 * served by the internal CA, flagged so the UI can say so instead of pretending it
 * works everywhere. Null when no IP or domain is known at all.
 */
/**
 * A service's name in a wildcard domain the operator owns: the service's own name
 * (`planner.plr.example.com`) while nothing else holds it, else the hashed form that
 * cannot collide (`planner-244b84.plr.example.com`). The plain name is what people
 * expect to type; the hash only ever settles a clash.
 */
async function wildcardName(
    name: string,
    wildcard: string,
    free?: (hostname: string) => Promise<boolean>
): Promise<string> {
    const label = normalizeZoneName(name);
    const plain = label ? `${label}.${wildcard}` : "";
    return plain && free && (await free(plain)) ? plain : magicDomain(name, "", wildcard);
}

/**
 * `free` says whether a hostname is still unclaimed; without it a wildcard name
 * is always the hashed one.
 */
export async function resolveAutoDomain(
    name: string,
    override?: { ip: string; wildcard?: string | null },
    free?: (hostname: string) => Promise<boolean>
): Promise<AutoDomainPlan | null> {
    // An app on a remote server gets a subdomain that embeds THAT server's IP and
    // is served by its own edge, so it never inherits the Polaris host's IP or
    // network mode: a public IP earns a real Let's Encrypt name, a private one a
    // LAN-only internal name. The wildcard/mode logic below is for the local host.
    if (override) {
        // A wildcard pointed at that server is a real domain its own edge serves, so
        // it beats the IP-derived name - and it is the only option when the server is
        // reached by hostname, where there is no address to encode.
        const wildcard = override.wildcard?.trim();
        if (wildcard)
            return { hostname: await wildcardName(name, wildcard, free), cert: "le", kind: "auto" };
        const ip = override.ip.trim();
        // The subdomain encodes the address in a DNS label, so a host reached by
        // name or over IPv6 has no auto domain to offer - the caller falls back.
        if (!isIpv4(ip)) return null;
        const publicIp = !isPrivateIp(ip);
        return {
            hostname: magicDomain(name, ip, DEFAULT_SUBDOMAIN_BASE),
            cert: publicIp ? "le" : "internal",
            kind: publicIp ? "auto" : "lan"
        };
    }

    const status = await getNetworkStatus();

    if (status.effectiveMode === "wildcard" && status.wildcardDomain) {
        return {
            hostname: await wildcardName(name, status.wildcardDomain, free),
            cert: "le",
            kind: "auto"
        };
    }
    if (status.effectiveMode === "public" && status.subdomainIp) {
        return {
            hostname: magicDomain(name, status.subdomainIp, DEFAULT_SUBDOMAIN_BASE),
            cert: "le",
            kind: "auto"
        };
    }
    if (status.subdomainIp) {
        // LAN-only but universally resolvable: a sslip.io name that public DNS maps to
        // the private IP, so it works on any LAN device with no mDNS or per-name setup
        // (unlike a *.plr.local name). Served by the internal CA and labeled. A NATed
        // box's public reachability is handled separately (an auto Cloudflare quick tunnel).
        return {
            hostname: magicDomain(name, status.subdomainIp, DEFAULT_SUBDOMAIN_BASE),
            cert: "internal",
            kind: "lan"
        };
    }
    return null;
}
