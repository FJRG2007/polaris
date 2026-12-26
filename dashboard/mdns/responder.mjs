/**
 * mDNS responder for Polaris. Like Home Assistant advertising homeassistant.local,
 * this makes the dashboard reachable at polaris.local from any device on the LAN
 * that speaks multicast DNS (Bonjour on Apple, Avahi on Linux, and Windows 10+).
 *
 * It probes for <name>.local first and takes <name>-2.local when another box holds
 * it (`naming.mjs`), then answers A queries for it with the host's LAN IPv4 and advertises
 * an _http._tcp service so Polaris shows up in network service discovery. It must
 * run on the host network (multicast does not cross a bridged docker network),
 * which is why the compose service uses network_mode: host.
 */

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { rename, writeFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import makeMdns from "multicast-dns";
import { createSocket } from "node:dgram";
import {
    addressFacing,
    defaultGateway,
    globalIpv6,
    lanAddresses,
    lanNetworks,
    NAT_PMP_REQUEST,
    natPmpExternal
} from "./address.mjs";
import {
    claimAt,
    losesTiebreak,
    nextIndex,
    packetConflicts,
    storedIndex,
    storedText
} from "./naming.mjs";

const NAME = (process.env.POLARIS_MDNS_HOSTNAME || "polaris").toLowerCase();
const PORT = Number(process.env.POLARIS_MDNS_PORT || 80);
const SERVICE_TYPE = "_http._tcp.local";
const TTL = 120;

/**
 * The host's LAN IPv4s, the one to advertise first (`address.mjs` decides).
 *
 * Read again on every call rather than once at start: a server that moves to a
 * new network keeps this container running, and an address captured at start
 * would go on advertising one the box no longer has - polaris.local resolving to
 * nothing until somebody restarted it.
 *
 * POLARIS_MDNS_IP still overrides everything, for a host whose interfaces this
 * cannot reason about.
 */
function hostIpv4s() {
    if (process.env.POLARIS_MDNS_IP) return [process.env.POLARIS_MDNS_IP];
    let routes = "";
    try {
        routes = readFileSync("/proc/net/route", "utf8");
    } catch {
        // Not Linux, or no procfs: the interface order alone decides.
    }
    const found = lanAddresses(networkInterfaces(), routes);
    return found.length > 0 ? found : ["127.0.0.1"];
}

/**
 * The host's stable global IPv6, or null (`address.mjs` decides which). Like the
 * IPv4s, only this process can see it: the web container sits on a bridge.
 */
function hostIpv6() {
    try {
        return globalIpv6(
            readFileSync("/proc/net/if_inet6", "utf8"),
            readFileSync("/proc/net/ipv6_route", "utf8")
        );
    } catch {
        // No IPv6 in this kernel, or no procfs.
        return null;
    }
}

/** What the last pass found, so a query is answered without reading the host's
 *  tables again; refreshed by every announcement. */
let current = hostIpv4s();

/**
 * Publish the LAN address on the shared volume for the rest of the stack.
 *
 * This process runs on the host network, which makes it the only part of Polaris
 * that can see that address at all - every other container sees its own bridge IP.
 * The dashboard needs it to tell an operator which address to forward ports to, so
 * it is written here rather than guessed there.
 *
 * Written through a temporary file and renamed into place, because the reader is a
 * dashboard request rather than a process that can be told to wait: a plain write
 * truncates first, and a read landing in that window would find the file empty and
 * report that Polaris does not know its own address.
 *
 * Only a write that succeeded counts as published. Memoising the attempt instead
 * would make the first failure permanent - the guard would skip every later one,
 * and the address would never appear for the life of the container.
 */
const IP_FILE = process.env.POLARIS_HOST_IP_FILE || "/run/polaris-host/host-ip";
/** Every LAN address, one per line, the advertised one first: a machine on cable
 *  and WiFi answers on both, and the certificate and "is this us" need both. */
const IPS_FILE = `${IP_FILE}s`;
/** The global IPv6, or an empty file when there is none - so a reader can tell
 *  "this host has no IPv6" from "the responder never wrote one". */
const IPV6_FILE = `${IP_FILE}v6`;
/** The name this box claimed (`naming.mjs`), kept on the same volume so a reboot
 *  probes for the name it had rather than the one another box took meanwhile, and
 *  read by the dashboard to show and route the real local name. */
const NAME_FILE = join(dirname(IP_FILE), "mdns-name");

function readStoredIndex() {
    try {
        return storedIndex(readFileSync(NAME_FILE, "utf8"), NAME);
    } catch {
        return 1;
    }
}

/** The name being probed for or held. The A record, the service and the app
 *  wildcard all follow it: any `<app>.<appDomain>` resolves to this host. */
let claim = claimAt(NAME, readStoredIndex());
/** "probing" until the name is ours (nothing is answered meanwhile), then "claimed". */
let state = "probing";
let publishedIps = null;
let publishedIpv6 = null;
let publishFailure = null;

async function writeAtomic(path, text) {
    const temp = `${path}.tmp`;
    await writeFile(temp, text);
    await rename(temp, path);
}

async function publishIps(ips) {
    const text = ips.join("\n");
    if (text === publishedIps) return;
    try {
        await writeAtomic(IPS_FILE, `${text}\n`);
        await writeAtomic(IP_FILE, `${ips[0]}\n`);
        if (publishedIps !== null) {
            process.stdout.write(
                `polaris-mdns: address changed, advertising ${claim.fqdn} -> ${ips[0]}\n`
            );
            // Join the multicast group on the interface that just appeared; the
            // socket only joined the ones that existed when it opened.
            mdns.update?.();
        }
        publishedIps = text;
        publishFailure = null;
    } catch (error) {
        // Said once per distinct cause: this runs on every announcement, and a
        // volume that is never writable would otherwise print the same line for
        // the life of the container. Silence was the old behaviour, and it left
        // the dashboard saying it could not see the address with nothing to
        // explain why - the likeliest cause being a root-owned mountpoint.
        if (error.code !== publishFailure) {
            publishFailure = error.code;
            console.error(
                `mdns: could not publish the host address to ${IP_FILE}: ${error.message}`
            );
        }
    }
}

/** The LAN networks (`lanNetworks`) and the default gateway, for the firewall: a
 *  detector must never ban this box's own network or the router a hairpin-NATed LAN
 *  client arrives as. Rewritten only when they change. */
const NETS_FILE = `${IP_FILE}nets`;
let publishedNets = null;

async function publishNetworks() {
    let routes = "";
    try {
        routes = readFileSync("/proc/net/route", "utf8");
    } catch {
        // No procfs: networks only, no gateway.
    }
    const gateway = defaultGateway(routes);
    const lines = [...lanNetworks(networkInterfaces()), ...(gateway ? [`gateway ${gateway}`] : [])];
    const text = lines.join("\n");
    if (text === publishedNets) return;
    try {
        await writeAtomic(NETS_FILE, text ? `${text}\n` : "");
        publishedNets = text;
    } catch {
        // Said by publishIps for the same volume; tried again next announcement.
    }
}

async function publishIpv6(address) {
    const text = address ?? "";
    if (text === publishedIpv6) return;
    try {
        await writeAtomic(
            IPV6_FILE,
            text
                ? `${text}
`
                : ""
        );
        publishedIpv6 = text;
    } catch {
        // Said by publishIps for the same volume; tried again next announcement.
    }
}

/**
 * The router's own WAN address, asked of the gateway over NAT-PMP (RFC 6886) -
 * one two-byte UDP packet to port 5351. Only this process can ask: the gateway
 * of every other container is a Docker bridge. A WAN address in the carrier
 * range, or one that differs from what the internet sees, is a carrier NAT for
 * certain. Routers without NAT-PMP stay silent, and the file is left empty.
 */
const WAN_FILE = `${IP_FILE}wan`;
let publishedWan = null;

function askRouterWan() {
    let routes = "";
    try {
        routes = readFileSync("/proc/net/route", "utf8");
    } catch {
        return Promise.resolve(null);
    }
    const gateway = defaultGateway(routes);
    if (!gateway) return Promise.resolve(null);
    return new Promise((resolve) => {
        const socket = createSocket("udp4");
        let settled = false;
        const finish = (value) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            socket.close();
            resolve(value);
        };
        const timer = setTimeout(() => finish(null), 1_000);
        socket.on("error", () => finish(null));
        socket.on("message", (message, from) => {
            if (from.address === gateway) finish(natPmpExternal(message));
        });
        socket.send(NAT_PMP_REQUEST, 5351, gateway, (error) => {
            if (error) finish(null);
        });
    });
}

