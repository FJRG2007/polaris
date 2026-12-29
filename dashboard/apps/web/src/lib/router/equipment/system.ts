/**
 * The System menu of a RouterOS router, as Polaris shows it: health, identity,
 * clock, users, updates, backups and the log. What the router's replies say,
 * and what the screen may send back, normalized and validated with one schema
 * on both sides. Pure: the calls themselves are in `system-service.ts`.
 */

import { z } from "zod";
import type { RosRecord } from "./routeros";

const NO_CONTROL = /^[^\p{Cc}]*$/u;

function number(value: string | undefined): number | null {
    if (value === undefined || value.trim() === "") return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
}

function yes(value: string | undefined): boolean {
    return value === "true" || value === "yes";
}

const routerIdSchema = z.string().uuid();
const recordIdSchema = z.string().regex(/^\*[0-9A-F]+$/);

/* ------------------------------------------------------------------ health */

export interface SystemHealth {
    readonly board: string;
    readonly version: string;
    readonly architecture: string;
    readonly uptime: string;
    readonly cpuLoad: number | null;
    readonly cpuCount: number | null;
    readonly memoryUsed: number | null;
    readonly memoryTotal: number | null;
    readonly diskUsed: number | null;
    readonly diskTotal: number | null;
    readonly serial: string;
    /** Degrees Celsius, when the board has a sensor. */
    readonly temperature: number | null;
    /** Volts, when the board reports it. */
    readonly voltage: number | null;
}

/**
 * `/system/health` answers a list of `{ name, value, type }` on current builds
 * and one record of `{ temperature, voltage }` on older ones; both are read.
 */
export function healthValues(replies: readonly RosRecord[]): Record<string, number> {
    const found: Record<string, number> = {};
    for (const one of replies) {
        if (one.name !== undefined) {
            const value = number(one.value);
            if (value !== null) found[one.name] = value;
            continue;
        }
        for (const [name, raw] of Object.entries(one)) {
            const value = number(raw);
            if (value !== null && !name.startsWith(".")) found[name] = value;
        }
    }
    return found;
}

export function readHealth(
    resource: RosRecord,
    health: readonly RosRecord[],
    board: RosRecord
): SystemHealth {
    const free = number(resource["free-memory"]);
    const total = number(resource["total-memory"]);
    const diskFree = number(resource["free-hdd-space"]);
    const diskTotal = number(resource["total-hdd-space"]);
    const values = healthValues(health);
    return {
        board: board.model || resource["board-name"] || "",
        version: resource.version ?? "",
        architecture: resource["architecture-name"] ?? "",
        uptime: resource.uptime ?? "",
        cpuLoad: number(resource["cpu-load"]),
        cpuCount: number(resource["cpu-count"]),
        memoryUsed: free !== null && total !== null ? total - free : null,
        memoryTotal: total,
        diskUsed: diskFree !== null && diskTotal !== null ? diskTotal - diskFree : null,
        diskTotal,
        serial: board["serial-number"] ?? "",
        temperature: values.temperature ?? values["cpu-temperature"] ?? null,
        voltage: values.voltage ?? null
    };
}

/* ---------------------------------------------------------------- identity */

export const identitySchema = z.object({
    routerId: routerIdSchema,
    name: z
        .string()
        .trim()
        .regex(/^[A-Za-z0-9][A-Za-z0-9 ._-]{0,62}$/, "badIdentity")
});

/* ------------------------------------------------------------------- clock */

export interface SystemClock {
    readonly timeZone: string;
    readonly date: string;
    readonly time: string;
    readonly ntpEnabled: boolean;
    readonly servers: readonly string[];
}

/** A server name or address, nothing that could carry a path or a port. */
const NTP_HOST = /^(?=.{1,253}$)[A-Za-z0-9]([A-Za-z0-9.:-]{0,251}[A-Za-z0-9])?$/;
const TIME_ZONE = /^[A-Za-z0-9_+/-]{1,64}$/;
export const MAX_NTP_SERVERS = 4;

