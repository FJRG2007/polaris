/**
 * Moving a running service from one server to another - the pure half.
 *
 * The service keeps answering from the old server until the new one is up:
 *
 *   queued -> copying -> releasing -> settling -> finished
 *
 * `copying` carries the volumes over while the service runs, more than once, so
 * what is left at the end is only what changed since. `releasing` starts the same
 * image on the new server. A service with files of its own is stopped for the last
 * of them right before that start, which is the only moment nobody answers; one
 * without never stops. `settling` keeps the old copy answering until DNS leads
 * everybody to the new one, and then takes it down.
 *
 * Any failure before the new server is serving goes through `rolling-back`, which
 * starts the old copy again if it had been stopped. The old volumes are never
 * written and never removed here, so no path loses data.
 *
 * Everything in this file is free of I/O.
 */

import { COPIER_IMAGE } from "@/lib/storage-moves/plan";
import { shortHash, type ComposeSpec, type ComposeSpecVolume } from "@polaris/deploy";

export const SERVER_MOVE_STATES = [
    "queued",
    "copying",
    "releasing",
    "settling",
    "rolling-back",
    "finished",
    "failed"
] as const;
export type ServerMoveState = (typeof SERVER_MOVE_STATES)[number];

/** The states a worker still has something to do in. */
export const OPEN_STATES: readonly ServerMoveState[] = [
    "queued",
    "copying",
    "releasing",
    "settling",
    "rolling-back"
];

export function readState(value: string): ServerMoveState {
    return (SERVER_MOVE_STATES as readonly string[]).includes(value)
        ? (value as ServerMoveState)
        : "failed";
}

/** The state a failure in `state` leads to. Once the new server serves, a failure
 *  to tidy up is tried again rather than undone. */
export function afterFailure(state: ServerMoveState): ServerMoveState {
    if (state === "settling") return "settling";
    if (state === "rolling-back") return "failed";
    return "rolling-back";
}

/** How long starting the old copy again is tried before it is reported as failed. */
export function givesUpUndoing(stoppedAt: Date, now: Date): boolean {
    return now.getTime() - stoppedAt.getTime() > 24 * 60 * 60_000;
}

/** Why a service cannot be moved this way, as a code the screen words. */
export type MoveRefusal =
    | "same-server"
    | "swarm"
    | "compose-file"
    /** It talks to others in a way no private path carries. */
    | "neighbors"
    | "busy"
    | "deploying"
    | "old-server-away"
    | "new-server-away"
    /** A database of several containers, or one that starts from an archive. */
    | "cluster"
    /** A database inside another instance, which moves with it. */
    | "inside"
    | "missing";

/** What a move would be like, or why there would be none. */
export type MoveForecast =
    | { readonly refused: MoveRefusal; readonly detail?: string }
    | {
          /** Nothing to notice, a wait at the end, or not running at all. */
          readonly cut: "none" | "waits" | "stopped";
          /** The addresses somebody has to change themselves, and what to. */
          readonly manual: readonly { readonly hostname: string; readonly to: string | null }[];
          /** Free addresses that stop with the old copy. */
          readonly replaced: readonly string[];
      };

export type MoveFailureCode =
    | MoveRefusal
    | "no-space"
    | "copy"
    | "mismatch"
    | "line-break"
    | "volume-missing"
    | "still-running"
    | "release"
    /** The new server and the one with what it uses could not find each other. */
    | "private-path"
    /** Whoever arrives during the change could not be kept waiting. Nothing moved. */
    | "no-wait"
    /** The files of a database only open on the kind of processor that wrote them. */
    | "other-processor"
    | "unexpected";

export interface MoveProblem {
    readonly code: MoveFailureCode;
    /** What the failing step itself said, kept short. */
    readonly detail?: string;
    readonly neededBytes?: number;
    readonly freeBytes?: number;
    /** The old copy could not be started again. */
    readonly notRestarted?: boolean;
}

