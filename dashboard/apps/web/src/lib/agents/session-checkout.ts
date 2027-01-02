/**
 * Working on a session's checkout by hand while the agent works on it too:
 * saving a file, moving files about, and git from staging to a push. The shell
 * is in `checkout-scripts.ts`; this decides who runs it, checks every path, and
 * turns what it said into an answer a screen can word.
 *
 * Only while the session runs. One on the person's own computer is read
 * through its desktop, which takes no writes, and says so.
 */

import { EXTRA_MARK, siblingDir } from "./extra-repos";
import { extraPushSetting } from "./session-extra";
import * as core from "@polaris/core";
import { machineOf, sessionPushSetting } from "./session-review";
import { writeFile } from "./session-machine";
import { touchSession } from "./session-live";
import * as scripts from "./checkout-scripts";
import { checkoutOf, checkoutPath } from "./session-files";
import { parseBlame, type BlamedLine } from "@/lib/polar/workbench/blame";
import { runInSession } from "./session-runtime";
import { constants, gunzipSync } from "node:zlib";
import type { SessionView } from "./session-service";
import { parseHistory, type Commit } from "@/lib/polar/workbench/history-graph";
import { parseStatus, type CheckoutStatus } from "./checkout-status";
import { parseSearch, pathspecs, type FoundFile, type SearchInput } from "./checkout-search";

/** Why nothing was done. The screen has a sentence for each. */
export const CHECKOUT_PROBLEMS = [
    "over",
    "computer",
    "unreachable",
    "nocheckout",
    "path",
    "link",
    "folder",
    "exists",
    "inside",
    "gone",
    "tooLarge",
    "conflicts",
    "nothing",
    "detached",
    "badBranch",
    "halfway",
    "unreferenced",
    "elsewhere",
    "behind",
    "diverged",
    "dirty",
    "untracked",
    "protected",
    "shallow",
    "readOnly",
    "viewing",
    "pattern",
    "denied",
    "outside",
    "failed"
] as const;
export type CheckoutProblem = (typeof CHECKOUT_PROBLEMS)[number];

export type CheckoutAnswer<T> =
    ({ readonly ok: true } & T) | { readonly ok: false; readonly problem: CheckoutProblem };

export type WriteAnswer =
    | CheckoutAnswer<{ version: string; formatted: boolean }>
    /** Somebody else, most likely the agent, wrote it since it was opened. */
    | { readonly ok: false; readonly problem: "changed"; readonly version: string };

export type CommitAnswer =
    | CheckoutAnswer<{ commit: string }>
    /** git, or a hook of the repository, said no: its own words. */
    | { readonly ok: false; readonly problem: "refused"; readonly said: string };

const no = (problem: CheckoutProblem) => ({ ok: false, problem }) as const;

function problemOf(word: string | undefined): CheckoutProblem {
    return CHECKOUT_PROBLEMS.find((each) => each === word) ?? "failed";
}

type Said = NonNullable<ReturnType<typeof scripts.saidBy>>;

/** Run a script in the checkout, or say why it cannot be. */
export async function run(
    session: SessionView,
    script: (workdir: string) => string,
    writes = true
): Promise<{ said: Said } | { problem: CheckoutProblem }> {
    if (core.isSessionOver(session.state)) return { problem: "over" };
    if (session.place === "computer") return { problem: "computer" };
    try {
        const machine = await machineOf(session.id);
        if (!machine.hasMachine) return { problem: "nocheckout" };
        const said = scripts.saidBy(
            (
                await runInSession(
                    session.id,
                    // One of the session's other repositories has a folder of its own.
                    script(
                        session.repoDir
                            ? siblingDir(machine.workdir, session.repoDir)
                            : machine.workdir
                    )
                )
            ).output
        );
        if (!said) return { problem: "unreachable" };
        // Everybody looking at the session reads its files and changes again.
        if (writes) touchSession(session.id);
        return { said };
    } catch (error) {
        console.error(`polaris: could not work on the checkout of session ${session.id}:`, error);
        return { problem: "unreachable" };
    }
}

/** For a script whose only good answer is "done". */
async function step(
    session: SessionView,
    script: (workdir: string) => string
): Promise<CheckoutAnswer<object>> {
    const ran = await run(session, script);
    if ("problem" in ran) return no(ran.problem);
    return ran.said.word === "done" ? { ok: true } : no(problemOf(ran.said.word));
}

/** Every path checked, or null when one is not a path inside the checkout.
 *  `.git` is git's own and nobody's to edit. */
