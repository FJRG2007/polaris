/**
 * Several internet lines on a RouterOS router - a fiber and a Starlink - used
 * one after the other (failover) or together (load balancing), and the records
 * that make the router do it.
 *
 * Failover uses recursive routes, the router vendor's own way of telling a dead
 * line from a live one: each line reaches one probe address (a public resolver)
 * through its own gateway only, and the default route through that line points
 * at the probe with `check-gateway=ping`. A line whose gateway answers but whose
 * internet is gone stops answering for its probe, and the router moves on to the
 * next line - which a plain check of the gateway, the modem in the same room,
 * would never notice.
 *
 * Load balancing marks each new connection from the LAN for one line, chosen by
 * per-connection classifier on the device's own address: one device keeps one
 * line, so sites that tie a sign-in to an address (banks, streaming) keep
 * working. Replies to a connection that came in through a line leave through
 * the same line. Marked connections are kept off FastTrack, which would skip the
 * marks and send them out of the wrong line.
 *
 * Pure, so the form validates with the same schema and every record is asserted.
 */

import { starlinkPorts } from "../starlink/rules";
import { z } from "zod";
import type { RosRecord } from "./routeros";
import { isRosPortName } from "./port-roles";
import {
    FILTER_WRITABLE,
    OWNED_PREFIX,
    quote,
    type DesiredState,
    type ForeignSet,
    type OwnedRecord
} from "./reconcile";
import {
    forwardRecords,
    forwardsClash,
    rosForwardDraftSchema,
    rosForwardSchema,
    MAX_ROS_FORWARDS
} from "./forwards";
import { IPV6_FILTER, IPV6_MENUS, IPV6_WRITABLE, wanIpv6Records } from "./ipv6";

export const MAX_WANS = 256;
export const WAN_MODES = ["failover", "balance"] as const;
export type WanMode = (typeof WAN_MODES)[number];

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;
const NO_CONTROL = /^[^\p{Cc}]*$/u;

/**
 * Probe addresses offered by default: public resolvers that answer ping. A probe
 * is reached through its own line only, so a device or router that also uses it
 * as a DNS server loses it whenever that line's internet is down: the ones least
 * often typed in as DNS come first.
 */
export const DEFAULT_PROBES = [
    "208.67.222.222",
    "208.67.220.220",
    "94.140.14.14",
    "94.140.15.15",
    "149.112.112.112",
    "1.0.0.1",
    "9.9.9.9",
    "8.8.4.4"
] as const;

/**
 * A second probe per line, picked by Polaris, so one probe that stops answering
 * for a moment does not take a working line out of service: the line counts as
 * down only when both are gone.
 */
export const BACKUP_PROBES = [
    "4.2.2.1",
    "4.2.2.2",
    "4.2.2.3",
    "4.2.2.4",
    "4.2.2.5",
    "4.2.2.6",
    "195.46.39.39",
    "195.46.39.40"
] as const;

export const WAN_ADDRESSING = ["dhcp", "static", "pppoe"] as const;

/** A PPPoE line's sign-in. The password is kept apart, sealed like the Wi-Fi ones. */
export const pppoeSchema = z.object({
    username: z.string().trim().min(1, "required").max(128, "tooLong").regex(NO_CONTROL, "badText"),
    /** Null: the router takes whichever concentrator answers. */
    service: z
        .string()
        .trim()
        .max(64, "tooLong")
        .regex(NO_CONTROL, "badText")
        .nullable()
        .default(null),
    /** Null: the router's own, "auto". */
    mtu: z.number().int("badMtu").min(576, "badMtu").max(1500, "badMtu").nullable().default(null),
    mru: z.number().int("badMtu").min(576, "badMtu").max(1500, "badMtu").nullable().default(null)
});
export type PppoeSettings = z.infer<typeof pppoeSchema>;

export const wanSchema = z.object({
    id: z.string().regex(/^[a-z0-9]{1,12}$/),
    name: z.string().trim().min(1, "required").max(32, "tooLong").regex(NO_CONTROL, "badText"),
    interface: z.string().trim().refine(isRosPortName, "badPort"),
    /** `dhcp` reads the gateway from the line's DHCP client; `static` names it; `pppoe` dials. */
    addressing: z.enum(WAN_ADDRESSING),
    gateway: z.string().trim().regex(IPV4, "badAddress").nullable(),
    probe: z.string().trim().regex(IPV4, "badAddress"),
    /** Share of new connections in load balancing, 1 to 10. */
    weight: z.number().int().min(1, "badWeight").max(10, "badWeight"),
    /** Advanced. The route's distance, lower is preferred. Null: its place in the list. */
    distance: z
        .number()
        .int("badDistance")
        .min(1, "badDistance")
        .max(255, "badDistance")
        .nullable()
        .default(null),
    /** Advanced. Shrinks TCP segments to what the line can carry, for lines under 1500 (PPPoE, tunnels). */
    clampMss: z.boolean().default(false),
    /** Advanced, DHCP lines. Whether the router uses the DNS servers the line hands out; null leaves it as it is. */
    peerDns: z.boolean().nullable().default(null),
    /** A PPPoE line's sign-in; null on the others. */
    pppoe: pppoeSchema.nullable().default(null),
    /** Asks the provider for an IPv6 prefix on this line, for the networks that use IPv6. */
    ipv6: z.boolean().default(false)
});
export type RouterWanLine = z.infer<typeof wanSchema>;

