/**
 * The internet lines a router has when nobody has told Polaris about them, and
 * the failover plan Polaris makes of them on its own: the wired line first, a
 * Starlink or other carrier-grade-NAT line as the one that takes over.
 *
 * Two lines with no plan flap: both providers' routers usually hand out the same
 * 192.168.1.0/24 with the same gateway, and the router sends packets down one
 * line and then the other. A plan is the only thing that stops that, so Polaris
 * does not wait to be asked. A plan a person saved is never touched.
 *
 * Pure: the router's replies in, the decision and the plan out.
 */

import { starlinkGateways } from "../starlink/rules";
import { lineOf, type RosRecord } from "./routeros";
import { isRosPortName } from "./port-roles";
import {
    behindCarrierNat,
    DEFAULT_PROBES,
    EMPTY_WAN_PLAN,
    wanPlanSchema,
    type RouterWanLine,
    type WanPlan
} from "./wan";

const IPV4 = /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/;

/**
 * Records an operator made by hand to run two lines before Polaris did, named
 * `polaris:wan-primary ether1`, `polaris:wan-failover ether2 starlink`,
 * `polaris:wan-probe ether1`. They are not Polaris's own keys, so applying a plan
 * removes them - after the plan's routes are in place - and the plan takes over.
 */
const HAND_RECORD = /^polaris:wan-(primary|failover|probe)(?: (\S+)(?: (.*))?)?$/;

export function isHandWanRecord(comment: string | undefined): boolean {
    return HAND_RECORD.test(comment ?? "");
}

/** What the hand-made default routes say about each port: the role and the operator's name. */
function handHints(routes: readonly RosRecord[]): Map<string, { role: string; name: string }> {
    const out = new Map<string, { role: string; name: string }>();
    for (const route of routes) {
        const found = HAND_RECORD.exec(route.comment ?? "");
        if (!found?.[2] || found[1] === "probe") continue;
        out.set(found[2], { role: found[1]!, name: found[3] ?? "" });
    }
    return out;
}

export interface Uplink {
    readonly interface: string;
    readonly addressing: "dhcp" | "static";
    readonly gateway: string;
    readonly address: string | null;
    /** The router sends the internet through it now. */
    readonly active: boolean;
    /** Behind carrier-grade NAT, or named Starlink by the operator: the line to fall back on. */
    readonly backup: boolean;
    /** The operator's own order, from the hand-made records: -1 primary, 1 failover. */
    readonly rank: -1 | 0 | 1;
}

export interface RouterReplies {
    readonly clients: readonly RosRecord[];
    readonly routes: readonly RosRecord[];
    readonly addresses: readonly RosRecord[];
    readonly interfaces: readonly RosRecord[];
    readonly arp?: readonly RosRecord[];
}

const yes = (value: string | undefined) => value === "true" || value === "yes";

/** Whether `address` ("a.b.c.d") is inside `cidr` ("a.b.c.d/n"). */
function within(address: string, cidr: string): boolean {
    const [base, bits] = cidr.split("/");
    if (!base || !IPV4.test(base) || !IPV4.test(address)) return false;
    const number = (value: string) =>
        value.split(".").reduce((all, part) => all * 256 + Number(part), 0);
    const size = 2 ** (32 - Number(bits ?? 32));
    return Math.floor(number(address) / size) === Math.floor(number(base) / size);
}

const STARLINK = /starlink/i;

/** The lines the router has internet through: a bound DHCP lease, or a static default route. */
export function uplinksOf(replies: RouterReplies): Uplink[] {
    const hints = handHints(replies.routes);
    const commentOf = (port: string) =>
        replies.interfaces.find((one) => one.name === port)?.comment ?? "";
    const defaults = replies.routes.filter(
        (one) =>
            one["dst-address"] === "0.0.0.0/0" &&
            !yes(one.disabled) &&
            (one["routing-table"] ?? "main") === "main"
    );
    const out: Uplink[] = [];
    const taken = new Set<string>();
    const build = (
        port: string,
        addressing: Uplink["addressing"],
        gateway: string,
        address: string | null,
        note: string
    ) => {
        const hint = hints.get(port);
        // Two lines can share a gateway address: the route's port tells them apart.
        const active = defaults.some((route) => {
            if (!yes(route.active)) return false;
            const line = lineOf(route);
            return line.port ? line.port === port : line.address === gateway;
        });
        out.push({
            interface: port,
            addressing,
            gateway,
            address,
            active,
            backup:
                behindCarrierNat(address) ||
                starlinkGateways(new Map([[port, gateway]]), replies.arp ?? [], []).length > 0 ||
                STARLINK.test(`${note} ${commentOf(port)} ${hint?.name ?? ""}`),
            rank: hint?.role === "primary" ? -1 : hint?.role === "failover" ? 1 : 0
        });
        taken.add(port);
    };
    for (const client of replies.clients) {
        const port = client.interface ?? "";
        if (taken.has(port) || !isRosPortName(port) || yes(client.disabled)) continue;
        if (client.status !== "bound" || !IPV4.test(client.gateway ?? "")) continue;
        build(port, "dhcp", client.gateway!, client.address || null, client.comment ?? "");
    }
    for (const route of defaults) {
        if (yes(route.dynamic) || isHandWanRecord(route.comment)) continue;
        if ((route.comment ?? "").startsWith("polaris:")) continue;
        const [gateway = "", bound] = (route.gateway ?? "").split("%");
        if (!IPV4.test(gateway)) continue;
        const address = replies.addresses.find(
            (one) =>
                !yes(one.disabled) &&
                (bound ? one.interface === bound : true) &&
                within(gateway, one.network ? `${one.network}/${one.address?.split("/")[1]}` : "")
        );
        const port = bound ?? address?.interface ?? "";
        if (taken.has(port) || !isRosPortName(port)) continue;
        build(port, "static", gateway, address?.address ?? null, route.comment ?? "");
    }
    return out;
}