export function readProblem(value: string | null): MoveProblem | null {
    if (!value) return null;
    try {
        const parsed: unknown = JSON.parse(value);
        return parsed && typeof parsed === "object" && "code" in parsed
            ? (parsed as MoveProblem)
            : null;
    } catch {
        return null;
    }
}

// ---------------------------------------------------------------------------
// The containers that read and write the files
// ---------------------------------------------------------------------------

export type HelperSide = "from" | "to";

/** Where volume `index` is mounted in a helper. */
export function mountRoot(side: HelperSide, index: number): string {
    return `/${side}/${index}`;
}

export function helperName(moveId: string, side: HelperSide): string {
    return `polaris-server-move-${side}-${shortHash(moveId, 10)}`;
}

/**
 * A container that only waits, with the volumes mounted, for the copy to run its
 * commands in. On the new server it is started in the service's own project, so
 * the named volumes it makes are the ones the service's first start there mounts.
 */
export function helperSpec(input: {
    readonly moveId: string;
    readonly side: HelperSide;
    readonly project: string;
    readonly volumes: readonly Omit<ComposeSpecVolume, "target">[];
}): ComposeSpec {
    const named = input.volumes
        .filter((volume) => volume.kind === "volume")
        .map((volume) => volume.source);
    return {
        project: input.project,
        services: [
            {
                name: helperName(input.moveId, input.side),
                image: COPIER_IMAGE,
                pullPolicy: "missing",
                entrypoint: ["/bin/sh", "-c"],
                command: ["trap 'exit 0' TERM; while :; do sleep 3600 & wait; done"],
                env: {},
                ports: [],
                volumes: input.volumes.map((volume, index) => ({
                    ...volume,
                    target: mountRoot(input.side, index)
                })),
                labels: { "polaris.server-move": "true" },
                networks: [],
                restart: "no"
            }
        ],
        volumes: input.side === "to" ? named : [],
        networks: [],
        ...(input.side === "from" && named.length > 0 ? { externalVolumes: named } : {})
    };
}

// ---------------------------------------------------------------------------
// What is said in those containers. Busybox sh, one line each.
// ---------------------------------------------------------------------------

/** The most one stream carries. A file that changes under the live copy ends its
 *  stream early, so a short one is what limits how much is sent again. */
export const SLICE_BYTES = 512 * 1024 * 1024;
export const SLICE_FILES = 5_000;

export const LIST_FILE = "/tmp/list";
export const PEER_LIST_FILE = "/tmp/peer";
export const NEED_FILE = "/tmp/need";
export const GONE_FILE = "/tmp/gone";
export const SLICES_FILE = "/tmp/slices";
export const PIPE = "/tmp/pipe";

/** Exit code of the listing when a name holds a line break, which no list of
 *  names, one a line, can carry. */
export const LINE_BREAK_EXIT = 7;

/**
 * Every entry under `root`, one a line: mode, size, modified, changed, owner and
 * path. Sorted by path, so a folder always comes before what is in it. A socket is
 * left out: it belongs to the process that made it, and no archive carries one.
 */
export function listScript(root: string): string {
    return [
        `cd ${root} || exit 1`,
        "nl=$(printf '\\nx')",
        "nl=${nl%x}",
        'odd=$(find . -name "*$nl*" | head -n 1)',
        `[ -z "$odd" ] || exit ${LINE_BREAK_EXIT}`,
        `find . ! -type s -exec stat -c '%f %s %Y %Z %u:%g %n' {} + 2>/dev/null | LC_ALL=C sort -k6 > ${LIST_FILE}`
    ].join("; ");
}