/** The distance a line's default route gets: the one chosen, else its place in the list. */
export function distanceOf(line: Pick<RouterWanLine, "distance">, index: number): number {
    return line.distance ?? index + 1;
}

export const wanPlanSchema = z
    .object({
        mode: z.enum(WAN_MODES),
        /** In the order they are tried. */
        lines: z.array(wanSchema).max(MAX_WANS),
        /** Ports open from the internet. */
        forwards: z.array(rosForwardSchema).max(MAX_ROS_FORWARDS).default([]),
        /** Devices inside reach a forwarded service through the line's public address. */
        hairpin: z.boolean().default(false)
    })
    .superRefine((plan, context) => {
        plan.forwards.forEach((forward, index) => {
            if (forward.wan !== null && !plan.lines.some((line) => line.id === forward.wan))
                context.addIssue({
                    code: "custom",
                    message: "unknownLine",
                    path: ["forwards", index, "wan"]
                });
            const earlier = plan.forwards.slice(0, index);
            if (earlier.some((other) => other.id === forward.id))
                context.addIssue({
                    code: "custom",
                    message: "duplicate",
                    path: ["forwards", index, "id"]
                });
            if (earlier.some((other) => forwardsClash(other, forward)))
                context.addIssue({
                    code: "custom",
                    message: "portTaken",
                    path: ["forwards", index, "port"]
                });
        });
        plan.lines.forEach((line, index) => {
            const earlier = plan.lines.slice(0, index);
            if (line.addressing === "pppoe" && !line.pppoe)
                context.addIssue({
                    code: "custom",
                    message: "required",
                    path: ["lines", index, "pppoe", "username"]
                });
            if (line.addressing === "static" && !line.gateway)
                context.addIssue({
                    code: "custom",
                    message: "required",
                    path: ["lines", index, "gateway"]
                });
            const distance = distanceOf(line, index);
            if (
                line.distance !== null &&
                plan.lines.some((other, at) => at !== index && distanceOf(other, at) === distance)
            )
                context.addIssue({
                    code: "custom",
                    message: "distanceTaken",
                    path: ["lines", index, "distance"]
                });
            if (earlier.some((other) => other.probe === line.probe))
                context.addIssue({
                    code: "custom",
                    message: "probeTaken",
                    path: ["lines", index, "probe"]
                });
            if (earlier.some((other) => other.interface === line.interface))
                context.addIssue({
                    code: "custom",
                    message: "portTaken",
                    path: ["lines", index, "interface"]
                });
            if (earlier.some((other) => other.id === line.id))
                context.addIssue({
                    code: "custom",
                    message: "duplicate",
                    path: ["lines", index, "id"]
                });
        });
    });
export type WanPlan = z.infer<typeof wanPlanSchema>;

/** The shape of a plan still being typed: every field there, none of it judged. */
const wanDraftSchema = z.object({
    mode: z.enum(WAN_MODES),
    lines: z
        .array(
            z.object({
                id: z.string(),
                name: z.string(),
                interface: z.string(),
                addressing: z.enum(WAN_ADDRESSING),
                gateway: z.string().nullable(),
                probe: z.string(),
                weight: z.number(),
                distance: z.number().nullable(),
                clampMss: z.boolean(),
                peerDns: z.boolean().nullable(),
                pppoe: z
                    .object({
                        username: z.string(),
                        service: z.string().nullable(),
                        mtu: z.number().nullable(),
                        mru: z.number().nullable()
                    })
                    .nullable()
                    .default(null),
                ipv6: z.boolean().default(false)
            })
        )
        .max(MAX_WANS),
    forwards: z.array(rosForwardDraftSchema).max(MAX_ROS_FORWARDS).default([]),
    hairpin: z.boolean().default(false)
});

/** Unapplied lines kept by the browser, or null when they no longer fit. */
export function readWanDraft(value: unknown): WanPlan | null {
    const parsed = wanDraftSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
}

export const EMPTY_WAN_PLAN: WanPlan = {
    mode: "failover",
    lines: [],
    forwards: [],
    hairpin: false
};

