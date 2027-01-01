/**
 * Which rows of an account are on the same physical device, and what that
 * device is, worked out from proof alone.
 *
 * Two rows share a device only when they carry the same proof: the same
 * browser mark (an HMAC of the random HttpOnly cookie one browser profile
 * holds), the same machine mark or device key (what Polaris Desktop, the
 * command line, the deck and a paired extension prove about the computer), or
 * the same phone key (a key the phone app signed a challenge with). How alike
 * two rows look - the same system, browser, name or address - never joins
 * anything: a family with two identical laptops behind one router has two
 * devices, and "Sign out this device" must reach exactly one of them.
 *
 * Pure: the registry (`./device-registry`) reads the rows and the proofs
 * already on record and writes back what this decides.
 */

/** What proves a row is on a device. The row kinds name a row with no proof,
 *  which is a device by itself and joins nothing. */
export const PROOF_KINDS = [
    "browser",
    "machine",
    "key",
    "phone",
    "session",
    "cli",
    "extension",
    "client"
] as const;
export type ProofKind = (typeof PROOF_KINDS)[number];

/** The proofs that can join two rows; the rest only name one. */
const JOINING: ReadonlySet<ProofKind> = new Set(["browser", "machine", "key", "phone"]);

export interface Proof {
    readonly kind: ProofKind;
    readonly value: string;
}

/** Which app a row is, as the device's list of apps names it. */
export type DeviceApp =
    | "browser"
    | "desktop"
    | "phone"
    | "extension"
    | "client"
    | "cli"
    | "streamdeck"
    | "tv"
    | "terminal"
    | "watch"
    | "vscode";

/** One signed-in row, as far as the device it is on is concerned. */
export interface DeviceRowFacts {
    readonly kind: "session" | "cli" | "extension" | "client";
    readonly id: string;
    readonly browserMark?: string | null;
    readonly machineMark?: string | null;
    readonly deviceKey?: string | null;
    readonly phoneKey?: string | null;
    readonly app: DeviceApp;
    readonly appVersion?: string | null;
    readonly os?: string | null;
    /** The system's own version string, from a native client only ("Windows 11 Pro"). */
    readonly osVersion?: string | null;
    readonly browser?: string | null;
    /** The computer's name, from a native client only. */
    readonly hostname?: string | null;
    readonly ip?: string | null;
    readonly country?: string | null;
    /** When the row was signed in, which is when its address was first seen. */
    readonly since?: Date | null;
    readonly lastSeenAt: Date;
}

export function proofKey(proof: Proof): string {
    return `${proof.kind}:${proof.value}`;
}

/** Every proof a row carries; a row with none is named by its own id. */
export function rowProofs(row: DeviceRowFacts): Proof[] {
    const proofs: Proof[] = [];
    if (row.browserMark) proofs.push({ kind: "browser", value: row.browserMark });
    if (row.machineMark) proofs.push({ kind: "machine", value: row.machineMark });
    if (row.deviceKey) proofs.push({ kind: "key", value: row.deviceKey });
    if (row.phoneKey) proofs.push({ kind: "phone", value: row.phoneKey });
    if (proofs.length === 0) proofs.push({ kind: row.kind, value: row.id });
    return proofs;
}

export interface DeviceComponent {
    readonly rows: DeviceRowFacts[];
    readonly proofs: Proof[];
    /** The devices on record that any of its proofs already names, oldest
     *  first. More than one means the proof just showed them to be one device. */
    readonly known: string[];
}

/**
 * The rows gathered into devices: rows sharing a joining proof, and rows whose
 * proofs name the same device on record, are one device. `known` maps a proof
 * key to the device it is recorded against; `order` puts device ids oldest
 * first (uuid v7 ids sort by creation, so the default is plain string order).
 */