/** The comparison itself, in awk. Holds no single quote: it is quoted with them. */
const COMPARE = [
    'function path(l, i) { for (i = 0; i < 5; i++) l = substr(l, index(l, " ") + 1); return l }',
    'function facts() { if ($1 ~ /^4/) return $1 " " $5; if ($1 ~ /^8/) return $1 " " $2 " " $3 " " $5; return $1 " " $2 " " $5 }',
    'function cut() { if (count > 0) printf "%.0f %.0f %.0f\\n", first, line, size > slices; first = line + 1; count = 0; size = 0 }',
    "BEGIN { first = 1; line = 0; total = 0; dropped = 0 }",
    'side == "here" { held[path($0)] = facts(); next }',
    '{ name = path($0); now = facts(); bytes = ($1 ~ /^8/) ? $2 + 0 : 0 }',
    "(name in held) && held[name] == now && ($1 ~ /^4/ || $4 + 0 < since + 0) { delete held[name]; next }",
    "(name in held) { if (substr(held[name], 1, 1) != substr($1, 1, 1)) { print name > gone; dropped++ } delete held[name] }",
    "{ print name > need; line++; count++; size += bytes; total += bytes; if (size >= maxbytes + 0 || count >= maxfiles + 0) cut() }",
    'END { cut(); for (name in held) { print name > gone; dropped++ } printf "need %.0f %.0f gone %.0f\\n", line, total, dropped }'
].join(" ");

/**
 * Compares the old server's list with this side's, writing what has to be sent,
 * cut into slices, and what has to go. Prints `need <entries> <bytes> gone <n>`.
 *
 * An entry is sent when it is missing or differs, or when it changed on the old
 * server at or after `since` - the change time is the kernel's own and moves on
 * every write, so a file rewritten in place to the same size and date is caught
 * too. A folder is compared by its mode and owner alone: its date moves whenever
 * something is written into it, here included. Links and devices have no date an
 * archive puts back.
 */
export function diffScript(since: number): string {
    const set = {
        since: Math.floor(since),
        need: NEED_FILE,
        gone: GONE_FILE,
        slices: SLICES_FILE,
        maxbytes: SLICE_BYTES,
        maxfiles: SLICE_FILES
    };
    const given = Object.entries(set)
        .map(([name, value]) => `-v ${name}=${value}`)
        .join(" ");
    return [
        `: > ${NEED_FILE}`,
        `: > ${GONE_FILE}`,
        `: > ${SLICES_FILE}`,
        `awk ${given} '${COMPARE}' side=here ${LIST_FILE} side=there ${PEER_LIST_FILE}`
    ].join("; ");
}

export interface DiffReport {
    readonly entries: number;
    readonly bytes: number;
    readonly gone: number;
}

export function parseDiff(said: string): DiffReport | null {
    const match = /need (\d+) (\d+) gone (\d+)/.exec(said);
    return match
        ? { entries: Number(match[1]), bytes: Number(match[2]), gone: Number(match[3]) }
        : null;
}

export interface Slice {
    readonly first: number;
    readonly last: number;
    readonly bytes: number;
}

export function parseSlices(text: string): Slice[] {
    return text.split("\n").flatMap((line) => {
        const match = /^(\d+) (\d+) (\d+)$/.exec(line.trim());
        return match
            ? [{ first: Number(match[1]), last: Number(match[2]), bytes: Number(match[3]) }]
            : [];
    });
}

/** Removes what the old server no longer has, and prints the room that is left. */
export function clearScript(root: string): string {
    return [
        `cd ${root} || exit 1`,
        `tr '\\n' '\\0' < ${GONE_FILE} | xargs -0 -r rm -rf --`,
        `df -Pk ${root} | awk 'NR==2 {printf "free %.0f\\n", $4*1024}'`
    ].join("; ");
}

export function parseFree(said: string): number | null {
    const match = /free (\d+)/.exec(said);
    return match ? Number(match[1]) : null;
}

export function sliceScript(slice: Slice): string {
    return `sed -n '${slice.first},${slice.last}p' ${NEED_FILE} > /tmp/slice`;
}

export function sendArgv(root: string): string[] {
    return ["tar", "-c", "-f", "-", "--no-recursion", "-C", root, "-T", "/tmp/slice"];
}

/**
 * Opens the pipe the archive arrives through, in pieces, and unpacks it as it
 * does, so it never takes room beyond the files themselves. One process holds the
 * pipe open between pieces; ending it is what says the archive is whole. What
 * unpacks keeps reading after it is done, so a piece is never left with nobody to
 * take it.
 */
