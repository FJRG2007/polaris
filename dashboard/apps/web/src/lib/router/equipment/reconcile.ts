/**
 * Bringing a RouterOS router to a desired state, and the script that undoes it.
 *
 * Everything Polaris adds carries a comment `polaris:<key>`, which is how it
 * tells its own records from the operator's and finds them again. A desired
 * state is a list of records per menu; the difference with what the router
 * holds is a list of adds, sets and removes. Records that are not Polaris's
 * (the bridge itself, a port's PVID, the DNS service) are only ever set, and
 * only the fields named.
 *
 * Every change is paired with its inverse, written as a RouterOS script and
 * started on the router before the change, behind a delay: if Polaris cannot
 * reach the router afterwards to cancel it, the router puts itself back. Pure.
 */

import type { RosRecord } from "./routeros";

export const OWNED_PREFIX = "polaris:";
/** How long a change has to be confirmed before the router undoes it. */
export const ROLLBACK_SECONDS = 120;

/** A record Polaris owns: found again by its key. */
export interface OwnedRecord {
    readonly menu: string;
    readonly key: string;
    readonly fields: Readonly<Record<string, string>>;
}

/** A field set on a record that is not Polaris's, found by a natural key. */
export interface ForeignSet {
    readonly menu: string;
    /** The field that names the record, as `name` for a bridge; null for a menu that
     *  is one record, as `/ip/dns`. */
    readonly by: string | null;
    readonly value: string;
    readonly fields: Readonly<Record<string, string>>;
    /** What `fields` go back to once no plan needs them: the router's own defaults. */
    readonly release?: Readonly<Record<string, string>>;
}

export interface DesiredState {
    /** Menus whose Polaris records are reconciled, even when none is desired. */
    readonly menus: readonly string[];
    readonly owned: readonly OwnedRecord[];
    readonly foreign: readonly ForeignSet[];
    /** Menus where order matters: every Polaris record is placed before the operator's. */
    readonly ordered: readonly string[];
    /** The fields Polaris writes in each menu: all that is written back when undoing a remove. */
    readonly writable: Readonly<Record<string, readonly string[]>>;
}

export type Op =
    | {
          readonly kind: "add";
          readonly menu: string;
          readonly key: string;
          readonly fields: RosRecord;
          readonly placeBefore?: string;
      }
    | {
          readonly kind: "set";
          readonly menu: string;
          readonly id: string;
          readonly fields: RosRecord;
          readonly before: RosRecord;
          readonly selector: string;
      }
    | {
          readonly kind: "remove";
          readonly menu: string;
          readonly id: string;
          readonly before: RosRecord;
          /** The record as it would be added back: only fields that can be written. */
          readonly restore: RosRecord;
          readonly placeBefore?: string;
      };

export type CurrentState = ReadonlyMap<string, readonly RosRecord[]>;

export function ownedKey(record: RosRecord): string | null {
    const comment = record.comment ?? "";
    return comment.startsWith(OWNED_PREFIX) ? comment.slice(OWNED_PREFIX.length) : null;
}

/** RouterOS reads `yes`/`true` and `no`/`false` alike; compare them as one. A
 *  field it leaves out of a reply is empty, which is what an empty wanted value is. */
function same(current: string | undefined, wanted: string): boolean {
    const fold = (value: string) =>
        value === "yes" ? "true" : value === "no" ? "false" : value.replace(/\s/g, "");
    if (current === undefined) return wanted === "";
    return fold(current) === fold(wanted);
}

const WEEK = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];

/**
 * A firewall `time` in one form: RouterOS prints the days in its own order and
 * leaves them out when all seven are named, so `22:00:00-06:00:00,mon,tue` and the
 * same with the days shuffled are the one rule. Anything else is left as written.
 */
