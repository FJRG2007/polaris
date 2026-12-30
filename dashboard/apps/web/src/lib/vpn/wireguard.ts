/**
 * The VPN people use: plain WireGuard on machines an administrator connects, reached
 * from the Polaris app and extension. Pure, so everything sent to a
 * node and every limit is asserted in tests.
 *
 * Each node gives its devices a /20 of 10.128.0.0/9. A device's private key is made
 * once, handed over once and never kept; the node only ever learns its public key.
 */

import { z } from "zod";
import { evaluateStatements, type AuthzDecision, type PolicyStatement } from "@polaris/core";
import {
    PROXY_KEY,
    PROXY_PORT,
    PROXY_SCRIPT,
    PROXY_USER,
    PROXY_UNIT,
    TOR_SOCKS_PORT,
    renderProxyScript
} from "@/lib/vpn/browser-proxy";

export const VPN_DIR = "/etc/polaris-vpn";
/** Ubuntu confines `wg` so it can only read inside this folder, whoever runs it. */
const WG_CONFIG = "/etc/wireguard/polaris-vpn.conf";
/** Linux's 15 characters at most. */
const DEVICE = "polaris-vpn";
const TOR_TRANS_PORT = 9040;
const TOR_DNS_PORT = 5353;
const DOCKER_CHAIN = "POLARIS-VPN";
/** Docker's bridges, the only way into the browser proxy: its edge comes from there. */
const EDGE_TO_PROXY = `from 172.16.0.0/12 to any port ${PROXY_PORT} proto tcp`;
export const DEFAULT_PORT = 51820;
export const MAX_NODES = 64;
/** How many devices one node can address: a /20 less its network, gateway and broadcast. */
export const MAX_DEVICES_ON_NODE = 4093;
/** Devices a person may add unless their access says otherwise. */
export const DEFAULT_DEVICE_LIMIT = 5;
export const PUBLIC_DNS = ["1.1.1.1", "9.9.9.9"] as const;
const GIB = 1024 ** 3;

/** A WireGuard key: 32 bytes of base64. */
const KEY = /^[A-Za-z0-9+/]{42}[AEIMQUYcgkosw048]=$/;
const HOST_NAME = /^[a-zA-Z0-9]([a-zA-Z0-9.-]{0,251}[a-zA-Z0-9])?$/;
const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

/** How a node sends traffic out: its own connection, or through Tor. */
export const NODE_EXITS = ["direct", "tor"] as const;
export type NodeExit = (typeof NODE_EXITS)[number];

export const nodeInputSchema = z.object({
    hostId: z.string().uuid(),
    name: z.string().trim().min(1).max(40),
    /** Where devices reach it: a public address or name. */
    endpoint: z.string().trim().regex(HOST_NAME),
    port: z.number().int().min(1).max(65535),
    exit: z.enum(NODE_EXITS)
});
export type NodeInput = z.infer<typeof nodeInputSchema>;

/** A place set by hand. The spot is optional: picking a country on the map says none. */
export const nodePlaceSchema = z
    .object({
        country: z
            .string()
            .trim()
            .toUpperCase()
            .regex(/^[A-Z]{2}$/),
        city: z
            .string()
            .trim()
            .max(80)
            .transform((value) => value || null)
            .nullable(),
        latitude: z.number().finite().min(-90).max(90).nullable(),
        longitude: z.number().finite().min(-180).max(180).nullable()
    })
    .refine((place) => (place.latitude === null) === (place.longitude === null), {
        path: ["longitude"]
    });
export type NodePlace = z.infer<typeof nodePlaceSchema>;

/** "41.38, 2.17" or "41.38 2.17", as typed or pasted. Pure; exported for tests. */
export function parseCoordinates(text: string): { latitude: number; longitude: number } | null {
    const parts = text.trim().split(/[\s,;]+/);
    if (parts.length !== 2) return null;
    const [latitude, longitude] = parts.map(Number);
    if (latitude === undefined || longitude === undefined) return null;
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
    if (Math.abs(latitude) > 90 || Math.abs(longitude) > 180) return null;
    return { latitude, longitude };
}

export const accessInputSchema = z.object({
    userId: z.string().uuid(),
    /** Node ids; empty means every node. */
    nodes: z.array(z.string().uuid()).max(MAX_NODES),
    deviceLimit: z.number().int().min(0).max(1000),
    /** A month's traffic in GiB; null means no limit. */
    dataLimitGb: z.number().int().min(1).max(1_000_000).nullable(),
    expiresAt: z.coerce.date().nullable(),
    suspended: z.boolean()
});
export type AccessInput = z.infer<typeof accessInputSchema>;