/**
 * The second probe of each line, by line id; absent when the pool has none left.
 * Never a line's own probe, another line's, or an address in `avoid` (the
 * router's DNS servers), and the same answer for the same plan every time.
 */
export function backupProbes(
    plan: Pick<WanPlan, "lines">,
    avoid: ReadonlySet<string> = new Set()
): ReadonlyMap<string, string> {
    const taken = new Set([...avoid, ...plan.lines.map((line) => line.probe)]);
    const free = BACKUP_PROBES.filter((probe) => !taken.has(probe));
    const out = new Map<string, string>();
    plan.lines.forEach((line, index) => {
        const probe = free[index];
        if (probe) out.set(line.id, probe);
    });
    return out;
}

/** The first line whose probe is also one of the router's DNS servers. */
export function probeOnDns(
    plan: Pick<WanPlan, "lines">,
    dns: ReadonlySet<string>,
    previous: Pick<WanPlan, "lines"> = { lines: [] }
): RouterWanLine | null {
    // A line already applied with that probe is left alone: refusing it would
    // hold up every unrelated change to the router.
    const kept = (line: RouterWanLine) =>
        previous.lines.some((one) => one.id === line.id && one.probe === line.probe);
    return plan.lines.find((line) => dns.has(line.probe) && !kept(line)) ?? null;
}

/** The addresses in RouterOS's `/ip/dns` lists ("1.1.1.1,9.9.9.9"). */
export function dnsServersOf(record: Readonly<Record<string, string | undefined>>): Set<string> {
    return new Set(
        [record.servers, record["dynamic-servers"]]
            .flatMap((list) => (list ?? "").split(","))
            .map((one) => one.trim())
            .filter((one) => IPV4.test(one))
    );
}

/**
 * Drops the connections that leave through these lines, so after a switch each
 * one starts again on the line now carrying it. Without it a call, a VPN or a
 * game keeps sending with the old line's address - it is part of the connection -
 * until it gives up on its own.
 */
export function flushScript(lines: readonly Pick<RouterWanLine, "interface">[]): string {
    const ports = lines.map((line) => `"${line.interface}"`).join(";");
    const address = ":local ip [/ip address get $a address];:set ip [:pick $ip 0 [:find $ip \"/\"]]";
    // RouterOS 7.23 keeps the port apart from the address; earlier releases wrote "ip:port".
    const remove =
        '/ip firewall connection remove [find where (reply-dst-address=$ip or reply-dst-address~("^" . $ip . ":"))]';
    return `:foreach i in={${ports}} do={:foreach a in=[/ip address find where interface=$i] do={${address};${remove}}}`;
}

function downFlag(line: Pick<RouterWanLine, "id">): string {
    return `polarisWanDown${line.id}`;
}

/** The comment RouterOS records of `key` carry. */
const commentOf = (key: string) => `${OWNED_PREFIX}${key}`;

/**
 * The comments of every default route that reaches the internet through this
 * line's probes: the line's own and, balanced, each routing table's fallback.
 */
export function routesVia(
    plan: Pick<WanPlan, "mode" | "lines">,
    line: Pick<RouterWanLine, "id">,
    dns: ReadonlySet<string> = new Set()
): string[] {
    const backup = plan.lines.length > 1 ? backupProbes(plan, dns).has(line.id) : false;
    const keys = [`wan:${line.id}:default`, ...(backup ? [`wan:${line.id}:default2`] : [])];
    if (plan.mode === "balance" && plan.lines.length > 1)
        for (const owner of plan.lines) {
            keys.push(`wan:${owner.id}:table:${line.id}`);
            if (backup) keys.push(`wan:${owner.id}:table:${line.id}:2`);
        }
    return keys.map(commentOf);
}

function routeSwitch(comments: readonly string[], disabled: boolean): string {
    const list = comments.map((one) => quote(one)).join(";");
    return `:foreach c in={${list}} do={/ip route set [find where comment=$c] disabled=${disabled ? "yes" : "no"}}`;
}

/** How many of these lines' watches the router currently holds "up". */
function upWatches(ids: readonly string[]): string {
    const named = ids
        .flatMap((id) => [`wan:${id}:watch`, `wan:${id}:watch2`])
        .map((key) => `comment=${quote(commentOf(key))}`)
        .join(" or ");
    return `[:len [/tool netwatch find where (${named}) and status="up"]]`;
}

/**
 * What the router runs when one of a line's probes stops answering. With a second
 * probe it acts only when that one is silent too, and it only moves away from the
 * line while another line's own check is up: with nowhere better to go, the routes
 * stay and `check-gateway` keeps judging them. Acting takes the line's default
 * routes out of service and drops only the dead line's connections so each starts
 * again on the line now carrying it.
 */