export const clockSchema = z.object({
    routerId: routerIdSchema,
    timeZone: z.string().trim().regex(TIME_ZONE, "badTimeZone"),
    ntpEnabled: z.boolean(),
    servers: z
        .array(z.string().trim().regex(NTP_HOST, "badServer"))
        .max(MAX_NTP_SERVERS, "badServer")
});

/** RouterOS keeps the servers as one comma-separated string. */
export function serversOf(value: string | undefined): string[] {
    return (value ?? "")
        .split(",")
        .map((one) => one.trim())
        .filter((one) => one !== "");
}

export function readClock(clock: RosRecord, ntp: RosRecord): SystemClock {
    return {
        timeZone: clock["time-zone-name"] ?? "",
        date: clock.date ?? "",
        time: clock.time ?? "",
        ntpEnabled: yes(ntp.enabled),
        servers: serversOf(ntp.servers)
    };
}

/* ------------------------------------------------------------------- users */

export interface SystemUser {
    readonly id: string;
    readonly name: string;
    readonly group: string;
    readonly disabled: boolean;
    readonly comment: string;
    readonly lastLogin: string;
    /** The account Polaris itself signs in with: never removed or demoted here. */
    readonly self: boolean;
}

export interface SystemGroup {
    readonly name: string;
    /** The policies the group grants, as the router lists them. */
    readonly policy: readonly string[];
}

/** A password is never part of what is read: the router does not send one. */
export function readUsers(users: readonly RosRecord[], own: string): SystemUser[] {
    return users
        .filter((one) => one[".id"] && one.name)
        .map((one) => ({
            id: one[".id"]!,
            name: one.name!,
            group: one.group ?? "",
            disabled: yes(one.disabled),
            comment: one.comment ?? "",
            lastLogin: one["last-logged-in"] ?? "",
            self: one.name === own
        }));
}

export function readGroups(groups: readonly RosRecord[]): SystemGroup[] {
    return groups
        .filter((one) => one.name)
        .map((one) => ({
            name: one.name!,
            policy: (one.policy ?? "")
                .split(",")
                .map((policy) => policy.trim())
                .filter((policy) => policy !== "")
        }));
}

const USER_NAME = /^[A-Za-z0-9][A-Za-z0-9._@-]{0,31}$/;
const GROUP_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,31}$/;
export const MIN_PASSWORD = 8;
const PASSWORD = z
    .string()
    .min(MIN_PASSWORD, "shortPassword")
    .max(128, "badPassword")
    .regex(NO_CONTROL, "badPassword");

function plain(value: string): string {
    return value
        .normalize("NFKD")
        .replace(/\p{M}/gu, "")
        .toLowerCase()
        .replace(/[^\p{L}\p{N}]/gu, "");
}

/** The password repeats the account name (or is made of it), in any casing or punctuation. */
export function passwordEchoesName(password: string, name: string): boolean {
    const word = plain(name);
    const secret = plain(password);
    return word.length >= 3 && secret.includes(word);
}

export const addUserSchema = z
    .object({
        routerId: routerIdSchema,
        name: z.string().trim().regex(USER_NAME, "badUserName"),
        password: PASSWORD,
        group: z.string().trim().regex(GROUP_NAME, "badGroup")
    })
    .refine((one) => !passwordEchoesName(one.password, one.name), {
        path: ["password"],
        message: "passwordIsName"
    });

export const userPasswordSchema = z.object({
    routerId: routerIdSchema,
    id: recordIdSchema,
    password: PASSWORD
});

export const userGroupSchema = z.object({
    routerId: routerIdSchema,
    id: recordIdSchema,
    group: z.string().trim().regex(GROUP_NAME, "badGroup")
});

export const userRemoveSchema = z.object({ routerId: routerIdSchema, id: recordIdSchema });

export type UserRefusal = "self" | "missing";

/**
 * Whether the account may be removed, moved to another group or have its password
 * changed here. The one Polaris signs in with keeps its place: removing it or
 * moving it could cut Polaris off, and a new password would leave the stored one
 * wrong.
 */
export function userChange(
    users: readonly SystemUser[],
    id: string
): { ok: true; user: SystemUser } | { ok: false; refusal: UserRefusal } {
    const user = users.find((one) => one.id === id);
    if (!user) return { ok: false, refusal: "missing" };
    if (user.self) return { ok: false, refusal: "self" };
    return { ok: true, user };
}