export const deviceNameSchema = z.string().trim().min(1).max(40);

export function isWireGuardKey(key: string): boolean {
    return KEY.test(key);
}

/** What an app sends to connect a device: only the public half of its key. */
export const clientConnectSchema = z.object({
    nodeId: z.string().uuid(),
    name: deviceNameSchema,
    publicKey: z.string().refine(isWireGuardKey)
});

/** The block of one node, from a number no two nodes share. */
export function nodeSubnet(index: number): {
    base: [number, number];
    cidr: string;
    gateway: string;
} {
    const second = 128 + Math.floor(index / 16);
    const third = (index % 16) * 16;
    if (second > 255) throw new Error("No node block left");
    return {
        base: [second, third],
        cidr: `10.${second}.${third}.0/20`,
        gateway: `10.${second}.${third}.1`
    };
}

/** A device's address on a node. Host 1 is the node, so devices start at 2. */
export function deviceAddress(index: number, host: number): string {
    if (host < 2 || host > MAX_DEVICES_ON_NODE + 1) throw new Error("No device address left");
    const { base } = nodeSubnet(index);
    return `10.${base[0]}.${base[1] + Math.floor(host / 256)}.${host % 256}`;
}

/** The lowest device number free on a node, or null when it is full. */
export function freeHost(taken: readonly number[]): number | null {
    const used = new Set(taken);
    for (let host = 2; host <= MAX_DEVICES_ON_NODE + 1; host += 1) {
        if (!used.has(host)) return host;
    }
    return null;
}

/** What a person's access says, whichever way it was granted. */
export interface VpnAccess {
    readonly nodes: readonly string[];
    readonly deviceLimit: number;
    readonly dataLimitGb: number | null;
    readonly expiresAt: Date | null;
    readonly suspended: boolean;
    readonly usedBytes: bigint;
}

/**
 * Where somebody's VPN comes from. Whether they have it at all is the `vpn.use`
 * permission, decided like every other app's: roles, group policies and the
 * account's own override under Management > Users, a deny over an allow, and an
 * administrator always. Nothing of the VPN's own decides it - the open switch
 * and the per-person list an earlier release kept were carried into roles and
 * overrides once (`access-carry.ts`).
 *
 * What they may do with it is the VPN's: `row` is the limits an administrator
 * set for them on the VPN's screen, `defaults` the limits everybody else gets,
 * `none` no VPN. A limits row grants nothing by itself.
 */
export type VpnStanding = "row" | "defaults" | "none";

export function vpnStanding(input: {
    readonly isAdmin: boolean;
    readonly hasRow: boolean;
    /** `vpn.use` across roles, group policies and the account's own override,
     *  read with `vpnGrantOf`. */
    readonly permission: AuthzDecision;
}): VpnStanding {
    if (!input.isAdmin && input.permission !== "allow") return "none";
    return input.hasRow ? "row" : "defaults";
}

/**
 * The permission system's word on `vpn.use`, out of one account's statements.
 * Pure. Any matching deny counts, `*` included; an allow counts only from a
 * statement that names the VPN (`vpn.use`, `vpn.*`), so a role or policy that
 * allows `*` - which never meant the VPN - does not open it. The built-in roles
 * hold `vpn.use` by name, and administrators are allowed regardless.
 */
export function vpnGrantOf(statements: readonly PolicyStatement[]): AuthzDecision {
    const decision = evaluateStatements(statements, "vpn.use", "*");
    if (decision !== "allow") return decision;
    const naming = statements
        .filter((statement) => statement.effect === "allow")
        .map((statement) => ({
            ...statement,
            actions: statement.actions.filter((pattern) => pattern.startsWith("vpn."))
        }));
    return evaluateStatements(naming, "vpn.use", "*");
}

export type AccessStanding = "active" | "suspended" | "expired" | "overLimit";

/** Whether somebody's devices may pass traffic right now. */
export function accessStanding(access: VpnAccess, now: Date): AccessStanding {
    if (access.suspended) return "suspended";
    if (access.expiresAt && access.expiresAt <= now) return "expired";
    const cap = access.dataLimitGb === null ? null : BigInt(access.dataLimitGb) * BigInt(GIB);
    return cap !== null && access.usedBytes >= cap ? "overLimit" : "active";
}