async function publishRouterWan() {
    const text = (await askRouterWan().catch(() => null)) ?? "";
    if (text === publishedWan) return;
    try {
        await writeAtomic(WAN_FILE, text ? `${text}\n` : "");
        publishedWan = text;
    } catch {
        // Said by publishIps for the same volume; tried again next time.
    }
}

const mdns = makeMdns();

/** The records that answer "where is <name>.local" and describe the service. The
 *  unique ones carry the cache-flush bit (RFC 6762 section 10.2); the PTR is shared. */
function records() {
    const ip = current[0];
    return {
        a: { name: claim.fqdn, type: "A", ttl: TTL, flush: true, data: ip },
        ptr: { name: SERVICE_TYPE, type: "PTR", ttl: TTL, data: claim.service },
        srv: {
            name: claim.service,
            type: "SRV",
            ttl: TTL,
            flush: true,
            data: { port: PORT, weight: 0, priority: 0, target: claim.fqdn }
        },
        txt: { name: claim.service, type: "TXT", ttl: TTL, flush: true, data: ["path=/"] }
    };
}

/** Push an unsolicited announcement so caches learn the name promptly. The
 *  addresses are published either way; the name only once it is ours. */
function announce() {
    current = hostIpv4s();
    void publishIps(current);
    void publishIpv6(hostIpv6());
    void publishNetworks();
    if (state !== "claimed") return;
    const r = records();
    mdns.respond({ answers: [r.a, r.ptr, r.srv, r.txt] });
}

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Probe for the name, then claim it (RFC 6762 section 8.1): after a random 0-250 ms
 * delay, three ANY queries for the name 250 ms apart, the proposed record in the
 * authority section; an answer in that window naming another address means the name
 * is taken and the next one is tried. A simultaneous probe that wins the section 8.2
 * tiebreak defers this box one second. After fifteen conflicts each retry waits five
 * seconds, as the RFC asks. Once won, the name is persisted and announced twice, one
 * second apart (section 8.3).
 */