export function normalizeTime(value: string | undefined): string {
    const found = /^(\d\d:\d\d(?::\d\d)?)-(\d\d:\d\d(?::\d\d)?)(?:,(.*))?$/.exec((value ?? "").replace(/\s/g, "").toLowerCase());
    if (!found) return (value ?? "").replace(/\s/g, "").toLowerCase();
    const full = (clock: string) => (clock.length === 5 ? `${clock}:00` : clock);
    const days = new Set((found[3] ?? "").split(",").filter(Boolean));
    const range = `${full(found[1]!)}-${full(found[2]!)}`;
    return days.size === 0 || days.size === 7
        ? range
        : `${range},${WEEK.filter((day) => days.has(day)).join(",")}`;
}

function differs(current: RosRecord, wanted: Readonly<Record<string, string>>): boolean {
    return Object.entries(wanted).some(([field, value]) =>
        field === "time"
            ? normalizeTime(current[field]) !== normalizeTime(value)
            : !same(current[field], value)
    );
}

/** The changes that bring `current` to `desired`, in the order they can be applied. */
export function diff(desired: DesiredState, current: CurrentState): Op[] {
    const adds: Op[] = [];
    const sets: Op[] = [];
    const removes: Op[] = [];
    for (const menu of desired.menus) {
        const records = current.get(menu) ?? [];
        const ours = records.filter((one) => ownedKey(one) !== null);
        const wanted = desired.owned.filter((one) => one.menu === menu);
        if (desired.ordered.includes(menu)) {
            // Rules are compared as a sequence: any difference replaces all of ours, so
            // their order among themselves and ahead of the operator's always holds.
            const same =
                ours.length === wanted.length &&
                wanted.every(
                    (one, index) =>
                        ownedKey(ours[index]!) === one.key && !differs(ours[index]!, one.fields)
                );
            if (same) continue;
            const first = records.find((one) => ownedKey(one) === null && one.dynamic !== "true");
            const anchor = first?.[".id"] ? { placeBefore: first[".id"] } : {};
            for (const one of ours) removes.push({ ...removal(desired, menu, one), ...anchor });
            for (const one of wanted)
                adds.push({
                    kind: "add",
                    menu,
                    key: one.key,
                    fields: { ...one.fields, comment: `${OWNED_PREFIX}${one.key}` },
                    ...anchor
                });
            continue;
        }
        for (const one of wanted) {
            const found = ours.find((record) => ownedKey(record) === one.key);
            if (!found)
                adds.push({
                    kind: "add",
                    menu,
                    key: one.key,
                    fields: { ...one.fields, comment: `${OWNED_PREFIX}${one.key}` }
                });
            else if (differs(found, one.fields))
                sets.push({
                    kind: "set",
                    menu,
                    id: found[".id"]!,
                    fields: one.fields,
                    before: found,
                    selector: `comment=${quote(`${OWNED_PREFIX}${one.key}`)}`
                });
        }
        for (const one of ours)
            if (!wanted.some((record) => record.key === ownedKey(one)))
                removes.push(removal(desired, menu, one));
    }
    for (const set of desired.foreign) {
        const records = current.get(set.menu) ?? [];
        const by = set.by;
        const found = by === null ? records[0] : records.find((one) => one[by] === set.value);
        if (!found || !differs(found, set.fields)) continue;
        if (by !== null && !found[".id"]) continue;
        sets.push({
            kind: "set",
            menu: set.menu,
            id: by === null ? "" : found[".id"]!,
            fields: set.fields,
            before: found,
            selector: by === null ? "" : `${by}=${quote(set.value)}`
        });
    }
    // Removes first frees names and addresses the adds reuse; foreign sets last, so a
    // bridge starts filtering only once every VLAN it needs exists.
    // Removes go newest menu first, so nothing is left pointing at a removed interface.
    return [...removes.reverse(), ...adds, ...sets];
}

function removal(desired: DesiredState, menu: string, record: RosRecord): Op {
    const writable = desired.writable[menu];
    const restore = Object.fromEntries(
        Object.entries(record).filter(([field]) =>
            writable
                ? writable.includes(field) || ALWAYS_WRITABLE.has(field)
                : !READ_ONLY.has(field)
        )
    );
    return { kind: "remove", menu, id: record[".id"]!, before: record, restore };
}