export function mayUseNode(access: VpnAccess, nodeId: string): boolean {
    return access.nodes.length === 0 || access.nodes.includes(nodeId);
}

/** Where this Polaris is reached: its public hostnames and their IPv4 addresses. */
export interface PolarisReach {
    readonly hosts: readonly string[];
    readonly addresses: readonly string[];
}

export interface NodePlan {
    readonly index: number;
    readonly port: number;
    readonly exit: NodeExit;
    /** On a Tor node, this Polaris: web traffic to it leaves the node directly. */
    readonly polaris?: PolarisReach;
}

/** The ports this Polaris answers people on. */
export const POLARIS_WEB_PORTS = [80, 443] as const;

/**
 * What a Tor node lets go around Tor: this Polaris's own public IPv4 addresses on
 * its web ports, nothing else. Everything here ends up in a script run as root, so
 * only well-formed names and public unicast addresses pass; a private address
 * would open the node's own network to its devices. None on a direct node, which
 * has no Tor to go around. Pure; exported for tests.
 */
export function polarisBypass(node: NodePlan): PolarisReach {
    if (node.exit !== "tor" || !node.polaris) return { hosts: [], addresses: [] };
    const addresses = node.polaris.addresses.filter(
        (address) => IPV4.test(address) && isPublicEndpoint(address) && unicast(address)
    );
    const hosts = node.polaris.hosts
        .map((host) => host.toLowerCase())
        .filter((host) => HOST_NAME.test(host) && host.includes(".") && !IPV4.test(host));
    return { hosts: [...new Set(hosts)].sort(), addresses: [...new Set(addresses)].sort() };
}

/** Not 0.0.0.0/8 nor multicast and above. */
function unicast(address: string): boolean {
    const first = Number(address.split(".")[0]);
    return first > 0 && first < 224;
}

/** The node's firewall. Devices reach the internet and nothing else on the machine or
 *  each other. A Tor node leaves no other way out, so nothing goes around Tor but web
 *  traffic to this Polaris itself (`polarisBypass`), which leaves from the node's own
 *  address; DNS still goes to Tor whatever it asks for. */
export function renderNodeRules(node: NodePlan): string {
    const { cidr } = nodeSubnet(node.index);
    const tor = node.exit === "tor";
    const bypass = polarisBypass(node).addresses;
    const own = bypass.length > 0 ? `{ ${bypass.join(", ")} }` : null;
    const ports = `{ ${POLARIS_WEB_PORTS.join(", ")} }`;
    return [
        "table inet polaris_vpn {}",
        "delete table inet polaris_vpn",
        "table inet polaris_vpn {",
        "    chain input {",
        "        type filter hook input priority filter - 1; policy accept;",
        `        iifname "${DEVICE}" ct state established,related accept`,
        ...(tor
            ? [
                  `        iifname "${DEVICE}" tcp dport ${TOR_TRANS_PORT} accept`,
                  `        iifname "${DEVICE}" udp dport ${TOR_DNS_PORT} accept`,
                  // This Polaris on the node's own machine, at an address it holds.
                  ...(own
                      ? [`        iifname "${DEVICE}" ip daddr ${own} tcp dport ${ports} accept`]
                      : [])
              ]
            : []),
        `        iifname "${DEVICE}" drop`,
        `        tcp dport ${PROXY_PORT} ip saddr != { 127.0.0.0/8, 172.16.0.0/12 } drop`,
        "    }",
        "    chain forward {",
        "        type filter hook forward priority filter - 1; policy accept;",
        `        iifname "${DEVICE}" oifname "${DEVICE}" drop`,
        // The tunnel carries less per packet than the network behind it. Without this a
        // site whose path drops the "too big" answer opens and then never loads.
        ...["iifname", "oifname"].map(
            (side) =>
                `        ${side} "${DEVICE}" tcp flags syn tcp option maxseg size set rt mtu`
        ),
        ...(tor
            ? [
                  ...(own
                      ? [
                            // As first addressed, so a port the machine forwards to a
                            // container (this Polaris's edge on the node itself) counts.
                            `        iifname "${DEVICE}" tcp dport ${ports} ct original ip daddr ${own} accept`,
                            `        oifname "${DEVICE}" ct state established,related ct original ip daddr ${own} accept`
                        ]
                      : []),
                  `        iifname "${DEVICE}" drop`,
                  `        oifname "${DEVICE}" drop`
              ]
            : [
                  `        iifname "${DEVICE}" ip daddr { 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 169.254.0.0/16 } drop`
              ]),
        "    }",
        "    chain incoming {",
        "        type nat hook prerouting priority dstnat; policy accept;",
        ...(tor
            ? [
                  ...(own
                      ? [`        iifname "${DEVICE}" ip daddr ${own} tcp dport ${ports} accept`]
                      : []),
                  `        iifname "${DEVICE}" udp dport 53 redirect to :${TOR_DNS_PORT}`,
                  `        iifname "${DEVICE}" tcp flags syn redirect to :${TOR_TRANS_PORT}`
              ]
            : []),
        "    }",
        "    chain outgoing {",
        "        type nat hook postrouting priority srcnat; policy accept;",
        ...(tor
            ? own
                ? [`        ip saddr ${cidr} ip daddr ${own} oifname != "${DEVICE}" masquerade`]
                : []
            : [`        ip saddr ${cidr} oifname != "${DEVICE}" masquerade`]),
        "    }",
        "}",
        ""
    ].join("\n");
}