export function downScript(
    plan: Pick<WanPlan, "mode" | "lines">,
    line: Pick<RouterWanLine, "id" | "interface" | "addressing">,
    /** The record key of the line's other watch, when it has a second probe. */
    partner: string | null,
    dns: ReadonlySet<string> = new Set()
): string {
    const move = `${routeSwitch(routesVia(plan, line, dns), true)};:global ${downFlag(line)} true;${flushScript([{ interface: deviceOf(line) }])}`;
    const others = plan.lines.filter((one) => one.id !== line.id).map((one) => one.id);
    const act = others.length ? `:if (${upWatches(others)}>0) do={${move}}` : move;
    if (!partner) return act;
    const status = `[/tool netwatch get [find where comment=${quote(commentOf(partner))}] status]`;
    return `:if (${status}="down") do={${act}}`;
}

/** How long a line has to stay up before traffic goes back to it. */
const RETURN_HOLD = "15s";

/**
 * What it runs when a probe answers again. A line that was taken out of service
 * returns only once it has stayed up for `RETURN_HOLD`, so a line that comes and
 * goes does not drag every connection with it each time; then the connections that
 * moved to the other lines come back. A line never taken out (a restarted router)
 * is put in service at once.
 */
export function upScript(
    plan: Pick<WanPlan, "mode" | "lines">,
    line: Pick<RouterWanLine, "id">,
    dns: ReadonlySet<string> = new Set()
): string {
    const flag = downFlag(line);
    const others = plan.lines
        .filter((one) => one.id !== line.id)
        .map((one) => ({ interface: deviceOf(one) }));
    const enable = routeSwitch(routesVia(plan, line, dns), false);
    const back = `:delay ${RETURN_HOLD};:if (${upWatches([line.id])}>0) do={${enable};:set ${flag} false;:delay 3s;${flushScript(others)}}`;
    return `:global ${flag};:if ($${flag}=true) do={${back}} else={${enable}}`;
}

/**
 * A line's gateway tied to its port (`192.168.1.1%ether1`). Two lines whose
 * providers both hand out 192.168.1.1 would otherwise each resolve that gateway
 * on the other's port, and traffic would flap between them.
 */
export function viaInterface(gateway: string, port: string): string {
    return gateway === "" || gateway.includes("%") ? gateway : `${gateway}%${port}`;
}

/**
 * The probe's netwatch records. A test every three seconds of five pings: the
 * probe counts as down only when the whole test is lost, never on one dropped
 * ping. The thresholds are raised to the timeout: the defaults (average 100 ms,
 * standard deviation 250 ms) call a slow or jittery satellite hop dead. Jitter
 * (max - min, default 1 s) cannot pass the timeout, so it is left. `startup-delay` is 5 minutes by default, which
 * would leave a rebooted router unwatched.
 * https://manual.mikrotik.com/docs/cli-reference/tool/netwatch/
 */
function watchFields(host: string, down: string, up: string): Record<string, string> {
    return {
        host,
        type: "icmp",
        interval: "3s",
        timeout: "900ms",
        "packet-count": "5",
        "packet-interval": "300ms",
        "thr-avg": "900ms",
        "thr-max": "900ms",
        "thr-stdev": "900ms",
        "startup-delay": "0s",
        "down-script": down,
        "up-script": up
    };
}

/**
 * Bumped whenever the records a saved plan renders to change, so routers that
 * already run one are brought to it without anybody pressing Apply.
 */
export const WAN_RENDER_VERSION = "4";

/**
 * Lines whose addresses sit in the same network (two providers both on
 * 192.168.1.0/24), as groups of ports. Polaris routes each by its own port.
 */
export function sharedSubnets(
    lines: readonly { readonly interface: string; readonly address: string | null }[]
): string[][] {
    const groups = new Map<string, string[]>();
    for (const line of lines) {
        const [ip = "", bits = ""] = (line.address ?? "").split("/");
        if (!IPV4.test(ip) || bits === "" || !line.interface) continue;
        const size = 2 ** (32 - Number(bits));
        const value = ip.split(".").reduce((all, part) => all * 256 + Number(part), 0);
        const key = `${Math.floor(value / size)}/${bits}`;
        groups.set(key, [...(groups.get(key) ?? []), line.interface]);
    }
    return [...groups.values()].filter((ports) => ports.length > 1);
}

/** A Starlink line hands out an address from the carrier-grade NAT range. */
export function behindCarrierNat(address: string | null): boolean {
    if (!address) return false;
    const [a, b] = address.split("/")[0]!.split(".").map(Number);
    return a === 100 && b! >= 64 && b! <= 127;
}

/** The interface a PPPoE line's session runs on: Polaris names it, so it is found again. */
export function pppoeName(line: Pick<RouterWanLine, "id">): string {
    return `pppoe-${line.id.slice(0, 9)}`;
}

