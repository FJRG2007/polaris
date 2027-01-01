/**
 * What happened in the repositories switched on for running without GitHub
 * Actions: told by the App's webhooks, and asked for in case they do not arrive.
 * One row per event however it was learned, and none for an event whose code a
 * stranger could have written.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import { github } from "../ci-repos";
import { trustedRun, type TrustFacts } from "./trust";
import { keepCommit, pruneCode } from "./code-store";

export interface EngineEvent {
    readonly repoKey: string;
    /** The same for the same event, from either source. */
    readonly key: string;
    readonly name: "push" | "pull_request";
    readonly ref: string;
    readonly sha: string;
    readonly baseRef: string | null;
    readonly number: number | null;
    readonly action: string | null;
    /** What says who wrote the code, as `trustedRun` reads it. */
    readonly facts?: TrustFacts["payload"] & { readonly number?: number };
}

const sha = z.string().regex(/^[0-9a-f]{40}$/);
const fullName = z.string().max(140).regex(/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/);
const ref = z.string().min(1).max(255);
const repoRef = z.object({ full_name: z.string().max(140) }).nullable();
const HEAD_ACTIONS = ["opened", "synchronize", "reopened"] as const;

const pullSchema = z.object({
    number: z.number().int().positive(),
    head: z.object({ sha, ref, repo: repoRef }),
    base: z.object({ ref, repo: repoRef }),
    author_association: z.string().max(40),
    user: z.object({ type: z.string().max(40) }).nullable()
});

const pushHook = z.object({
    ref,
    after: sha,
    deleted: z.boolean().default(false),
    head_commit: z.object({ id: sha }).nullable().default(null),
    repository: z.object({ full_name: fullName, default_branch: z.string().max(255) })
});

const pullHook = z.object({
    action: z.string().max(40),
    repository: z.object({ full_name: fullName }),
    pull_request: pullSchema
});

const pushEvent = (repoKey: string, at: string, commit: string, main: string): EngineEvent => ({
    facts: { repository: { default_branch: main } },
    repoKey,
    key: `push:${at}:${commit}`,
    name: "push",
    ref: at,
    sha: commit,
    baseRef: null,
    number: null,
    action: null
});

function pullEvent(repoKey: string, pr: z.infer<typeof pullSchema>, action: string): EngineEvent | null {
    const trusted = trustedRun({ event: "pull_request", ref: "", repository: repoKey, payload: { pull_request: pr } });
    if (!trusted) return null;
    return {
        repoKey,
        key: `pull_request:${pr.number}:${pr.head.sha}`,
        name: "pull_request",
        ref: `refs/heads/${pr.head.ref}`,
        sha: pr.head.sha,
        baseRef: pr.base.ref,
        number: pr.number,
        action,
        facts: {
            number: pr.number,
            pull_request: {
                head: { repo: pr.head.repo },
                base: { repo: pr.base.repo },
                author_association: pr.author_association,
                user: pr.user
            }
        }
    };
}

/** The event a webhook delivery is about, or null when it starts nothing. */
export function eventFromWebhook(name: string, payload: unknown): EngineEvent | null {
    if (name === "push") {
        const push = pushHook.safeParse(payload).data;
        if (!push || push.deleted) return null;
        const { full_name: repoKey } = push.repository;
        if (!trustedRun({ event: "push", ref: push.ref, repository: repoKey, payload: push })) return null;
        // An annotated tag's `after` is the tag itself; the commit is beside it.
        return pushEvent(repoKey, push.ref, push.head_commit?.id ?? push.after, push.repository.default_branch);
    }
    if (name !== "pull_request") return null;
    const hook = pullHook.safeParse(payload).data;
    if (!hook || !(HEAD_ACTIONS as readonly string[]).includes(hook.action)) return null;
    return pullEvent(hook.repository.full_name, hook.pull_request, hook.action);
}

/** True for the first time this event is learned. */
async function record(event: EngineEvent, source: "webhook" | "poll"): Promise<boolean> {
    const made = await prisma.runnerEngineEvent.createMany({ data: [{ ...event, source }], skipDuplicates: true });
    if (made.count === 0) return false;
    // Taken now, while GitHub answers. A failed copy is taken again when the run starts.
    void keepCommit(event.repoKey, event.sha).catch((error) =>
        console.error("polaris: could not keep a copy of a commit:", error)
    );
    return true;
}