export function checkedPaths(paths: readonly string[]): string[] | null {
    if (paths.length === 0 || paths.length > scripts.MAX_PATHS) return null;
    const checked: string[] = [];
    for (const each of paths) {
        // Another repository of the session is read here and changed by its agent.
        if (each.startsWith(EXTRA_MARK)) return null;
        const path = checkoutPath(each)?.replace(/\/+$/, "");
        if (
            !path ||
            path.startsWith("-") ||
            path.split("/").some((part) => part.toLowerCase() === ".git")
        )
            return null;
        checked.push(path);
    }
    return checked;
}

/** What a file is now, for the editor to save against. "-" when it is not there. */
export async function fileVersion(session: SessionView, rawPath: string): Promise<string | null> {
    const [path] = checkedPaths([rawPath]) ?? [];
    if (!path) return null;
    const ran = await run(session, (workdir) => scripts.versionScript(workdir, path), false);
    return "said" in ran && ran.said.word === "version" ? ran.said.rest : null;
}

export async function writeSessionFile(
    session: SessionView,
    input: { path: string; text: string; version: string; force: boolean; format?: boolean }
): Promise<WriteAnswer> {
    const [path] = checkedPaths([input.path]) ?? [];
    if (!path) return no("path");
    if (Buffer.byteLength(input.text, "utf8") > scripts.MAX_WRITE_BYTES) return no("tooLarge");
    const ran = await run(session, (workdir) => scripts.writeScript({ ...input, workdir, path }));
    if ("problem" in ran) return no(ran.problem);
    const { word, rest } = ran.said;
    if (word === "written") {
        const [version = "", how] = rest.split(" ");
        return { ok: true, version, formatted: how === "formatted" };
    }
    if (word === "changed") return { ok: false, problem: "changed", version: rest };
    return no(problemOf(word));
}

export async function makeSessionFolder(session: SessionView, rawPath: string) {
    const [path] = checkedPaths([rawPath]) ?? [];
    return path ? step(session, (workdir) => scripts.makeFolderScript(workdir, path)) : no("path");
}

/** The most one file sent from the browser may be. */
export const UPLOAD_LIMIT = 100 * 1024 * 1024;

/** Puts a file from the reader's device into the checkout, its bytes as they
 *  are, replacing what is there only once they have all arrived. */
export async function uploadToSession(
    session: SessionView,
    input: { path: string; replace: boolean },
    body: ReadableStream<Uint8Array> | null,
    size: number
): Promise<CheckoutAnswer<object>> {
    const [path] = checkedPaths([input.path]) ?? [];
    if (!path) return no("path");
    if (size > UPLOAD_LIMIT) return no("tooLarge");
    const ran = await run(
        session,
        (workdir) => scripts.uploadCheckScript(workdir, path, input.replace),
        false
    );
    if ("problem" in ran) return no(ran.problem);
    if (ran.said.word !== "done") return no(problemOf(ran.said.word));
    try {
        // A server's checkout is written over SSH, inside the checkout only.
        const server = session.place === "host" ? await checkoutOf(session.id) : null;
        if (server?.write) await server.write(path, body, size);
        else await writeFile(session.id, path, body, size);
    } catch (error) {
        console.error(`polaris: could not upload into session ${session.id}:`, error);
        return no("failed");
    }
    touchSession(session.id);
    return { ok: true };
}

export async function moveSessionPath(
    session: SessionView,
    input: { from: string; to: string; copy: boolean }
) {
    const [from, to] = checkedPaths([input.from, input.to]) ?? [];
    if (!from || !to) return no("path");
    return step(session, (workdir) => scripts.moveScript({ workdir, from, to, copy: input.copy }));
}

export async function deleteSessionPaths(session: SessionView, rawPaths: readonly string[]) {
    const paths = checkedPaths(rawPaths);
    return paths ? step(session, (workdir) => scripts.deleteScript(workdir, paths)) : no("path");
}

/** What a script packed after its marked line. Cut at the end when it is very
 *  long: what came through is read. */
function unpacked(after: string): Buffer {
    return gunzipSync(Buffer.from(after, "base64"), { finishFlush: constants.Z_SYNC_FLUSH });
}

