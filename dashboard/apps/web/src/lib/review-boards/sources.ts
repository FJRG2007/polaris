/**
 * Where a board's code comes from: an agent session's checkout (on a server or
 * a container, so a remote host works the same), GitHub for a pull request or a
 * branch of a repository the person connected, or files the agent hands over
 * itself (a checkout on a machine Polaris cannot reach). Server-only.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { isRepoPath } from "./anchors";
import { BoardInputError } from "./document";
import * as changes from "@/lib/agents/session-changes";
import { machineOf } from "@/lib/agents/session-review";
import { getSession } from "@/lib/agents/session-service";
import { runInSession } from "@/lib/agents/session-runtime";
import { githubRead } from "@/lib/code-review/pull-requests";

export const MAX_FILES = 300;
/** One side of one file; larger ones are listed without their text. */
export const MAX_FILE_BYTES = 160_000;
export const MAX_BOARD_BYTES = 12_000_000;

export interface SourceFile {
    path: string;
    previousPath: string | null;
    status: "added" | "modified" | "removed" | "renamed" | "context";
    base: string | null;
    head: string | null;
}

export interface Snapshot {
    files: SourceFile[];
    repository?: string | null;
    prNumber?: number | null;
    branch?: string | null;
    baseRef?: string | null;
    headSha?: string | null;
    sessionId?: string | null;
    title?: string;
    /** Changed files left out, over the limits. */
    skipped: number;
}

function fits(text: string | null): string | null {
    // A NUL says it is not text.
    return text === null || text.length > MAX_FILE_BYTES || text.includes("\u0000") ? null : text;
}

/** The person's connected repository, spelled as it is stored. Reading a
 *  repository nobody connected with that account is refused. */
export async function connectedRepository(userId: string, repository: string): Promise<string> {
    const repo = await prisma.agentRepo.findFirst({
        where: { ownerId: userId, enabled: true, repoFullName: { equals: repository, mode: "insensitive" } },
        select: { repoFullName: true }
    });
    if (!repo)
        throw new BoardInputError(
            `${repository} is not a repository connected to this account. Connect it in Polar > Code review, or send the files yourself with review_board_files.`
        );
    return repo.repoFullName;
}

const pullSchema = z.object({
    title: z.string(),
    base: z.object({ sha: z.string(), ref: z.string() }),
    head: z.object({ sha: z.string(), ref: z.string() })
});

const changedSchema = z.object({
    filename: z.string(),
    previous_filename: z.string().optional(),
    status: z.string()
});

const contentSchema = z.object({ encoding: z.literal("base64"), content: z.string() });

async function githubFile(repository: string, path: string, ref: string): Promise<string | null> {
    const encoded = path.split("/").map(encodeURIComponent).join("/");
    const parsed = contentSchema.safeParse(
        await githubRead(repository, `/contents/${encoded}?ref=${encodeURIComponent(ref)}`, "contents")
    );
    return parsed.success ? fits(Buffer.from(parsed.data.content, "base64").toString("utf8")) : null;
}

async function githubFiles(
    repository: string,
    list: z.infer<typeof changedSchema>[],
    base: string,
    head: string
): Promise<SourceFile[]> {
    const files: SourceFile[] = [];
    // A few at a time: GitHub's secondary limit is on concurrency.
    for (let at = 0; at < list.length; at += 6) {
        files.push(
            ...(await Promise.all(
                list.slice(at, at + 6).map(async (entry): Promise<SourceFile> => {
                    const status =
                        entry.status === "added" || entry.status === "removed" || entry.status === "renamed"
                            ? entry.status
                            : "modified";
                    const previousPath = entry.previous_filename ?? null;
                    const [before, after] = await Promise.all([
                        status === "added" ? null : githubFile(repository, previousPath ?? entry.filename, base),
                        status === "removed" ? null : githubFile(repository, entry.filename, head)
                    ]);
                    return { path: entry.filename, previousPath, status, base: before, head: after };
                })
            ))
        );
    }
    return files;
}

export async function pullSnapshot(userId: string, repository: string, number: number): Promise<Snapshot> {
    const repo = await connectedRepository(userId, repository);
    const pull = pullSchema.safeParse(await githubRead(repo, `/pulls/${number}`));
    if (!pull.success) throw new BoardInputError(`GitHub did not return pull request ${repo}#${number}.`);
    const listed: z.infer<typeof changedSchema>[] = [];
    let more = false;
    for (let page = 1; page <= Math.ceil(MAX_FILES / 100); page += 1) {
        const batch = z
            .array(changedSchema)
            .safeParse(await githubRead(repo, `/pulls/${number}/files?per_page=100&page=${page}`));
        if (!batch.success) throw new BoardInputError("GitHub did not list the pull request's files.");
        listed.push(...batch.data);
        more = batch.data.length === 100;
        if (!more) break;
    }
    // The diff of a pull request starts where the branch left its base, not at
    // the base branch's tip today.
    const compare = z
        .object({ merge_base_commit: z.object({ sha: z.string() }) })
        .safeParse(await githubRead(repo, `/compare/${pull.data.base.sha}...${pull.data.head.sha}`, "contents"));
    const base = compare.success ? compare.data.merge_base_commit.sha : pull.data.base.sha;
    const files = await githubFiles(repo, listed.slice(0, MAX_FILES), base, pull.data.head.sha);
    return {
        files,
        repository: repo,
        prNumber: number,
        branch: pull.data.head.ref,
        baseRef: pull.data.base.ref,
        headSha: pull.data.head.sha,
        title: pull.data.title,
        skipped: more ? 1 : Math.max(0, listed.length - MAX_FILES)
    };
}