/** Never throws: the webhook route does not wait for it. */
export async function onEngineWebhook(name: string, raw: string): Promise<void> {
    try {
        const event = eventFromWebhook(name, JSON.parse(raw));
        if (!event) return;
        const on = await prisma.runnerCiState.updateMany({
            where: { repoKey: event.repoKey, engine: true },
            data: { hookAt: new Date() }
        });
        if (on.count > 0) await record(event, "webhook");
    } catch (error) {
        console.error("polaris: could not take in an event:", error);
    }
}

/** How often a repository is asked: rarely while its webhooks arrive. */
const POLL_MS = 2 * 60 * 1000;
const POLL_HOOKED_MS = 15 * 60 * 1000;
const HOOK_FRESH_MS = 60 * 60 * 1000;
const KEEP_EVENTS_MS = 30 * 24 * 60 * 60 * 1000;
const PRUNE_EVERY_MS = 60 * 60 * 1000;

const seenSchema = z.record(z.string());
const repoInfo = z.object({ default_branch: ref });
const branchInfo = z.object({ commit: z.object({ sha }) });
const tagList = z.array(z.object({ name: ref, commit: z.object({ sha }) })).max(100);
const pullList = z.array(pullSchema).max(100);

async function read<T>(repoKey: string, path: string, schema: z.ZodType<T, z.ZodTypeDef, unknown>): Promise<T> {
    const [owner = "", repo = ""] = repoKey.split("/");
    const res = await github({ owner, repo }, path);
    if (!res.ok) throw new Error(`GitHub answered ${res.status}`);
    return schema.parse(await res.json());
}

/** The default branch, the newest tags and the open pull requests, against what
 *  was there last time. The first look only remembers: nothing that predates the
 *  switch is run. */
async function poll(repoKey: string, seen: Record<string, string> | null): Promise<Record<string, string>> {
    const { default_branch: main } = await read(repoKey, "", repoInfo);
    const [branch, tags, pulls] = await Promise.all([
        read(repoKey, `/branches/${main.split("/").map(encodeURIComponent).join("/")}`, branchInfo),
        read(repoKey, "/tags?per_page=100", tagList),
        read(repoKey, "/pulls?state=open&sort=updated&direction=desc&per_page=100", pullList)
    ]);
    const refs: Array<[string, string]> = [
        [`refs/heads/${main}`, branch.commit.sha],
        ...tags.map((tag): [string, string] => [`refs/tags/${tag.name}`, tag.commit.sha])
    ];
    // Tags are remembered past the page they fall off; closed pull requests are not.
    const next = Object.fromEntries(Object.entries(seen ?? {}).filter(([key]) => !key.startsWith("pr/")));
    for (const [at, commit] of refs) {
        next[at] = commit;
        if (seen && seen[at] !== commit) await record(pushEvent(repoKey, at, commit, main), "poll");
    }
    for (const pr of pulls) {
        const at = `pr/${pr.number}`;
        next[at] = pr.head.sha;
        if (!seen || seen[at] === pr.head.sha) continue;
        const event = pullEvent(repoKey, pr, seen[at] ? "synchronize" : "opened");
        if (event) await record(event, "poll");
    }
    return next;
}

let prunedAt = 0;

export async function watchEngineEvents(now = Date.now()): Promise<void> {
    const repos = await prisma.runnerCiState.findMany({ where: { engine: true } });
    for (const repo of repos) {
        const hooked = repo.hookAt !== null && now - repo.hookAt.getTime() < HOOK_FRESH_MS;
        if (repo.seenAt && now - repo.seenAt.getTime() < (hooked ? POLL_HOOKED_MS : POLL_MS)) continue;
        try {
            const seen = seenSchema.safeParse(repo.seen).data ?? null;
            const next = await poll(repo.repoKey, seen);
            await prisma.runnerCiState.update({
                where: { repoKey: repo.repoKey },
                data: { seen: next, seenAt: new Date(now) }
            });
        } catch (error) {
            console.error("polaris: could not look for new events:", error);
        }
    }
    if (now - prunedAt < PRUNE_EVERY_MS) return;
    prunedAt = now;
    await prisma.runnerEngineEvent.deleteMany({ where: { createdAt: { lt: new Date(now - KEEP_EVENTS_MS) } } });
    await pruneCode(
        repos.map((repo) => repo.repoKey),
        now
    );
}