/** The interface a line's traffic crosses: the session of a PPPoE line, else its port. */
export function deviceOf(line: Pick<RouterWanLine, "id" | "interface" | "addressing">): string {
    return line.addressing === "pppoe" ? pppoeName(line) : line.interface;
}

/** Optional packages' menus: read only while a plan needs them, or has just stopped needing them. */
export function isOptionalMenu(menu: string): boolean {
    return menu.startsWith("/ipv6/") || menu === "/interface/pppoe-client";
}

/** The passwords of PPPoE lines: kept ones are written when a record is added, `fresh` ones always. */
export interface WanSecrets {
    readonly pppoe: ReadonlyMap<string, string>;
    /** Typed now, so written even to a record that exists. */
    readonly fresh: ReadonlySet<string>;
}

export function tableOf(line: Pick<RouterWanLine, "id">): string {
    return `polaris-${line.id}`;
}

function markOf(line: Pick<RouterWanLine, "id">): string {
    return `polaris-${line.id}`;
}

/** The ranges never balanced: traffic between your own networks stays local. */
const LOCAL_RANGES = ["10.0.0.0/8", "172.16.0.0/12", "192.168.0.0/16"];
const LOCAL_LIST = "polaris-local";
/** Far behind any real route to a probe, near the top of what RouterOS allows. */
const GUARD_DISTANCE = "250";

/** Recorded on each DHCP line: keeps its probe route on the gateway the lease gives. */
export function dhcpScript(
    line: Pick<RouterWanLine, "id" | "interface">,
    /** The line carries the route to the Starlink dish, which follows the lease too. */
    dish = false
): string {
    const keys = [`wan:${line.id}:probe`, `wan:${line.id}:probe2`];
    if (dish) keys.push(`wan:${line.id}:dish`);
    const comments = keys.map((key) => `comment="polaris:${key}"`);
    const gateway = `($"gateway-address" . ${quote(`%${line.interface}`)})`;
    return `:if ($bound=1) do={ /ip route set [find where ${comments.join(" or ")}] gateway=${gateway} }`;
}

/** The lines whose DHCP client already carries Polaris's script, by id. */
export function heldLines(
    lines: readonly RouterWanLine[],
    clients: readonly { readonly script?: string }[]
): ReadonlySet<string> {
    return new Set(
        lines
            .filter((line) =>
                clients.some((one) => one.script?.includes(`"polaris:wan:${line.id}:probe"`))
            )
            .map((line) => line.id)
    );
}

/**
 * Whether Polaris routes this line itself. A DHCP line on its own has nothing to
 * fail over to, so the default route its lease installs stays in charge and the
 * line that carries the internet is not touched. One already `held` stays as it is.
 */
export function routesLine(
    plan: Pick<WanPlan, "lines">,
    line: Pick<RouterWanLine, "id" | "addressing">,
    held: ReadonlySet<string>
): boolean {
    if (line.addressing === "pppoe") return plan.lines.length > 1;
    return line.addressing === "static" || plan.lines.length > 1 || held.has(line.id);
}

/**
 * The lines routed by Polaris for this change: those in `held`, and a lone DHCP line
 * that takes over from routes Polaris is about to remove while its own lease installs
 * none. `unready` is the first line with no lease to take the internet over with.
 */
export function takeover(
    previous: WanPlan,
    next: WanPlan,
    held: ReadonlySet<string>,
    clients: readonly RosRecord[]
): { readonly held: ReadonlySet<string>; readonly unready: RouterWanLine | null } {
    const leaving =
        previous.lines.some((line) => routesLine(previous, line, held)) ||
        clients.some((one) => one.script?.includes('"polaris:wan:'));
    const routed = new Set(held);
    for (const line of next.lines) {
        if (line.addressing !== "dhcp" || !(leaving || routesLine(next, line, held))) continue;
        const client = clients.find((one) => one.interface === line.interface);
        if (!client?.gateway) return { held, unready: line };
        if (["no", "false"].includes(client["add-default-route"] ?? "")) routed.add(line.id);
    }
    return { held: routed, unready: null };
}

/**
 * Whether going from `saved` to `next` may write to a line's DHCP client. RouterOS
 * does not document whether that renews the lease, so the confirmation warns about it.
 */
export function touchesDhcpClient(saved: WanPlan, next: WanPlan): boolean {
    const find = (plan: WanPlan, line: RouterWanLine) =>
        plan.lines.find(
            (one) =>
                one.id === line.id &&
                one.interface === line.interface &&
                one.addressing === line.addressing
        );
    const dhcp = (plan: WanPlan) => plan.lines.filter((one) => one.addressing === "dhcp");
    return (
        dhcp(saved).some((line) => !find(next, line)) ||
        dhcp(next).some((line) => {
            const was = find(saved, line);
            if ((was?.peerDns ?? null) !== line.peerDns) return true;
            if (!was && saved.lines.some((one) => one.addressing === "static")) return true;
            return next.lines.length > 1 && !(was && saved.lines.length > 1);
        })
    );
}