/** Tor as a service of its own, leaving any Tor the machine already runs alone. */
export function renderTorConfig(node: NodePlan): string {
    const { gateway } = nodeSubnet(node.index);
    return [
        `SocksPort 127.0.0.1:${TOR_SOCKS_PORT}`,
        `TransPort ${gateway}:${TOR_TRANS_PORT} IsolateClientAddr`,
        `DNSPort ${gateway}:${TOR_DNS_PORT}`,
        "VirtualAddrNetworkIPv4 10.64.0.0/10",
        "AutomapHostsOnResolve 1",
        "DataDirectory /var/lib/polaris-vpn-tor",
        "User debian-tor",
        ""
    ].join("\n");
}

function renderUp(node: NodePlan): string {
    const { gateway } = nodeSubnet(node.index);
    const prefix = 20;
    return `#!/bin/sh
set -eu
ip link show ${DEVICE} >/dev/null 2>&1 || ip link add ${DEVICE} type wireguard
sh ${VPN_DIR}/peers.sh
if ! ip -4 -o addr show dev ${DEVICE} | grep -qF ' ${gateway}/${prefix} '; then
    ip -4 addr flush dev ${DEVICE}
    ip addr add ${gateway}/${prefix} dev ${DEVICE}
fi
ip link set ${DEVICE} up
nft -f ${VPN_DIR}/rules.nft
if iptables -w -n -L DOCKER-USER >/dev/null 2>&1; then
    iptables -w -N ${DOCKER_CHAIN} 2>/dev/null || iptables -w -F ${DOCKER_CHAIN}
    iptables -w -C DOCKER-USER -j ${DOCKER_CHAIN} 2>/dev/null || iptables -w -I DOCKER-USER -j ${DOCKER_CHAIN}
    iptables -w -A ${DOCKER_CHAIN} -i ${DEVICE} -j ACCEPT
    iptables -w -A ${DOCKER_CHAIN} -o ${DEVICE} -j ACCEPT
fi
if command -v ufw >/dev/null 2>&1 && ufw status 2>/dev/null | grep -q 'Status: active'; then
    ufw allow ${node.port}/udp >/dev/null
    ufw allow ${EDGE_TO_PROXY} >/dev/null
fi
sysctl -q -w net.ipv4.ip_forward=1
`;
}

const DOWN = `#!/bin/sh
nft delete table inet polaris_vpn 2>/dev/null
iptables -w -D DOCKER-USER -j ${DOCKER_CHAIN} 2>/dev/null
iptables -w -F ${DOCKER_CHAIN} 2>/dev/null
iptables -w -X ${DOCKER_CHAIN} 2>/dev/null
ip link del ${DEVICE} 2>/dev/null
exit 0
`;

const UNIT = `[Unit]
Description=Polaris VPN node
Wants=network-online.target
After=network-online.target docker.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/bin/sh ${VPN_DIR}/up.sh
ExecStop=/bin/sh ${VPN_DIR}/down.sh

[Install]
WantedBy=multi-user.target
`;