let probeRun = 0;
async function probe() {
    const run = ++probeRun;
    state = "probing";
    let conflicts = 0;
    await wait(Math.floor(Math.random() * 250));
    for (;;) {
        if (run !== probeRun) return;
        current = hostIpv4s();
        const attempt = claim;
        let taken = false;
        let deferred = false;
        const onResponse = (packet) => {
            if (packetConflicts(packet, attempt, current)) taken = true;
        };
        const onQuery = (packet) => {
            if (losesTiebreak(packet, attempt, current[0])) deferred = true;
        };
        mdns.on("response", onResponse);
        mdns.on("query", onQuery);
        const proposed = records();
        for (let i = 0; i < 3 && !taken && !deferred; i++) {
            mdns.query({
                questions: [{ name: attempt.fqdn, type: "ANY" }],
                authorities: [proposed.a]
            });
            await wait(250);
        }
        mdns.removeListener("response", onResponse);
        mdns.removeListener("query", onQuery);
        if (run !== probeRun) return;
        if (taken) {
            conflicts += 1;
            claim = claimAt(NAME, nextIndex(attempt.index));
            process.stdout.write(
                `polaris-mdns: ${attempt.fqdn} is in use by another host, trying ${claim.fqdn}\n`
            );
            if (conflicts >= 15) await wait(5_000);
            continue;
        }
        if (deferred) {
            await wait(1_000);
            continue;
        }
        state = "claimed";
        try {
            await writeAtomic(NAME_FILE, storedText(claim));
        } catch (error) {
            console.error(`mdns: could not persist the claimed name: ${error.message}`);
        }
        process.stdout.write(
            `polaris-mdns: advertising ${claim.fqdn} -> ${current[0]}:${PORT}\n`
        );
        announce();
        await wait(1_000);
        if (run === probeRun) announce();
        return;
    }
}