/** The Starlink dish's fixed address, in every Starlink's firmware. */
const DISH_ADDRESS = "192.168.100.1";

/**
 * The line the dish is reached through, told apart as the screens do
 * (`starlinkPorts`). A PPPoE session is never one: it ends at the provider.
 */
function dishLine(
    lines: readonly RouterWanLine[],
    gateways: ReadonlyMap<string, string>,
    detected: ReadonlySet<string>
): RouterWanLine | undefined {
    const direct = lines.filter((line) => line.addressing !== "pppoe");
    // The gateway stands in for the line's address: behind carrier-grade NAT
    // both are in the same range.
    const ports = starlinkPorts(
        direct.map((line) => ({
            port: line.interface,
            name: line.name,
            address: line.gateway ?? gateways.get(line.interface) ?? null
        })),
        detected
    );
    return direct.find((line) => ports.has(line.interface));
}

/** Every record the plan needs, given the gateway each DHCP line holds now. */
export function wanDesiredState(
    plan: WanPlan,
    gateways: ReadonlyMap<string, string>,
    held: ReadonlySet<string> = new Set(),
    dns: ReadonlySet<string> = new Set(),
    extras: {
        readonly secrets?: WanSecrets;
        /** Ports whose gateway is a Starlink router (`detectedStarlinkPorts`). */
        readonly starlink?: ReadonlySet<string>;
    } = {}
): DesiredState {
    const owned: OwnedRecord[] = [];
    const foreign: ForeignSet[] = [];
    const add = (menu: string, key: string, fields: Record<string, string>) =>
        owned.push({ menu, key, fields });
    const lines = plan.lines;
    const balanced = plan.mode === "balance" && lines.length > 1;
    // One line has nothing to switch to: no second probe, nothing to watch.
    const backups = lines.length > 1 ? backupProbes(plan, dns) : new Map<string, string>();

    const dish = dishLine(lines, gateways, extras.starlink ?? new Set());
    lines.forEach((line, index) => {
        const device = deviceOf(line);
        const gateway =
            line.addressing === "static"
                ? line.gateway!
                : line.addressing === "pppoe"
                  ? device
                  : (gateways.get(line.interface) ?? "");
        const key = `wan:${line.id}`;
        const routed = routesLine(plan, line, held);
        if (line.addressing === "pppoe" && line.pppoe) {
            const { pppoe } = line;
            const password = extras.secrets?.pppoe.get(line.id);
            const fresh = Boolean(password) && extras.secrets!.fresh.has(line.id);
            owned.push({
                menu: "/interface/pppoe-client",
                key: `${key}:pppoe`,
                fields: {
                    name: device,
                    interface: line.interface,
                    user: pppoe.username,
                    "service-name": pppoe.service ?? "",
                    "max-mtu": pppoe.mtu === null ? "auto" : String(pppoe.mtu),
                    "max-mru": pppoe.mru === null ? "auto" : String(pppoe.mru),
                    "add-default-route": routed ? "no" : "yes",
                    "use-peer-dns": line.peerDns === false ? "no" : "yes",
                    "dial-on-demand": "no",
                    disabled: "no",
                    ...(fresh ? { password: password! } : {})
                },
                ...(password && !fresh ? { onAdd: { password } } : {})
            });
        }
        if (routed) {
            // The probe is reached through this line alone, on this line's port: a
            // gateway two lines share (192.168.1.1) never resolves on the other one.
            // A PPPoE session is its own gateway: there is no port to tie it to.
            const via =
                line.addressing === "pppoe" ? device : viaInterface(gateway, line.interface);
            add("/ip/route", `${key}:probe`, {
                "dst-address": `${line.probe}/32`,
                gateway: via,
                scope: "10"
            });
            // Without this the dish is asked for through whichever line carries the
            // internet. It is no default route, so failover is as it was.
            if (line === dish && gateway !== "")
                add("/ip/route", `${key}:dish`, {
                    "dst-address": `${DISH_ADDRESS}/32`,
                    gateway: via,
                    scope: "10"
                });
            // With the line's port down the probe route goes inactive, and the probe
            // would leave through another line's default and look alive. This
            // far-behind route catches it instead. A lone line has nothing to leak to.
            if (lines.length > 1)
                add("/ip/route", `${key}:guard`, {
                    "dst-address": `${line.probe}/32`,
                    blackhole: "yes",
                    distance: GUARD_DISTANCE
                });
            add("/ip/route", `${key}:default`, {
                "dst-address": "0.0.0.0/0",
                gateway: line.probe,
                "target-scope": "11",
                "check-gateway": "ping",
                distance: String(distanceOf(line, index))
            });
            const backup = backups.get(line.id);
            if (backup) {
                add("/ip/route", `${key}:probe2`, {
                    "dst-address": `${backup}/32`,
                    gateway: via,
                    scope: "10"
                });
                add("/ip/route", `${key}:guard2`, {
                    "dst-address": `${backup}/32`,
                    blackhole: "yes",
                    distance: GUARD_DISTANCE
                });
                // Same distance: the line stays in service while either probe answers.
                add("/ip/route", `${key}:default2`, {
                    "dst-address": "0.0.0.0/0",
                    gateway: backup,
                    "target-scope": "11",
                    "check-gateway": "ping",
                    distance: String(distanceOf(line, index))
                });
            }
            if (lines.length > 1) {
                const watch = (name: string, host: string, partner: string | null) =>
                    add(
                        "/tool/netwatch",
                        `${key}:${name}`,
                        watchFields(
                            host,
                            downScript(plan, line, partner, dns),
                            upScript(plan, line, dns)
                        )
                    );
                // Each probe is watched on its own; the line goes only when both are silent.
                watch("watch", line.probe, backup ? `${key}:watch2` : null);
                if (backup) watch("watch2", backup, `${key}:watch`);
            }
        }
        add("/ip/firewall/nat", key, {
            chain: "srcnat",
            "out-interface": device,
            action: "masquerade"
        });
        if (line.addressing === "dhcp" && (routed || line.peerDns !== null))
            foreign.push({
                menu: "/ip/dhcp-client",
                by: "interface",
                value: line.interface,
                fields: {
                    ...(routed ? { "add-default-route": "no", script: dhcpScript(line, line === dish) } : {}),
                    ...(line.peerDns === null
                        ? {}
                        : { "use-peer-dns": line.peerDns ? "yes" : "no" })
                },
                release: {
                    ...(routed ? { "add-default-route": "yes", script: "" } : {}),
                    ...(line.peerDns === null ? {} : { "use-peer-dns": "yes" })
                }
            });
        if (balanced) {
            add("/routing/table", key, { name: tableOf(line), fib: "" });
            // Its own line first, every other line behind it, in order.
            [line, ...lines.filter((other) => other.id !== line.id)].forEach((via, order) => {
                add("/ip/route", `${key}:table:${via.id}`, {
                    "dst-address": "0.0.0.0/0",
                    // The probe's own route lives in `main`: a table resolves it there.
                    gateway: `${via.probe}@main`,
                    "target-scope": "11",
                    "check-gateway": "ping",
                    distance: String(order + 1),
                    "routing-table": tableOf(line)
                });
                const backup = backups.get(via.id);
                if (backup)
                    add("/ip/route", `${key}:table:${via.id}:2`, {
                        "dst-address": "0.0.0.0/0",
                        gateway: `${backup}@main`,
                        "target-scope": "11",
                        "check-gateway": "ping",
                        distance: String(order + 1),
                        "routing-table": tableOf(line)
                    });
            });
        }
    });

    const mangle = "/ip/firewall/mangle";
    // A PPPoE session carries less than 1500: its TCP is always clamped.
    for (const line of lines.filter((one) => one.clampMss || one.addressing === "pppoe"))
        add(mangle, `wan:${line.id}:mss`, {
            chain: "forward",
            protocol: "tcp",
            "tcp-flags": "syn",
            "out-interface": deviceOf(line),
            action: "change-mss",
            "new-mss": "clamp-to-pmtu",
            passthrough: "yes"
        });
    if (balanced) {
        for (const range of LOCAL_RANGES)
            add("/ip/firewall/address-list", `wan:local:${range}`, {
                list: LOCAL_LIST,
                address: range
            });
        for (const line of lines)
            add(mangle, `wan:${line.id}:in`, {
                chain: "prerouting",
                "in-interface": deviceOf(line),
                "connection-mark": "no-mark",
                action: "mark-connection",
                "new-connection-mark": markOf(line),
                passthrough: "yes"
            });
        const slots = lines.flatMap((line) => Array.from({ length: line.weight }, () => line));
        slots.forEach((line, slot) =>
            add(mangle, `wan:pcc:${slot}`, {
                chain: "prerouting",
                "in-interface-list": "LAN",
                "dst-address-list": `!${LOCAL_LIST}`,
                "dst-address-type": "!local",
                "connection-mark": "no-mark",
                "per-connection-classifier": `src-address:${slots.length}/${slot}`,
                action: "mark-connection",
                "new-connection-mark": markOf(line),
                passthrough: "yes"
            })
        );
        for (const line of lines) {
            add(mangle, `wan:${line.id}:route`, {
                chain: "prerouting",
                "in-interface-list": "LAN",
                "connection-mark": markOf(line),
                action: "mark-routing",
                "new-routing-mark": tableOf(line),
                passthrough: "no"
            });
            add(mangle, `wan:${line.id}:output`, {
                chain: "output",
                "connection-mark": markOf(line),
                action: "mark-routing",
                "new-routing-mark": tableOf(line),
                passthrough: "no"
            });
        }
        // Ahead of the operator's FastTrack rule: a marked connection is accepted
        // here, so FastTrack never takes it past the marks.
        add("/ip/firewall/filter", "wan:keep-marks", {
            chain: "forward",
            "connection-mark": "!no-mark",
            "connection-state": "established,related",
            action: "accept"
        });
    }

    const devices = lines.map((line) => ({
        id: line.id,
        device: deviceOf(line),
        ipv6: line.ipv6
    }));
    owned.push(...wanIpv6Records(devices));
    owned.push(...forwardRecords(plan.forwards, devices, plan.hairpin));
    const pppoe = lines.some((line) => line.addressing === "pppoe");
    const ipv6 = lines.some((line) => line.ipv6);
    return {
        menus: [
            "/routing/table",
            "/ip/route",
            "/ip/firewall/address-list",
            "/ip/firewall/nat",
            "/tool/netwatch",
            mangle,
            ...(pppoe ? ["/interface/pppoe-client"] : []),
            ...(ipv6 ? IPV6_MENUS.filter((menu) => menu !== "/ipv6/address") : [])
        ],
        owned,
        foreign,
        ordered: [mangle, ...(ipv6 ? [IPV6_FILTER] : [])],
        // A route or watch that replaces another is added first: the line in use is
        // never left without its default route while the change is made.
        addFirst: ["/ip/route", "/tool/netwatch"],
        // The address list is shared with devices' own: only the WAN's are this plan's.
        scope: { "/ip/firewall/address-list": "wan:" },
        writable: { ...WAN_WRITABLE, ...IPV6_WRITABLE }
    };
}