const TOR_UNIT = `[Unit]
Description=Polaris VPN Tor exit
Requires=polaris-vpn.service
After=polaris-vpn.service

[Service]
ExecStartPre=/usr/bin/install -d -o debian-tor -g debian-tor -m 700 /var/lib/polaris-vpn-tor
ExecStart=/usr/bin/tor -f ${VPN_DIR}/torrc --defaults-torrc /dev/null
Restart=always
RestartSec=5

[Install]
WantedBy=multi-user.target
`;

function file(path: string, content: string): string {
    return `cat > '${path}' <<'POLARIS_VPN_EOF'\n${content}POLARIS_VPN_EOF`;
}

/** The peers the node lets in. Keys are checked here as well as where they are made,
 *  since this text ends up in a script run as root. */
export function renderPeers(
    node: NodePlan,
    peers: readonly { publicKey: string; host: number }[]
): string {
    const blocks = peers.map(({ publicKey, host }) => {
        if (!isWireGuardKey(publicKey)) throw new Error("Not a WireGuard key");
        return `[Peer]\nPublicKey = ${publicKey}\nAllowedIPs = ${deviceAddress(node.index, host)}/32\n`;
    });
    return `#!/bin/sh
set -eu
{
    printf '[Interface]\\nPrivateKey = %s\\nListenPort = ${node.port}\\n' "$(cat ${VPN_DIR}/private.key)"
    cat <<'POLARIS_VPN_PEERS'
${blocks.join("")}POLARIS_VPN_PEERS
} > ${WG_CONFIG}
wg syncconf ${DEVICE} ${WG_CONFIG}
`;
}

/** Everything a node needs, sent as a script and run as root. Run again it changes only
 *  what differs, and the node's key stays, so devices keep working. Answers with the
 *  node's public key. */
export function renderNodeApply(
    node: NodePlan,
    peers: readonly { publicKey: string; host: number }[]
): string {
    const tor = node.exit === "tor";
    return [
        "#!/bin/sh",
        "set -eu",
        "umask 077",
        'need=""',
        'command -v wg >/dev/null 2>&1 || need="$need wireguard-tools"',
        'command -v python3 >/dev/null 2>&1 || need="$need python3"',
        'command -v nft >/dev/null 2>&1 || need="$need nftables"',
        ...(tor ? ['command -v tor >/dev/null 2>&1 || need="$need tor"'] : []),
        'if [ -n "$need" ]; then',
        "    command -v apt-get >/dev/null 2>&1 || { echo unsupported-system; exit 3; }",
        "    DEBIAN_FRONTEND=noninteractive apt-get update -qq >/dev/null",
        "    DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends $need >/dev/null",
        "fi",
        `mkdir -p ${VPN_DIR} /etc/wireguard`,
        `id -u ${PROXY_USER} >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin ${PROXY_USER}`,
        `[ -s ${PROXY_KEY} ] || head -c 32 /dev/urandom | base64 > ${PROXY_KEY}`,
        `chown root:${PROXY_USER} ${PROXY_KEY}`,
        `chmod 640 ${PROXY_KEY}`,
        `[ -s ${VPN_DIR}/private.key ] || wg genkey > ${VPN_DIR}/private.key`,
        file(`${VPN_DIR}/rules.nft`, renderNodeRules(node)),
        file(`${VPN_DIR}/up.sh`, renderUp(node)),
        file(`${VPN_DIR}/down.sh`, DOWN),
        file(`${VPN_DIR}/peers.sh`, renderPeers(node, peers)),
        ...(tor ? [file(`${VPN_DIR}/torrc`, renderTorConfig(node))] : []),
        `nft -c -f ${VPN_DIR}/rules.nft`,
        "umask 022",
        file(PROXY_SCRIPT, renderProxyScript({ tor, polaris: polarisBypass(node) })),
        file("/etc/systemd/system/polaris-vpn-proxy.service", PROXY_UNIT),
        file("/etc/systemd/system/polaris-vpn.service", UNIT),
        ...(tor ? [file("/etc/systemd/system/polaris-vpn-tor.service", TOR_UNIT)] : []),
        "systemctl daemon-reload",
        "systemctl enable polaris-vpn.service >/dev/null 2>&1",
        // Already up: brought to the new settings where it stands. A restart takes the
        // interface down, and with it every device until it connects again.
        `if systemctl is-active --quiet polaris-vpn.service && ip link show ${DEVICE} >/dev/null 2>&1; then`,
        `    sh ${VPN_DIR}/up.sh`,
        "else",
        "    systemctl restart polaris-vpn.service",
        "fi",
        "systemctl enable polaris-vpn-proxy.service >/dev/null 2>&1",
        "systemctl restart polaris-vpn-proxy.service",
        ...(tor
            ? [
                  "systemctl enable polaris-vpn-tor.service >/dev/null 2>&1",
                  "systemctl restart polaris-vpn-tor.service"
              ]
            : [
                  "systemctl disable --now polaris-vpn-tor.service >/dev/null 2>&1 || true",
                  "rm -f /etc/systemd/system/polaris-vpn-tor.service"
              ]),
        `echo "proxy-key=$(cat ${PROXY_KEY})"`,
        `echo "public-key=$(wg pubkey < ${VPN_DIR}/private.key)"`,
        ""
    ].join("\n");
}