/** A foreign set the previous plans made that the next ones no longer do, as its release. */
export function released(previous: DesiredState, next: DesiredState): ForeignSet[] {
    const same = (a: ForeignSet, b: ForeignSet) =>
        a.menu === b.menu && a.by === b.by && a.value === b.value;
    return previous.foreign
        .filter((one) => one.release && !next.foreign.some((other) => same(one, other)))
        .filter((one, index, all) => all.findIndex((other) => same(one, other)) === index)
        .map((one) => ({ menu: one.menu, by: one.by, value: one.value, fields: one.release! }));
}

/** A value as a RouterOS script string: quoted, with its specials escaped. */
export function quote(value: string): string {
    return `"${value.replace(/[\\"$?]/g, (char) => `\\${char}`)}"`;
}

/** `/ip/firewall/filter` as a script writes it: `/ip firewall filter`. */
function scriptMenu(menu: string): string {
    const [first, ...rest] = menu.slice(1).split("/");
    return `/${first}${rest.length ? ` ${rest.join(" ")}` : ""}`;
}

/** The fields of `/ip/firewall/filter` both the networks and the internet lines write. */
export const FILTER_WRITABLE: readonly string[] = [
    "chain",
    "in-interface",
    "in-interface-list",
    "out-interface",
    "out-interface-list",
    "protocol",
    "dst-port",
    "dst-address",
    "connection-state",
    "connection-mark",
    "action"
];

/** Fields every record takes, written back whatever the menu. */
const ALWAYS_WRITABLE = new Set(["comment", "disabled"]);

/** Fields a reply carries that cannot be written back, for a menu that names none. */
const READ_ONLY = new Set([
    ".id",
    ".nextid",
    "dynamic",
    "invalid",
    "running",
    "bytes",
    "packets",
    "actual-interface",
    "network",
    "mac-address",
    "l2mtu",
    "inactive",
    "active",
    "slave",
    "status",
    "leases",
    "current-tagged",
    "current-untagged",
    "debug-info",
    "hw-offload",
    "point-to-point",
    "inherited"
]);

function assignments(fields: RosRecord): string {
    return Object.entries(fields)
        .filter(([field]) => !READ_ONLY.has(field))
        .map(([field, value]) => `${field}=${quote(value)}`)
        .join(" ");
}

/** The script that undoes `ops`, newest change first. */
export function inverseScript(ops: readonly Op[]): string {
    const lines: string[] = [];
    for (const op of [...ops].reverse()) {
        const menu = scriptMenu(op.menu);
        if (op.kind === "add") {
            lines.push(`${menu} remove [find comment=${quote(`${OWNED_PREFIX}${op.key}`)}]`);
        } else if (op.kind === "remove") {
            const key = ownedKey(op.before) ?? "";
            const add = `${menu} add ${assignments(op.restore)}`;
            const placed = op.placeBefore
                ? `:do { ${add} place-before=${op.placeBefore} } on-error={ ${add} }`
                : add;
            lines.push(
                `:if ([:len [${menu} find comment=${quote(`${OWNED_PREFIX}${key}`)}]] = 0) do={ ${placed} }`
            );
        } else {
            const before = Object.fromEntries(
                Object.keys(op.fields).map((field) => [field, op.before[field] ?? ""])
            );
            const target = op.selector ? ` [find ${op.selector}]` : "";
            lines.push(`${menu} set${target} ${assignments(before)}`);
        }
    }
    return lines
        .map((line) => `:do { ${line} } on-error={ :log error "polaris: an undo step failed" }`)
        .join("\n");
}

/** The job started before a change: waits, then undoes it unless canceled first. */
export function rollbackJob(ops: readonly Op[], seconds = ROLLBACK_SECONDS): string {
    return `:delay ${seconds}s\n:log warning "polaris: change not confirmed, undoing it"\n${inverseScript(ops)}`;
}

/** The menus a desired state reads before it is compared. */
export function menusOf(desired: DesiredState): string[] {
    return [...new Set([...desired.menus, ...desired.foreign.map((one) => one.menu)])];
}