/**
 * Conflict after claiming (RFC 6762 section 9): a response giving our name another
 * host's address sends the name back to probing. A box that holds it answers that
 * probe and this one moves on; this box answers nothing while probing, so it never
 * takes a name back from whoever had it first.
 */
mdns.on("response", (packet) => {
    if (state !== "claimed" || !packetConflicts(packet, claim, current)) return;
    process.stdout.write(`polaris-mdns: another host answered for ${claim.fqdn}, probing again\n`);
    void probe();
});

mdns.on("query", (query, rinfo) => {
    if (state !== "claimed") return;
    const r = records();
    // A querier on a network this box holds another address on (a leg) is told
    // that one, directly: the house's address is not reachable from there.
    const facing = rinfo ? addressFacing(networkInterfaces(), rinfo.address) : null;
    const other = facing && facing !== r.a.data ? facing : null;
    const answers = [];
    const appSuffix = `.${claim.appDomain}`;
    for (const question of query.questions) {
        const name = question.name.toLowerCase();
        if ((question.type === "A" || question.type === "ANY") && name === claim.fqdn) {
            answers.push(r.a);
        }
        // Any <app>.<appDomain> resolves to this host, so deployed apps get a clean LAN
        // hostname (Traefik then routes each name to its app).
        if ((question.type === "A" || question.type === "ANY") && name.endsWith(appSuffix)) {
            answers.push({ name: question.name, type: "A", ttl: TTL, data: r.a.data });
        }
        if (
            question.type === "PTR" &&
            (name === SERVICE_TYPE || name === "_services._dns-sd._udp.local")
        ) {
            answers.push(r.ptr, r.srv, r.txt, r.a);
        }
        if (
            (question.type === "SRV" || question.type === "ANY") &&
            name === claim.service.toLowerCase()
        ) {
            answers.push(r.srv, r.a);
        }
    }
    if (answers.length === 0) return;
    if (!other) {
        mdns.respond({ answers });
        return;
    }
    const local = answers.map((answer) => (answer.type === "A" ? { ...answer, data: other } : answer));
    mdns.respond({ answers: local }, { port: rinfo.port, address: rinfo.address });
});

mdns.on("ready", () => {
    announce();
    void probe();
});

/** Announce early only when the addresses changed, so a moved server is
 *  advertised at its new address within seconds. */
function check() {
    if (hostIpv4s().join("\n") !== current.join("\n")) announce();
}

// Checked every 15 s - one interface list and one read of the routing table -
// and announced every 60 s regardless, keeping caches of the 120 s records warm.
// The router is asked every five minutes: its WAN address changes with the line.
void publishRouterWan();
const timers = [
    setInterval(check, 15_000),
    setInterval(announce, 60_000),
    setInterval(() => void publishRouterWan(), 300_000)
];
for (const timer of timers) timer.unref?.();

for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
        for (const timer of timers) clearInterval(timer);
        mdns.destroy(() => process.exit(0));
    });
}
