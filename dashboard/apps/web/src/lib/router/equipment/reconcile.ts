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
import { normalizeTime } from "./firewall-time";

export const OWNED_PREFIX = "polaris:";
/** How long a change has to be confirmed before the router undoes it. */
export const ROLLBACK_SECONDS = 120;
/** The most changes made under one such window, when the change can be made in steps. */
export const BATCH_OPS = 100;

/** A record Polaris owns: found again by its key. */
export interface OwnedRecord {
    readonly menu: string;
    readonly key: string;
    readonly fields: Readonly<Record<string, string>>;
    /**
     * Fields written only when the record is added, never compared: a secret the router
     * does not read back, or an address it computes (an IPv6 address taken from a pool).
     */
    readonly onAdd?: Readonly<Record<string, string>>;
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
    /**
     * Menus where every record of this state's stands ahead of everything else in the
     * menu (the operator's, and another state's under `scope`) but their order among
     * themselves means nothing: only the records that differ are written.
     */
    readonly ahead?: readonly string[];
    /**
     * Menus whose new records are added before the old ones are removed, so a
     * route that is replaced never leaves the router without one in between.
     */
    readonly addFirst?: readonly string[];
    /**
     * Menus of entries the other menus' records match against. Naming them makes the
     * change one that can be applied a batch at a time (`inBatches`).
     */
    readonly lists?: readonly string[];
    /**
     * Per menu, the key prefix of the records that are this state's, for a menu two
     * kinds of Polaris record share (the WAN's address lists, a device's): neither
     * one's apply empties the menu of the other's.
     */
    readonly scope?: Readonly<Record<string, string>>;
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

/**
 * Menus whose records have no `comment` property (RouterOS answers 400 "unknown
 * parameter comment"), so Polaris's own are recognized by a name prefix instead:
 * the record named `<prefix><id>` is the one with key `<keyPrefix><id>`.
 */
/** Keys of the DNS screen's own rules (forced DNS): no plan reconciles them. */
const DNS_SCREEN_KEYS = "dns-";
/** Keys of the rules a recommendation added: no plan reconciles them either. */
const RECOMMENDATION_KEYS = "rec-";

export const COMMENTLESS: Readonly<Record<string, { namePrefix: string; keyPrefix: string }>> = {
    "/ip/hotspot/profile": { namePrefix: "polaris-", keyPrefix: "hs:" },
    "/ip/hotspot": { namePrefix: "polaris-", keyPrefix: "hs:" }
};

/** The key of a record Polaris owns in `menu`, by comment or, for a comment-less menu, by name. */
export function ownedKeyIn(menu: string, record: RosRecord): string | null {
    const named = COMMENTLESS[menu];
    if (!named) return ownedKey(record);
    const name = record.name ?? "";
    return name.startsWith(named.namePrefix)
        ? `${named.keyPrefix}${name.slice(named.namePrefix.length)}`
        : null;
}

/** What an add carries to mark the record as Polaris's: nothing in a comment-less menu. */
function mark(menu: string, key: string): Record<string, string> {
    return COMMENTLESS[menu] ? {} : { comment: `${OWNED_PREFIX}${key}` };
}

/** The `find` condition (or set selector) that picks Polaris's record `key` in `menu`. */
function pick(menu: string, key: string): string {
    const named = COMMENTLESS[menu];
    if (named && key.startsWith(named.keyPrefix))
        return `name=${quote(`${named.namePrefix}${key.slice(named.keyPrefix.length)}`)}`;
    return `comment=${quote(`${OWNED_PREFIX}${key}`)}`;
}

/** RouterOS reads `yes`/`true` and `no`/`false` alike; compare them as one. A
 *  field it leaves out of a reply is empty, which is what an empty wanted value is. */
function same(current: string | undefined, wanted: string): boolean {
    const fold = (value: string) =>
        value === "yes" ? "true" : value === "no" ? "false" : value.replace(/\s/g, "");
    if (current === undefined) return wanted === "";
    return fold(current) === fold(wanted);
}

export { normalizeTime };

function differs(current: RosRecord, wanted: Readonly<Record<string, string>>): boolean {
    return Object.entries(wanted).some(([field, value]) =>
        field === "time"
            ? normalizeTime(current[field]) !== normalizeTime(value)
            : !same(current[field], value)
    );
}

/** A field Polaris writes that the record holds and the wanted one leaves out. */
function holdsMore(
    current: RosRecord,
    wanted: Readonly<Record<string, string>>,
    writable: readonly string[]
): boolean {
    return writable.some((field) => wanted[field] === undefined && (current[field] ?? "") !== "");
}

/** The changes that bring `current` to `desired`, in the order they can be applied. */
export function diff(desired: DesiredState, current: CurrentState): Op[] {
    const adds: Op[] = [];
    const early: Op[] = [];
    const sets: Op[] = [];
    const returns: Op[] = [];
    const removes: Op[] = [];
    for (const menu of desired.menus) {
        // RouterOS makes dynamic entries itself and refuses to change or remove them.
        const records = (current.get(menu) ?? []).filter((one) => one.dynamic !== "true");
        const ours = records.filter((one) => {
            const key = ownedKeyIn(menu, one);
            const prefix = desired.scope?.[menu];
            if (key === null || key.startsWith(DNS_SCREEN_KEYS)) return false;
            if (key.startsWith(RECOMMENDATION_KEYS)) return false;
            return prefix === undefined || key.startsWith(prefix);
        });
        const wanted = desired.owned.filter((one) => one.menu === menu);
        if (desired.ordered.includes(menu)) {
            // Rules are compared as a sequence: any difference replaces all of ours, so
            // their order among themselves and ahead of the operator's always holds.
            const same =
                ours.length === wanted.length &&
                wanted.every(
                    (one, index) =>
                        ownedKeyIn(menu, ours[index]!) === one.key && !differs(ours[index]!, one.fields)
                );
            if (same) continue;
            const first = records.find((one) => ownedKeyIn(menu, one) === null);
            const anchor = first?.[".id"] ? { placeBefore: first[".id"] } : {};
            for (const one of ours) removes.push({ ...removal(desired, menu, one), ...anchor });
            for (const one of wanted)
                adds.push({
                    kind: "add",
                    menu,
                    key: one.key,
                    fields: { ...one.fields, ...one.onAdd, ...mark(menu, one.key) },
                    ...anchor
                });
            continue;
        }
        const byKey = new Map<string, RosRecord>();
        for (const record of ours) {
            const key = ownedKeyIn(menu, record)!;
            if (!byKey.has(key)) byKey.set(key, record);
        }
        if (desired.ahead?.includes(menu)) {
            const mine = new Set(ours);
            const first = records.findIndex((one) => !mine.has(one));
            const anchorId = records[first]?.[".id"];
            const anchor = anchorId ? { placeBefore: anchorId } : {};
            const standing = new Set(first === -1 ? records : records.slice(0, first));
            const kept = new Set<RosRecord>();
            for (const one of wanted) {
                const found = byKey.get(one.key);
                if (
                    found &&
                    standing.has(found) &&
                    !differs(found, one.fields) &&
                    !holdsMore(found, one.fields, desired.writable[menu] ?? [])
                ) {
                    kept.add(found);
                    continue;
                }
                adds.push({
                    kind: "add",
                    menu,
                    key: one.key,
                    fields: { ...one.fields, ...one.onAdd, ...mark(menu, one.key) },
                    ...anchor
                });
            }
            for (const one of ours)
                if (!kept.has(one)) removes.push({ ...removal(desired, menu, one), ...anchor });
            continue;
        }
        const wantedKeys = new Set(wanted.map((one) => one.key));
        const added = desired.addFirst?.includes(menu) ? early : adds;
        for (const one of wanted) {
            const found = byKey.get(one.key);
            if (!found)
                added.push({
                    kind: "add",
                    menu,
                    key: one.key,
                    fields: { ...one.fields, ...one.onAdd, ...mark(menu, one.key) }
                });
            else if (differs(found, one.fields))
                // A line given its own default route back gets it before Polaris's is removed.
                (one.fields["add-default-route"] === "yes" ? returns : sets).push({
                    kind: "set",
                    menu,
                    id: found[".id"]!,
                    fields: one.fields,
                    before: found,
                    selector: pick(menu, one.key)
                });
        }
        for (const one of ours)
            if (!wantedKeys.has(ownedKeyIn(menu, one)!)) removes.push(removal(desired, menu, one));
    }
    for (const set of desired.foreign) {
        const records = current.get(set.menu) ?? [];
        const by = set.by;
        const found = by === null ? records[0] : records.find((one) => one[by] === set.value);
        if (!found || !differs(found, set.fields)) continue;
        if (by !== null && !found[".id"]) continue;
        (set.fields["add-default-route"] === "yes" ? returns : sets).push({
            kind: "set",
            menu: set.menu,
            id: by === null ? "" : found[".id"]!,
            fields: set.fields,
            before: found,
            selector: by === null ? "" : `${by}=${quote(set.value)}`
        });
    }
    // A line given its own default route back gets it before Polaris's is removed, so
    // the router is not left without one in between.
    // Removes first frees names and addresses the adds reuse; foreign sets last, so a
    // bridge starts filtering only once every VLAN it needs exists.
    // Removes go newest menu first, so nothing is left pointing at a removed interface.
    return [...returns, ...early, ...removes.reverse(), ...adds, ...sets];
}

/**
 * `ops` in batches that each fit one undo window, so that stopping after any of them
 * leaves nothing looser than before: entries are added to a list ahead of the rules
 * that match it and taken out behind them, and a record being replaced is removed and
 * added back in the same batch.
 */
export function inBatches(ops: readonly Op[], lists: readonly string[], size = BATCH_OPS): Op[][] {
    const identity = (op: Op) => {
        const fields = op.kind === "remove" ? op.before : op.fields;
        if (lists.includes(op.menu)) return `${op.menu} ${fields.list} ${fields.address}`;
        return `${op.menu} ${op.kind === "add" ? op.key : ownedKeyIn(op.menu, op.before)}`;
    };
    const adds = new Map<string, Op>();
    for (const op of ops) if (op.kind === "add") adds.set(identity(op), op);
    const twins = new Map<Op, Op>();
    const paired = new Set<Op>();
    for (const op of ops) {
        const twin = op.kind === "remove" ? adds.get(identity(op)) : undefined;
        if (!twin || paired.has(twin)) continue;
        twins.set(op, twin);
        paired.add(twin);
    }
    const entries: Op[][] = [];
    const rules: Op[][] = [];
    const leftovers: Op[][] = [];
    for (const op of ops) {
        if (paired.has(op)) continue;
        const twin = twins.get(op);
        const step = twin ? [op, twin] : [op];
        if (!lists.includes(op.menu)) rules.push(step);
        else if (op.kind === "remove" && !twin) leftovers.push(step);
        else entries.push(step);
    }
    const batches: Op[][] = [];
    for (const step of [...entries, ...rules, ...leftovers]) {
        const last = batches.at(-1);
        if (last && last.length + step.length <= size) last.push(...step);
        else batches.push([...step]);
    }
    return batches;
}

/**
 * `ops` cut in order into steps of at most `size`, each made under an undo window of
 * its own, so a change of any size fits the time a window allows. Order is kept, so
 * what a record needs (an interface before its address, the bridge filtering last)
 * is made before it and stopping after any step leaves a working router.
 */
export function inSteps(ops: readonly Op[], size = BATCH_OPS): Op[][] {
    const steps: Op[][] = [];
    for (let at = 0; at < ops.length; at += size) steps.push(ops.slice(at, at + size));
    return steps;
}

/** The steps `desired`'s changes are made in: lists matched by rules keep their own order. */
export function batchesOf(ops: readonly Op[], desired: Pick<DesiredState, "lists">): Op[][] {
    return desired.lists ? inBatches(ops, desired.lists) : inSteps(ops);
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
    "time",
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
            lines.push(`${menu} remove [find ${pick(op.menu, op.key)}]`);
        } else if (op.kind === "remove") {
            const key = ownedKeyIn(op.menu, op.before) ?? "";
            const add = `${menu} add ${assignments(op.restore)}`;
            const placed = op.placeBefore
                ? `:do { ${add} place-before=${op.placeBefore} } on-error={ ${add} }`
                : add;
            lines.push(
                `:if ([:len [${menu} find ${pick(op.menu, key)}]] = 0) do={ ${placed} }`
            );
        } else {
            // A password is never read back: putting "" there would blank the real one.
            const before = Object.fromEntries(
                Object.keys(op.fields)
                    .filter((field) => field !== "password")
                    .map((field) => [field, op.before[field] ?? ""])
            );
            if (Object.keys(before).length === 0) continue;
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