/* ---------------------------------------------------------------- packages */

export interface SystemUpdate {
    readonly channel: string;
    readonly installed: string;
    readonly latest: string;
    /** The router's own sentence: `System is already up to date`. */
    readonly status: string;
    readonly available: boolean;
    readonly firmware: {
        readonly current: string;
        readonly upgrade: string;
        readonly available: boolean;
        /** Only a RouterBOARD has firmware; a CHR or x86 box does not. */
        readonly supported: boolean;
    };
}

/** Dotted RouterOS versions (`7.16.2`, `7.17rc1`) compared by their numbers. */
export function versionNewer(candidate: string, installed: string): boolean {
    const parts = (value: string) =>
        (/^\d+(\.\d+)*/.exec(value.trim())?.[0] ?? "").split(".").map(Number);
    const a = parts(candidate);
    const b = parts(installed);
    if (a[0] === undefined || Number.isNaN(a[0])) return false;
    for (let at = 0; at < Math.max(a.length, b.length); at += 1) {
        const left = a[at] ?? 0;
        const right = b[at] ?? 0;
        if (left !== right) return left > right;
    }
    return false;
}

export function readUpdate(update: RosRecord, board: RosRecord): SystemUpdate {
    const installed = update["installed-version"] ?? "";
    const latest = update["latest-version"] ?? "";
    const current = board["current-firmware"] ?? "";
    const upgrade = board["upgrade-firmware"] ?? "";
    return {
        channel: update.channel ?? "",
        installed,
        latest,
        status: update.status ?? "",
        available: latest !== "" && versionNewer(latest, installed),
        firmware: {
            current,
            upgrade,
            available: upgrade !== "" && current !== "" && versionNewer(upgrade, current),
            supported: yes(board.routerboard)
        }
    };
}

/* ----------------------------------------------------------------- backups */

export const BACKUP_PREFIX = "polaris-backup-";
export const BACKUP_KINDS = ["backup", "export"] as const;
export type BackupKind = (typeof BACKUP_KINDS)[number];
const EXTENSION: Record<BackupKind, string> = { backup: ".backup", export: ".rsc" };

/** The file name stem for a backup taken at `now`, in UTC: sortable, no spaces. */
export function backupStem(now: Date): string {
    const stamp = now
        .toISOString()
        .replace(/\.\d+Z$/, "")
        .replace(/[-:]/g, "")
        .replace("T", "-");
    return `${BACKUP_PREFIX}${stamp}`;
}

export function backupFileName(stem: string, kind: BackupKind): string {
    return `${stem}${EXTENSION[kind]}`;
}

export interface BackupFile {
    readonly name: string;
    readonly kind: BackupKind;
    readonly size: number;
    /** The router's own creation time, as it prints it. */
    readonly created: string;
}

const BACKUP_NAME = /^polaris-backup-\d{8}-\d{6}\.(backup|rsc)$/;

/** Whether a file name is one Polaris made: the only ones it lists, serves or removes. */
export function isBackupName(name: string): boolean {
    return BACKUP_NAME.test(name);
}

/** Polaris' own files in the router's file list, newest first. */
export function backupHistory(files: readonly RosRecord[]): BackupFile[] {
    return files
        .filter((one) => one.type !== "directory" && isBackupName(one.name ?? ""))
        .map((one) => ({
            name: one.name!,
            kind: one.name!.endsWith(".rsc") ? ("export" as const) : ("backup" as const),
            size: number(one.size) ?? 0,
            created: one["creation-time"] ?? ""
        }))
        .sort((a, b) => (a.name < b.name ? 1 : a.name > b.name ? -1 : 0));
}

/** How many of each kind Polaris keeps on the router; older ones go when a new one is made. */
export const BACKUPS_KEPT = 5;

/** Polaris' own files past the newest `BACKUPS_KEPT` of each kind. */
export function backupsBeyondKept(history: readonly BackupFile[]): BackupFile[] {
    return BACKUP_KINDS.flatMap((kind) =>
        history.filter((one) => one.kind === kind).slice(BACKUPS_KEPT)
    );
}