/** Change who is let in, leaving every connection that stays as it is. */
export function renderPeerSync(
    node: NodePlan,
    peers: readonly { publicKey: string; host: number }[]
): string {
    return [
        "#!/bin/sh",
        "set -eu",
        "umask 077",
        "mkdir -p /etc/wireguard",
        file(`${VPN_DIR}/peers.sh`, renderPeers(node, peers)),
        `sh ${VPN_DIR}/peers.sh`,
        ""
    ].join("\n");
}

/**
 * Bring a node's firewall and browser proxy up to what this version renders, and
 * touch nothing when they already are. Sent on every peer sync, so a node set up by
 * an older Polaris, or one whose Polaris addresses moved, catches up within one pass
 * with nobody asking. The rules are checked before they replace the old ones, and
 * loaded in one transaction, so connections that stay allowed are not cut. A node
 * never fully set up is left alone: its set-up writes both.
 */
export function renderNodeRefresh(node: NodePlan): string {
    return ["#!/bin/sh", "set -eu", "umask 077", ...refreshLines(node), ""].join("\n");
}

/** `renderNodeRefresh` without its header, to end another script with. Runs under
 *  `set -eu` and `umask 077`, and may end the script. */
function refreshLines(node: NodePlan): string[] {
    const rules = `${VPN_DIR}/rules.nft`;
    const proxyNext = `${PROXY_SCRIPT}.next`;
    return [
        `[ -f ${rules} ] || exit 0`,
        file(`${rules}.next`, renderNodeRules(node)),
        `if cmp -s ${rules}.next ${rules}; then`,
        `    rm -f ${rules}.next`,
        "else",
        `    nft -c -f ${rules}.next`,
        `    mv ${rules}.next ${rules}`,
        `    ! systemctl is-active --quiet polaris-vpn.service || nft -f ${rules}`,
        "    echo rules=reloaded",
        "fi",
        `[ -f ${PROXY_SCRIPT} ] || exit 0`,
        "umask 022",
        file(
            proxyNext,
            renderProxyScript({ tor: node.exit === "tor", polaris: polarisBypass(node) })
        ),
        `if cmp -s ${proxyNext} ${PROXY_SCRIPT}; then`,
        `    rm -f ${proxyNext}`,
        "else",
        `    mv ${proxyNext} ${PROXY_SCRIPT}`,
        "    systemctl try-restart polaris-vpn-proxy.service",
        "    echo proxy=restarted",
        "fi"
    ];
}

/** The pass's sync: who is let in, then the firewall and proxy brought up to date. */
export function renderNodeSync(
    node: NodePlan,
    peers: readonly { publicKey: string; host: number }[]
): string {
    return `${renderPeerSync(node, peers)}${[...refreshLines(node), ""].join("\n")}`;
}

export const NODE_REMOVE = `#!/bin/sh
! command -v ufw >/dev/null 2>&1 || ufw delete allow ${EDGE_TO_PROXY} >/dev/null 2>&1
systemctl disable --now polaris-vpn-proxy.service polaris-vpn-tor.service polaris-vpn.service >/dev/null 2>&1
rm -f /etc/systemd/system/polaris-vpn.service /etc/systemd/system/polaris-vpn-tor.service /etc/systemd/system/polaris-vpn-proxy.service ${PROXY_SCRIPT} ${PROXY_KEY}
userdel ${PROXY_USER} >/dev/null 2>&1
systemctl daemon-reload
rm -rf ${VPN_DIR} /var/lib/polaris-vpn-tor ${WG_CONFIG}
echo removed
`;

export const NODE_READ = `#!/bin/sh
wg show ${DEVICE} dump 2>/dev/null
`;