export function unionDevices(
    rows: readonly DeviceRowFacts[],
    known: ReadonlyMap<string, string>,
    order: (a: string, b: string) => number = (a, b) => a.localeCompare(b)
): DeviceComponent[] {
    const parent = rows.map((_, index) => index);
    const root = (index: number): number => {
        let at = index;
        while (parent[at] !== at) at = parent[at] = parent[parent[at]!]!;
        return at;
    };
    const join = (a: number, b: number) => {
        const [ra, rb] = [root(a), root(b)];
        if (ra !== rb) parent[Math.max(ra, rb)] = Math.min(ra, rb);
    };
    const firstBy = new Map<string, number>();
    const proofsOf = rows.map(rowProofs);
    proofsOf.forEach((proofs, at) => {
        for (const proof of proofs) {
            const claims = [JOINING.has(proof.kind) ? proofKey(proof) : null];
            const recorded = known.get(proofKey(proof));
            if (recorded) claims.push(`device:${recorded}`);
            for (const claim of claims) {
                if (!claim) continue;
                const seen = firstBy.get(claim);
                if (seen === undefined) firstBy.set(claim, at);
                else join(seen, at);
            }
        }
    });
    const byRoot = new Map<number, number[]>();
    rows.forEach((_, at) => {
        const key = root(at);
        byRoot.set(key, [...(byRoot.get(key) ?? []), at]);
    });
    return [...byRoot.values()].map((members) => {
        const proofs = new Map<string, Proof>();
        for (const at of members)
            for (const proof of proofsOf[at]!) proofs.set(proofKey(proof), proof);
        const devices = new Set<string>();
        for (const key of proofs.keys()) {
            const recorded = known.get(key);
            if (recorded) devices.add(recorded);
        }
        return {
            rows: members.map((at) => rows[at]!),
            proofs: [...proofs.values()],
            known: [...devices].sort(order)
        };
    });
}

/** What the list says about a device and is searched and cut by. */
export interface DeviceSummary {
    readonly label: string | null;
    readonly os: string | null;
    readonly osVersion: string | null;
    readonly browsers: string[];
    readonly apps: DeviceApp[];
    readonly countries: string[];
    readonly lastSeenAt: Date;
    /** What the native clients on it reported: each app and its version. */
    readonly appVersions: { app: DeviceApp; version: string }[];
}

/** The parser's word for a system it could not read; never a device's system. */
const UNKNOWN_OS = "Unknown OS"; // i18n-ignore the parser's own word for it

/** The first word of a system or browser - "Windows 11" is Windows. */
export function familyOf(value: string | null | undefined): string | null {
    if (!value || value === UNKNOWN_OS) return null;
    return value.trim().split(/\s+/)[0] ?? null;
}

/**
 * One device described from its rows. A native client's word on the system and
 * the computer's name outranks a browser's, which only says what it was told;
 * the newest row wins among equals.
 */
export function summarizeDevice(rows: readonly DeviceRowFacts[]): DeviceSummary {
    const newest = [...rows].sort((a, b) => b.lastSeenAt.getTime() - a.lastSeenAt.getTime());
    const native = newest.filter(
        (row) => row.app !== "browser" && row.app !== "extension" && row.app !== "client"
    );
    const pick = (read: (row: DeviceRowFacts) => string | null | undefined) =>
        native.map(read).find((value) => value?.trim()) ??
        newest.map(read).find((value) => value?.trim()) ??
        null;
    const unique = <T>(values: (T | null | undefined)[]) => [
        ...new Set(values.filter((value): value is T => !!value))
    ];
    const versions = new Map<string, { app: DeviceApp; version: string }>();
    for (const row of newest) {
        const version = row.appVersion?.trim();
        if (version && !versions.has(row.app)) versions.set(row.app, { app: row.app, version });
    }
    return {
        label: native.map((row) => row.hostname?.trim()).find((value) => value) ?? null,
        os: pick((row) => (row.os && row.os !== UNKNOWN_OS ? row.os : null)),
        osVersion: native.map((row) => row.osVersion?.trim()).find((value) => value) ?? null,
        browsers: unique(newest.map((row) => familyOf(row.browser)?.toLowerCase())),
        apps: unique(newest.map((row) => row.app)),
        countries: unique(newest.map((row) => row.country?.toUpperCase())),
        lastSeenAt: newest[0]?.lastSeenAt ?? new Date(0),
        appVersions: [...versions.values()]
    };
}

/** A set of words as stored for a whole-word cut: " a b ". */
export function wordColumn(words: readonly string[]): string {
    return ` ${words.map((word) => word.toLowerCase().replace(/\s+/g, "-")).join(" ")} `.replace(
        /\s+$/,
        " "
    );
}