export async function searchSession(
    session: SessionView,
    input: SearchInput
): Promise<CheckoutAnswer<{ files: FoundFile[]; cut: boolean }>> {
    const specs = pathspecs(input.where);
    const ran = await run(
        session,
        (workdir) => scripts.searchScript(workdir, { ...input, specs }),
        false
    );
    if ("problem" in ran) return no(ran.problem);
    const { word, rest, after } = ran.said;
    if (word !== "found") return no(problemOf(word));
    try {
        return { ok: true, files: parseSearch(unpacked(after), input), cut: rest === "yes" };
    } catch {
        return no("unreachable");
    }
}

export async function sessionGitStatus(
    session: SessionView
): Promise<CheckoutAnswer<{ status: CheckoutStatus }>> {
    const ran = await run(
        session,
        (workdir) => scripts.statusScript(workdir, session.baseRef),
        false
    );
    if ("problem" in ran) return no(ran.problem);
    const { word, rest, after } = ran.said;
    if (word !== "status") return no(problemOf(word));
    const [doing = "none", remote, total = "0", lag, shallow, subs, base] = rest.split(" ");
    let text: string;
    try {
        text = unpacked(after).toString("utf8");
    } catch {
        return no("unreachable");
    }
    return {
        ok: true,
        status: parseStatus(text, {
            doing,
            hasRemote: remote === "yes",
            total: Number(total) || 0,
            lag: Number(lag) || 0,
            shallow: shallow === "true",
            submodules: Number(subs) || 0,
            base
        })
    };
}

export async function gitPaths(
    session: SessionView,
    input: { step: scripts.GitStep; paths: readonly string[] }
) {
    const paths = checkedPaths(input.paths);
    return paths
        ? step(session, (workdir) => scripts.pathsScript(workdir, input.step, paths))
        : no("path");
}

export interface Unlisted {
    /** Folders end in "/". */
    readonly ignored: readonly string[];
    readonly links: readonly string[];
}

/** What the list of files leaves out: ignored files and linked folders, or what
 *  is directly in one of them. */
export async function sessionUnlisted(
    session: SessionView,
    folder: string
): Promise<CheckoutAnswer<Unlisted>> {
    const path = folder ? checkedPaths([folder])?.[0] : "";
    if (path === undefined) return no("path");
    const ran = await run(session, (workdir) => scripts.unlistedScript(workdir, path), false);
    if ("problem" in ran) return no(ran.problem);
    if (ran.said.word !== "unlisted") return no(problemOf(ran.said.word));
    let lines: string[];
    try {
        // The last line is whole only when it ended.
        lines = unpacked(ran.said.after).toString("utf8").split("\n").slice(0, -1);
    } catch {
        return no("unreachable");
    }
    const named = (kind: string) =>
        lines
            .filter((line) => line.startsWith(kind) && line.length > 1)
            .map((line) => (path ? `${path}/${line.slice(1)}` : line.slice(1)));
    return { ok: true, ignored: named("I"), links: named("L") };
}

/** What a commit would take, or a pull request into `against`, for its words
 *  to be written from. */
export async function sessionDiff(
    session: SessionView,
    input: { all: boolean; amend: boolean; against?: string }
): Promise<CheckoutAnswer<{ diff: string }>> {
    const ran = await run(session, (workdir) => scripts.diffScript(workdir, input), false);
    if ("problem" in ran) return no(ran.problem);
    const { word, after } = ran.said;
    if (word !== "diff") return no(problemOf(word));
    try {
        return { ok: true, diff: unpacked(after).toString("utf8") };
    } catch {
        return no("unreachable");
    }
}

export async function commitSession(
    session: SessionView,
    input: { message: string; all: boolean; amend: boolean }
): Promise<CommitAnswer> {
    const ran = await run(session, (workdir) => scripts.commitScript({ ...input, workdir }));
    if ("problem" in ran) return no(ran.problem);
    const { word, rest, after } = ran.said;
    if (word === "done") return { ok: true, commit: rest };
    if (word === "refused") return { ok: false, problem: "refused", said: after };
    return no(problemOf(word));
}

export async function sessionBranches(
    session: SessionView
): Promise<CheckoutAnswer<{ current: string | null; branches: string[] }>> {
    const ran = await run(session, scripts.branchesScript, false);
    if ("problem" in ran) return no(ran.problem);
    const { word, rest, after } = ran.said;
    if (word !== "branches") return no(problemOf(word));
    try {
        return {
            ok: true,
            current: rest || null,
            branches: branchNames(unpacked(after).toString("utf8"))
        };
    } catch {
        return no("unreachable");
    }
}

/** Full ref names as branch names, each once: one the remote also has is the
 *  local one. Pure. */