export function receiveScript(root: string): string {
    const unpack = `(exec < ${PIPE}; tar -x -p -f - -C ${root} 2> /tmp/unpack.err; echo $? > /tmp/unpacked; cat > /dev/null) > /dev/null 2>&1 &`;
    const hold = `(exec sleep 2147483) > ${PIPE} 2> /dev/null < /dev/null & echo $! > /tmp/holder`;
    return `rm -f ${PIPE} /tmp/unpacked /tmp/holder; mkfifo ${PIPE} || exit 1; ${unpack} ${hold}`;
}

export const RECEIVED_SCRIPT = "kill $(cat /tmp/holder) 2>/dev/null; true";
export const UNPACKED_SCRIPT =
    "[ -f /tmp/unpacked ] || exit 0; printf 'unpacked %s ' \"$(cat /tmp/unpacked)\"; head -c 400 /tmp/unpack.err";

/** The path of the first entry that still differs, for a check that failed. */
export const FIRST_DIFFERENCE_SCRIPT = `cat ${NEED_FILE} ${GONE_FILE} | head -n 1 | cut -c1-200`;

/** Little enough to send with the service stopped. */
export const SMALL_PASS_BYTES = 64 * 1024 * 1024;
const MOST_PASSES = 5;

/** Whether another pass over the running service is worth it: what the last one
 *  sent would keep the service stopped for a while, and it is still shrinking. */
export function anotherPass(input: {
    /** How many are done. */
    readonly passes: number;
    readonly sentBytes: number;
    readonly before: number | null;
}): boolean {
    if (input.passes >= MOST_PASSES) return false;
    if (input.sentBytes <= SMALL_PASS_BYTES) return false;
    return input.before === null || input.sentBytes < input.before / 2;
}

// ---------------------------------------------------------------------------
// DNS
// ---------------------------------------------------------------------------

/** One address of the service while it moves. */
export interface MovingName {
    readonly hostname: string;
    /**
     * - `none` - the same edge answers before and after.
     * - `cloudflare` - Polaris writes the record.
     * - `manual` - the record is somewhere Polaris cannot write.
     * - `replaced` - a free address that spells the old server's IP, which can
     *   only ever lead there.
     */
    readonly how: "none" | "cloudflare" | "manual" | "replaced";
    readonly to: string | null;
    /** The longest a resolver may still hold the old answer, in seconds. */
    readonly ttl: number;
    /** When the record was changed, or seen to have been. */
    readonly movedAt?: string;
}

export function readNames(value: string | null): MovingName[] {
    if (!value) return [];
    try {
        const parsed: unknown = JSON.parse(value);
        return Array.isArray(parsed) ? (parsed as MovingName[]) : [];
    } catch {
        return [];
    }
}

/** How long the old copy answers for a record nobody has changed yet. */
export const MANUAL_LIMIT_MS = 7 * 24 * 60 * 60_000;
/** How long a free address that cannot follow keeps answering. */
export const REPLACED_STAY_MS = 24 * 60 * 60_000;
/** The least the old copy stays, for requests already on their way. */
export const LEAST_STAY_MS = 60_000;

/** When nobody is led to the old server by this name any more, or null while its
 *  record has not been changed. */
function settledAt(name: MovingName, switchedAt: Date): number | null {
    if (name.how === "none") return switchedAt.getTime();
    if (name.how === "replaced") return switchedAt.getTime() + REPLACED_STAY_MS;
    if (!name.movedAt) return null;
    return new Date(name.movedAt).getTime() + (name.ttl + 60) * 1000;
}

/** Whether the old copy can go: every name has led to the new server for longer
 *  than an old answer lives, or the longest wait is over. */
export function canRetire(names: readonly MovingName[], switchedAt: Date, now: Date): boolean {
    const since = now.getTime() - switchedAt.getTime();
    if (since < LEAST_STAY_MS) return false;
    if (since >= MANUAL_LIMIT_MS) return true;
    return names.every((name) => {
        const at = settledAt(name, switchedAt);
        return at !== null && now.getTime() >= at;
    });
}