/**
 * Copies Polaris takes on its own before changing the router, apart from the ones
 * a person asks for, so they never push those out.
 */
const PREAPPLY_NAME = /^polaris-preapply-\d{8}-\d{6}\.backup$/;
export const PREAPPLY_KEPT = 3;

export function preApplyStem(now: Date): string {
    return backupStem(now).replace(BACKUP_PREFIX, "polaris-preapply-");
}

/** The pre-change copies past the newest `PREAPPLY_KEPT`. */
export function preApplyBeyondKept(files: readonly RosRecord[]): RosRecord[] {
    return files
        .filter((one) => PREAPPLY_NAME.test(one.name ?? ""))
        .sort((a, b) => (b.name ?? "").localeCompare(a.name ?? ""))
        .slice(PREAPPLY_KEPT);
}

export const backupCreateSchema = z.object({
    routerId: routerIdSchema,
    kind: z.enum(BACKUP_KINDS)
});

export const backupFileSchema = z.object({
    routerId: routerIdSchema,
    name: z.string().regex(BACKUP_NAME)
});

/**
 * A file read through REST has its contents cut at a few KiB, and binary data
 * does not survive JSON: a download is served only when what came back is the
 * whole of a text export.
 */
export function wholeText(file: RosRecord): string | null {
    const size = number(file.size);
    const contents = file.contents;
    if (contents === undefined || size === null) return null;
    if (!(file.name ?? "").endsWith(".rsc")) return null;
    return Buffer.byteLength(contents, "utf8") === size ? contents : null;
}

/* --------------------------------------------------------------------- log */

export interface LogEntry {
    readonly id: string;
    readonly time: string;
    readonly topics: readonly string[];
    readonly message: string;
    readonly severity: LogSeverity;
}

export type LogSeverity = "critical" | "error" | "warning" | "info" | "debug";

/** RouterOS writes the severity as one of a line's topics; none of these is plain information. */
function severityOf(topics: readonly string[]): LogSeverity {
    return (
        (["critical", "error", "warning", "debug"] as const).find((one) => topics.includes(one)) ??
        "info"
    );
}

/** The newest matching lines a screen holds; its list draws only the ones in view. */
export const LOG_PAGE_MAX = 1000;

export const logQuerySchema = z.object({
    routerId: routerIdSchema,
    topic: z
        .string()
        .trim()
        .regex(/^[a-z0-9-]{1,32}$/)
        .nullable()
        .default(null),
    search: z.string().trim().max(100).regex(NO_CONTROL).default(""),
    limit: z.number().int().min(1).max(LOG_PAGE_MAX).default(LOG_PAGE_MAX)
});

export type LogQuery = z.infer<typeof logQuerySchema>;

export interface LogPage {
    readonly entries: readonly LogEntry[];
    /** Every topic seen in the log, for the filter. */
    readonly topics: readonly string[];
    /** More entries match than `entries` holds. */
    readonly more: boolean;
}

/** The log as the router keeps it (oldest first), filtered and bounded, newest first. */
export function logPage(
    records: readonly RosRecord[],
    query: Pick<LogQuery, "topic" | "search" | "limit">
): LogPage {
    const needle = query.search.toLowerCase();
    const entries: LogEntry[] = [];
    const seen = new Set<string>();
    let matched = 0;
    for (let at = records.length - 1; at >= 0; at -= 1) {
        const one = records[at]!;
        const topics = (one.topics ?? "")
            .split(",")
            .map((topic) => topic.trim())
            .filter((topic) => topic !== "");
        for (const topic of topics) seen.add(topic);
        if (query.topic && !topics.includes(query.topic)) continue;
        const message = one.message ?? "";
        if (needle && !`${topics.join(",")} ${message}`.toLowerCase().includes(needle)) continue;
        matched += 1;
        if (entries.length < query.limit)
            entries.push({
                id: one[".id"] ?? String(at),
                time: one.time ?? "",
                topics,
                message,
                severity: severityOf(topics)
            });
    }
    return { entries, topics: [...seen].sort(), more: matched > entries.length };
}