export async function branchSnapshot(
    userId: string,
    repository: string,
    head: string,
    base: string
): Promise<Snapshot> {
    const repo = await connectedRepository(userId, repository);
    const range = `${encodeURIComponent(base)}...${encodeURIComponent(head)}`;
    const compare = z
        .object({
            merge_base_commit: z.object({ sha: z.string() }),
            commits: z.array(z.object({ sha: z.string() })),
            files: z.array(changedSchema).default([])
        })
        .safeParse(await githubRead(repo, `/compare/${range}`, "contents"));
    if (!compare.success) throw new BoardInputError(`GitHub could not compare ${base} with ${head} in ${repo}.`);
    const headSha = compare.data.commits[compare.data.commits.length - 1]?.sha ?? head;
    const files = await githubFiles(
        repo,
        compare.data.files.slice(0, MAX_FILES),
        compare.data.merge_base_commit.sha,
        headSha
    );
    return {
        files,
        repository: repo,
        branch: head,
        baseRef: base,
        headSha,
        skipped: Math.max(0, compare.data.files.length - MAX_FILES)
    };
}

/** One side of one file of a session's checkout, or null when there is none. */
async function sessionFile(
    sessionId: string,
    workdir: string,
    baseRef: string,
    path: string,
    side: "base" | "head"
): Promise<string | null> {
    const read = await changes.readFileDiff(async (offset) => {
        const script = changes.fileContentScript({ workdir, baseRef, path, side, offset });
        return (await runInSession(sessionId, script, { evenIfFinished: true })).output;
    });
    return read.kind === "diff" ? fits(read.text) : null;
}

export async function sessionSnapshot(userId: string, sessionId: string): Promise<Snapshot> {
    const session = await getSession(sessionId, userId);
    if (!session) throw new BoardInputError("That session does not exist, or is not yours.");
    const machine = await machineOf(sessionId);
    if (!machine.hasMachine || session.place === "computer")
        throw new BoardInputError(
            "Polaris cannot read this session's checkout from here. Send the changed files with review_board_files."
        );
    const listed: changes.ChangedFile[] = [];
    let total = 0;
    for (let offset: number | null = 0; offset !== null && listed.length < MAX_FILES; ) {
        const script = changes.listChangesScript({ workdir: machine.workdir, baseRef: session.baseRef, offset });
        const listing = changes.parseChangesList(
            (await runInSession(sessionId, script, { evenIfFinished: true })).output
        );
        if (listing?.kind !== "ok") throw new BoardInputError("The session's checkout could not be read.");
        listed.push(...listing.files);
        total = listing.total;
        offset = listing.next;
    }
    const files: SourceFile[] = [];
    for (const entry of listed.slice(0, MAX_FILES)) {
        const read = (side: "base" | "head") =>
            sessionFile(sessionId, machine.workdir, session.baseRef, entry.path, side);
        const [base, head] = await Promise.all([read("base"), read("head")]);
        files.push({
            path: entry.path,
            previousPath: null,
            status: base === null && head !== null ? "added" : head === null && base !== null ? "removed" : "modified",
            base,
            head
        });
    }
    return {
        files,
        repository: session.repoFullName || null,
        baseRef: session.baseRef || null,
        sessionId,
        skipped: Math.max(0, total - files.length)
    };
}

export const handedFileSchema = z
    .object({
        path: z.string().max(1024).refine(isRepoPath, "A repository-relative path."),
        previousPath: z.string().max(1024).refine(isRepoPath).optional(),
        /** The file before the change; left out for a new file. */
        base: z.string().max(MAX_FILE_BYTES).nullable().optional(),
        /** The file after the change; left out for a deleted one. Both equal for
         *  a file that is only quoted. */
        head: z.string().max(MAX_FILE_BYTES).nullable().optional()
    })
    .strict()
    .refine((file) => file.base != null || file.head != null, "A file needs base, head or both.");

export function handedFile(input: z.infer<typeof handedFileSchema>): SourceFile {
    const base = fits(input.base ?? null);
    const head = fits(input.head ?? null);
    const status =
        base === null
            ? "added"
            : head === null
              ? "removed"
              : input.previousPath && input.previousPath !== input.path
                ? "renamed"
                : base === head
                  ? "context"
                  : "modified";
    return { path: input.path, previousPath: input.previousPath ?? null, status, base, head };
}