export function branchNames(refs: string): string[] {
    const names = new Set<string>();
    for (const ref of refs.split("\n")) {
        const name = /^refs\/(?:heads|remotes\/origin)\/(.+)$/.exec(ref.trim())?.[1];
        if (name && name !== "HEAD") names.add(name);
    }
    return [...names];
}

export async function switchSessionBranch(
    session: SessionView,
    input: { name: string; create: boolean }
) {
    return step(session, (workdir) => scripts.switchScript(workdir, input.name, input.create));
}

/** One page of the history, and whether there is an older one. */
export async function sessionHistory(
    session: SessionView,
    skip: number
): Promise<CheckoutAnswer<{ commits: Commit[]; more: boolean }>> {
    const ran = await run(session, (workdir) => scripts.historyScript(workdir, skip), false);
    if ("problem" in ran) return no(ran.problem);
    const { word, after } = ran.said;
    if (word !== "history") return no(problemOf(word));
    try {
        const commits = after ? parseHistory(unpacked(after).toString("utf8")) : [];
        return {
            ok: true,
            commits: commits.slice(0, scripts.HISTORY_PAGE),
            more: commits.length > scripts.HISTORY_PAGE
        };
    } catch {
        return no("unreachable");
    }
}

export async function sessionCommit(
    session: SessionView,
    commit: string
): Promise<CheckoutAnswer<{ text: string }>> {
    const ran = await run(
        session,
        (workdir) => scripts.commitShowScript(workdir, commit),
        false
    );
    if ("problem" in ran) return no(ran.problem);
    const { word, after } = ran.said;
    if (word !== "diff") return no(problemOf(word));
    try {
        return { ok: true, text: unpacked(after).toString("utf8") };
    } catch {
        return no("unreachable");
    }
}

/** Who last wrote each line; nothing for a file git does not track yet. */
export async function sessionBlame(
    session: SessionView,
    rawPath: string
): Promise<CheckoutAnswer<{ lines: BlamedLine[] }>> {
    const [path] = checkedPaths([rawPath]) ?? [];
    if (!path) return no("path");
    const ran = await run(session, (workdir) => scripts.blameScript(workdir, path), false);
    if ("problem" in ran) return no(ran.problem);
    const { word, after } = ran.said;
    if (word === "untracked") return { ok: true, lines: [] };
    if (word !== "blame") return no(problemOf(word));
    try {
        return { ok: true, lines: parseBlame(unpacked(after).toString("utf8")) };
    } catch {
        return no("tooLarge");
    }
}

export async function halfwaySession(
    session: SessionView,
    which: scripts.HalfwayStep
): Promise<
    | CheckoutAnswer<{ paused: boolean }>
    | { readonly ok: false; readonly problem: "refused"; readonly said: string }
> {
    const ran = await run(session, (workdir) => scripts.halfwayScript(workdir, which));
    if ("problem" in ran) return no(ran.problem);
    const { word, after } = ran.said;
    if (word === "done" || word === "paused") return { ok: true, paused: word === "paused" };
    if (word === "refused") return { ok: false, problem: "refused", said: after };
    return no(problemOf(word));
}

/** `merged`: where the branch was and is now, for the merge to be undone. */
export async function bringSession(
    session: SessionView,
    which: scripts.BringStep
): Promise<CheckoutAnswer<{ merged?: { from: string; to: string } }>> {
    const ran = await run(session, (workdir) =>
        scripts.bringScript(workdir, which, session.baseRef)
    );
    if ("problem" in ran) return no(ran.problem);
    const { word, rest } = ran.said;
    if (word !== "done") return no(problemOf(word));
    const [from, to] = rest.split(" ");
    return from && to && from !== to ? { ok: true, merged: { from, to } } : { ok: true };
}

export async function unbringSession(session: SessionView, from: string, to: string) {
    return step(session, (workdir) => scripts.unbringScript(workdir, from, to));
}

/** A push is held to what the repository allows, as opening a pull request is:
 *  none where pushing is off, and never to its default branch. */
export async function syncSession(
    session: SessionView,
    which: scripts.SyncStep
): Promise<CheckoutAnswer<object>> {
    const setting =
        which !== "push"
            ? null
            : session.repoDir
              ? await extraPushSetting(session)
              : await sessionPushSetting(session.id);
    if (setting === "disabled") return no("readOnly");
    return step(session, (workdir) => scripts.syncScript(workdir, which, setting !== null));
}