const WAN_WRITABLE: Readonly<Record<string, readonly string[]>> = {
    "/routing/table": ["name", "fib"],
    "/ip/route": [
        "dst-address",
        "gateway",
        "blackhole",
        "scope",
        "target-scope",
        "check-gateway",
        "distance",
        "routing-table"
    ],
    "/ip/firewall/address-list": ["list", "address"],
    "/ip/firewall/nat": [
        "chain",
        "out-interface",
        "in-interface",
        "action",
        "protocol",
        "dst-port",
        "dst-address",
        "dst-address-type",
        "dst-address-list",
        "src-address-list",
        "connection-nat-state",
        "to-addresses",
        "to-ports"
    ],
    "/interface/pppoe-client": [
        "name",
        "interface",
        "user",
        "password",
        "service-name",
        "max-mtu",
        "max-mru",
        "add-default-route",
        "use-peer-dns",
        "dial-on-demand",
        "disabled"
    ],
    "/tool/netwatch": [
        "host",
        "type",
        "interval",
        "timeout",
        "packet-count",
        "packet-interval",
        "thr-avg",
        "thr-max",
        "thr-stdev",
        "startup-delay",
        "down-script",
        "up-script"
    ],
    "/ip/firewall/mangle": [
        "chain",
        "in-interface",
        "in-interface-list",
        "dst-address-list",
        "dst-address-type",
        "protocol",
        "tcp-flags",
        "out-interface",
        "new-mss",
        "connection-mark",
        "per-connection-classifier",
        "action",
        "new-connection-mark",
        "new-routing-mark",
        "passthrough"
    ],
    "/ip/firewall/filter": FILTER_WRITABLE
};

/** The lines' state on its own: every network record on the router stays as it is. */
export function linesOnly(state: DesiredState): DesiredState {
    const filter = "/ip/firewall/filter";
    return {
        ...state,
        menus: [...state.menus, filter],
        ordered: [...state.ordered, filter],
        scope: { ...state.scope, [filter]: "wan:", [IPV6_FILTER]: "wan:" }
    };
}

/** Two desired states as one: both plans' records are reconciled together. */
export function mergeDesired(first: DesiredState, second: DesiredState): DesiredState {
    return {
        menus: [...new Set([...first.menus, ...second.menus])],
        owned: [...first.owned, ...second.owned],
        foreign: [...first.foreign, ...second.foreign],
        ordered: [...new Set([...first.ordered, ...second.ordered])],
        addFirst:
            first.addFirst || second.addFirst
                ? [...new Set([...(first.addFirst ?? []), ...(second.addFirst ?? [])])]
                : undefined,
        scope: first.scope || second.scope ? { ...first.scope, ...second.scope } : undefined,
        writable: { ...first.writable, ...second.writable }
    };
}