function pick(taken: ReadonlySet<string>): string {
    return DEFAULT_PROBES.find((probe) => !taken.has(probe)) ?? "";
}

/** A line's id from its port: lowercase letters and digits, at most 12, unique in `ids`. */
function idOf(port: string, ids: ReadonlySet<string>): string {
    const base = port.toLowerCase().replace(/[^a-z0-9]/g, "").slice(0, 10) || "line";
    let id = base;
    for (let at = 2; ids.has(id); at += 1) id = `${base}${at}`;
    return id;
}

/**
 * The plan for these uplinks: the operator's own order first when the hand-made
 * records give one, then wired lines before backup ones, the line carrying the
 * internet now first among equals, then by port. Lines already in `kept` keep
 * their id and probe, and go ahead of a new line of the same kind.
 */
export function autoPlan(
    uplinks: readonly Uplink[],
    dns: ReadonlySet<string> = new Set(),
    kept: WanPlan = EMPTY_WAN_PLAN
): WanPlan | null {
    if (uplinks.length < 2) return null;
    const known = new Map(kept.lines.map((line, at) => [line.interface, { line, at }]));
    const ordered = [...uplinks].sort(
        (a, b) =>
            a.rank - b.rank ||
            Number(a.backup) - Number(b.backup) ||
            (known.get(a.interface)?.at ?? Infinity) - (known.get(b.interface)?.at ?? Infinity) ||
            Number(b.active) - Number(a.active) ||
            a.interface.localeCompare(b.interface, "en", { numeric: true })
    );
    const ids = new Set<string>();
    const probes = new Set<string>(dns);
    for (const one of ordered) {
        const line = known.get(one.interface)?.line;
        if (line) probes.add(line.probe);
    }
    const lines: RouterWanLine[] = ordered.map((one) => {
        const line = known.get(one.interface)?.line;
        const id = line && !ids.has(line.id) ? line.id : idOf(one.interface, ids);
        ids.add(id);
        const probe = line?.probe ?? pick(probes);
        probes.add(probe);
        return {
            id,
            name: line?.name ?? (one.backup ? "Starlink" : one.interface),
            interface: one.interface,
            addressing: one.addressing,
            gateway: one.addressing === "static" ? one.gateway : null,
            probe,
            weight: 1,
            distance: null,
            clampMss: false,
            peerDns: null,
            pppoe: null,
            ipv6: line?.ipv6 ?? false
        };
    });
    if (lines.some((line) => line.probe === "")) return null;
    // Ports opened stay open, except on a line that is no longer there.
    const forwards = kept.forwards.filter((one) => one.wan === null || ids.has(one.wan));
    const plan = wanPlanSchema.safeParse({
        mode: "failover",
        lines,
        forwards,
        hairpin: kept.hairpin
    });
    return plan.success ? plan.data : null;
}

/** What Polaris remembers of who made a router's saved plan. */
export type PlanMaker = { readonly by: "user" } | { readonly by: "auto" };

export function parsePlanMaker(raw: string | null | undefined): PlanMaker | null {
    if (!raw) return null;
    try {
        const value = JSON.parse(raw) as { by?: unknown };
        return value.by === "user" || value.by === "auto" ? { by: value.by } : null;
    } catch {
        return null;
    }
}

/**
 * Whether Polaris makes (or remakes) the plan: when none is saved and nobody has
 * ever saved one, or when the saved plan is its own and an uplink appeared that
 * it does not cover. An uplink that went away changes nothing: a line that is
 * unplugged for a while is what failover is for.
 */
export function wantsAutoPlan(
    saved: WanPlan,
    maker: PlanMaker | null,
    uplinks: readonly Uplink[]
): boolean {
    if (uplinks.length < 2) return false;
    if (saved.lines.length === 0) return maker === null;
    if (maker?.by !== "auto") return false;
    const covered = new Set(saved.lines.map((line) => line.interface));
    return uplinks.some((one) => !covered.has(one.interface));
}