/** How long the node counts arrivals while Polaris knocks on its port. */
export const ARRIVAL_WINDOW_SECONDS = 4;

/**
 * Counts what reaches a node's WireGuard port across a short window, so a server
 * that never answers can be told apart from one whose port nothing reaches. The
 * count is taken after the machine's own firewall has had its say, so a port it
 * drops reads as dropped, and twice: everything that arrived, and what arrived on
 * the interface facing the outside world. A knock that reached the port only from
 * inside the machine (Polaris running on the node itself) says nothing about the
 * firewalls in front of it. The chain and its counters are added the first time
 * they are asked for, so a node set up before them needs nothing redeployed.
 */
export function renderArrivalCount(port: number): string {
    const chain = `reach_${port}`;
    const reached = `reached_${port}`;
    const outside = `outside_${port}`;
    return `#!/bin/sh
wan=$( { ip -o route show default; ip -o -6 route show default; } 2>/dev/null |
    awk '{ m = 0; d = ""; for (i = 1; i < NF; i++) { if ($i == "metric") m = $(i + 1); if ($i == "dev") d = $(i + 1) } if (d != "") print m, d }' |
    sort -n | head -n 1 | cut -d ' ' -f 2)
[ -n "$wan" ] || exit 4
nft add counter inet polaris_vpn ${reached} &&
nft add counter inet polaris_vpn ${outside} &&
nft add chain inet polaris_vpn ${chain} '{ type filter hook input priority filter + 10; policy accept; }' &&
nft flush chain inet polaris_vpn ${chain} &&
nft add rule inet polaris_vpn ${chain} udp dport ${port} counter name ${reached} &&
nft add rule inet polaris_vpn ${chain} iifname "$wan" udp dport ${port} counter name ${outside} || exit 4
count() { nft list counter inet polaris_vpn "$1" | sed -n 's/.*packets \\([0-9]*\\).*/\\1/p'; }
echo "before=$(count ${outside})"
echo "any_before=$(count ${reached})"
sleep ${ARRIVAL_WINDOW_SECONDS}
echo "after=$(count ${outside})"
echo "any_after=$(count ${reached})"
`;
}

/** Whether anything reached the port: `open` when something came in from outside,
 *  `blocked` when nothing came in at all, null when unreadable or when the knock
 *  only reached it from inside the machine. */
export type ArrivalVerdict = "blocked" | "open";

export function arrivalVerdict(output: string): ArrivalVerdict | null {
    const read = (name: string) => {
        const value = new RegExp(`^${name}=(\\d+)$`, "m").exec(output)?.[1];
        return value === undefined ? null : Number(value);
    };
    const before = read("before");
    const after = read("after");
    const anyBefore = read("any_before");
    const anyAfter = read("any_after");
    if (before === null || after === null || anyBefore === null || anyAfter === null) return null;
    if (after > before) return "open";
    return anyAfter > anyBefore ? null : "blocked";
}

export interface PeerCounters {
    readonly publicKey: string;
    readonly lastHandshake: Date | null;
    readonly received: bigint;
    readonly sent: bigint;
}

/** `wg show dump`: the node's own line, then one tab-separated line per peer. Text from
 *  a machine, so anything that does not read as a peer is left out. */
export function parsePeerCounters(output: string): PeerCounters[] {
    return output.split("\n").flatMap((line) => {
        const [publicKey, , , , handshake, received, sent] = line.trim().split("\t");
        if (!publicKey || !isWireGuardKey(publicKey)) return [];
        if (
            !/^\d+$/.test(handshake ?? "") ||
            !/^\d+$/.test(received ?? "") ||
            !/^\d+$/.test(sent ?? "")
        ) {
            return [];
        }
        const seconds = Number(handshake);
        return [
            {
                publicKey,
                lastHandshake: seconds > 0 ? new Date(seconds * 1000) : null,
                received: BigInt(received ?? 0),
                sent: BigInt(sent ?? 0)
            }
        ];
    });
}

/** What traffic a counter adds since it was last read. A node that restarted counts
 *  from zero again, and then everything it shows is new. */
export function counterGrowth(now: bigint, before: bigint): bigint {
    return now >= before ? now - before : now;
}

export function isPublicEndpoint(endpoint: string): boolean {
    if (!IPV4.test(endpoint)) return true;
    return !/^(10\.|127\.|192\.168\.|169\.254\.|172\.(1[6-9]|2\d|3[01])\.|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.)/.test(
        endpoint
    );
}
