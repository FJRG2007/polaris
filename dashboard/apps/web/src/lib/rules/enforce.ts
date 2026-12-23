/**
 * Rules held to a pull request: read the change from GitHub, decide it in code
 * and publish the verdict as a check of the commit, with a comment naming what
 * broke. No run, model or review setting is involved, so none of them can skip
 * or soften it.
 *
 * Fail-closed: the check is opened before anything is read, and anything that
 * goes wrong closes it as failed.
 *
 * Server-only.
 */

import { z } from "zod";
import { prisma } from "@polaris/db";
import * as github from "@/lib/github-service";
import { createGate } from "@/lib/concurrency-gate";
import { parseRules, RULES_CHECK_NAME, SESSION_ONLY_KINDS, type Rule } from "@polaris/core";
import { failedVerdict, RULES_COMMENT_MARK, verdictOf, type Verdict } from "@/lib/rules/report";
import { evaluateRules, needsContent, type ChangedFile, type Manifest, type Violation } from "@/lib/rules/evaluate";

const API = "https://api.github.com";
const TIMEOUT_MS = 20_000;
/** GitHub lists at most 3000 files of a pull request. */
const FILE_PAGES = 30;
const PUBLISH_TRIES = 3;
/** The branch rule Polaris creates to make the check required, by name. */
const RULESET_NAME = "Polaris rules";

const pullSchema = z.object({
    number: z.number(),
    state: z.string(),
    changed_files: z.number().optional(),
    head: z.object({ sha: z.string() }),
    base: z.object({ sha: z.string() })
});

const filesSchema = z.array(
    z.object({
        filename: z.string(),
        previous_filename: z.string().optional(),
        status: z.string(),
        additions: z.number(),
        deletions: z.number(),
        patch: z.string().optional()
    })
);

interface Repo {
    readonly owner: string;
    readonly name: string;
    readonly token: string;
}

async function request(repo: Repo, path: string, init: RequestInit = {}, accept = "application/vnd.github+json") {
    return fetch(`${API}/repos/${encodeURIComponent(repo.owner)}/${encodeURIComponent(repo.name)}${path}`, {
        ...init,
        headers: {
            Authorization: `Bearer ${repo.token}`,
            Accept: accept,
            "Content-Type": "application/json",
            "User-Agent": "polaris",
            "X-GitHub-Api-Version": "2022-11-28"
        },
        cache: "no-store",
        signal: AbortSignal.timeout(TIMEOUT_MS)
    });
}

async function read(repo: Repo, path: string): Promise<unknown> {
    const response = await request(repo, path);
    if (!response.ok) throw new Error(`GitHub returned ${response.status} reading the change`);
    return response.json();
}

async function open(fullName: string, permissions: Record<string, "read" | "write">): Promise<Repo | null> {
    const [owner, name] = fullName.split("/");
    if (!owner || !name) return null;
    const token = await github.githubAppInstallationToken(owner, { repositories: [name], permissions });
    return token ? { owner, name, token } : null;
}

/**
 * The rules on a repository, from every account that keeps it in Polaris, or
 * null when none ever wrote one. Throws on a stored list that does not read.
 */
export async function repoRules(fullName: string): Promise<Rule[] | null> {
    const rows = await prisma.agentRepo.findMany({
        // Exact, as GitHub writes it, so every webhook is one indexed read.
        where: { repoFullName: fullName, rules: { not: null } },
        select: { rules: true },
        orderBy: { createdAt: "asc" }
    });
    return rows.length === 0 ? null : rows.flatMap((row) => parseRules(row.rules));
}

async function changedFiles(repo: Repo, number: number): Promise<ChangedFile[]> {
    const files: ChangedFile[] = [];
    for (let page = 1; page <= FILE_PAGES; page++) {
        const batch = filesSchema.parse(await read(repo, `/pulls/${number}/files?per_page=100&page=${page}`));
        files.push(
            ...batch.map((file) => ({
                path: file.filename,
                previousPath: file.previous_filename ?? null,
                status: file.status,
                additions: file.additions,
                deletions: file.deletions,
                patch: file.patch ?? null
            }))
        );
        if (batch.length < 100) break;
    }
    return files;
}

/** A file's text at a commit, or null when it is not there. */
async function contentAt(repo: Repo, path: string, ref: string): Promise<string | null> {
    const encoded = path.split("/").map(encodeURIComponent).join("/");
    const response = await request(repo, `/contents/${encoded}?ref=${ref}`, {}, "application/vnd.github.raw+json");
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`GitHub returned ${response.status} reading ${path}`);
    return response.text();
}

async function violationsOf(repo: Repo, number: number, rules: Rule[]): Promise<Violation[]> {
    const pull = pullSchema.parse(await read(repo, `/pulls/${number}`));
    const files = await changedFiles(repo, number);
    if (pull.changed_files !== undefined && files.length < pull.changed_files)
        throw new Error(`GitHub listed ${files.length} of ${pull.changed_files} changed files`);
    const manifests = new Map<string, Manifest>();
    const wanted = rules.some((rule) => rule.kind === "dependency") ? files.filter(needsContent) : [];
    if (wanted.length > 0) {
        // Against where the branch left the base, so what the base gained or
        // lost since is not counted as this change's.
        const compared = z
            .object({ merge_base_commit: z.object({ sha: z.string() }) })
            .parse(await read(repo, `/compare/${pull.base.sha}...${pull.head.sha}?per_page=1`));
        for (const file of wanted)
            manifests.set(file.path, {
                before:
                    file.status === "added"
                        ? null
                        : await contentAt(repo, file.previousPath ?? file.path, compared.merge_base_commit.sha),
                after: await contentAt(repo, file.path, pull.head.sha)
            });
    }
    return evaluateRules(rules, { files, manifests });
}

/**
 * The verdict of one commit. A check belongs to the commit, so every open pull
 * request with this head counts: opening a second one with a smaller diff must
 * not turn the check green for the first.
 */
async function commitViolations(repo: Repo, sha: string, number: number, rules: Rule[]): Promise<Violation[]> {
    const sharing = z.array(pullSchema).parse(await read(repo, `/commits/${sha}/pulls?per_page=100`));
    const numbers = new Set([number]);
    for (const pull of sharing) if (pull.state === "open" && pull.head.sha === sha) numbers.add(pull.number);
    const all = new Map<string, Violation>();
    for (const one of numbers)
        for (const violation of await violationsOf(repo, one, rules)) {
            const key = `${violation.rule.id}\n${violation.rule.name}`;
            const held = all.get(key);
            all.set(key, held ? { ...held, where: [...new Set([...held.where, ...violation.where])] } : violation);
        }
    return [...all.values()];
}

async function publish(repo: Repo, sha: string, verdict: Verdict | null): Promise<void> {
    for (let attempt = 1; attempt <= PUBLISH_TRIES; attempt++) {
        const { status } = await github.publishCheck({
            owner: repo.owner,
            repo: repo.name,
            sha,
            name: RULES_CHECK_NAME,
            token: repo.token,
            ...(verdict
                ? {
                      status: "completed" as const,
                      conclusion: verdict.passed ? ("success" as const) : ("failure" as const),
                      title: verdict.title,
                      summary: verdict.body
                  }
                : { status: "in_progress" as const, summary: "Checking the rules" })
        });
        if (status === 200 || status === 201) return;
        console.error(`[rules] ${repo.owner}/${repo.name}@${sha}: GitHub answered ${status} to the check`);
    }
}

/** Keep one comment on the pull request saying what is broken. A passing pull
 *  request that never had one gets none. */
async function comment(repo: Repo, number: number, verdict: Verdict): Promise<void> {
    const handle = await github.githubAppHandle();
    let existing: number | null = null;
    for (let page = 1; page <= 10 && existing === null; page++) {
        const batch = z
            .array(
                z.object({
                    id: z.number(),
                    body: z.string().nullish(),
                    user: z.object({ login: z.string(), type: z.string() }).nullish()
                })
            )
            .parse(await read(repo, `/issues/${number}/comments?per_page=100&page=${page}`));
        existing =
            batch.find(
                (row) =>
                    row.user?.type === "Bot" &&
                    (!handle || row.user.login.startsWith(handle)) &&
                    row.body?.startsWith(RULES_COMMENT_MARK)
            )?.id ?? null;
        if (batch.length < 100) break;
    }
    if (existing === null && verdict.passed) return;
    const body = JSON.stringify({ body: `${RULES_COMMENT_MARK}\n### Polaris rules\n\n${verdict.body}` });
    const response =
        existing === null
            ? await request(repo, `/issues/${number}/comments`, { method: "POST", body })
            : await request(repo, `/issues/comments/${existing}`, { method: "PATCH", body });
    if (!response.ok) throw new Error(`GitHub returned ${response.status} writing the comment`);
}

async function enforce(fullName: string, number: number): Promise<void> {
    let rules: Rule[] | null = null;
    let unread: string | null = null;
    try {
        const all = await repoRules(fullName);
        rules = all && all.filter((rule) => !SESSION_ONLY_KINDS.includes(rule.kind));
    } catch (error) {
        console.error(`[rules] ${fullName}: the stored rules could not be read:`, error);
        unread = "The saved rules could not be read. Save them again in Polar.";
    }
    if (rules === null && unread === null) return;
    const repo = await open(fullName, { contents: "read", pull_requests: "write", checks: "write" });
    if (!repo) return;

    // A push while reading would put one head's verdict on another: read again,
    // and fail a head that never holds still.
    for (let attempt = 1; attempt <= 3; attempt++) {
        const pull = pullSchema.parse(await read(repo, `/pulls/${number}`));
        if (pull.state !== "open") return;
        const sha = pull.head.sha;
        await publish(repo, sha, null);
        let verdict: Verdict;
        try {
            verdict =
                rules === null
                    ? failedVerdict(unread!)
                    : verdictOf(await commitViolations(repo, sha, number, rules), rules.length);
            const after = pullSchema.parse(await read(repo, `/pulls/${number}`));
            if (after.head.sha !== sha) {
                await publish(repo, sha, failedVerdict("The branch moved while it was being read."));
                continue;
            }
        } catch (error) {
            console.error(`[rules] ${fullName}#${number}: could not check:`, error);
            verdict = failedVerdict(error instanceof Error ? error.message : "The change could not be read.");
        }
        await publish(repo, sha, verdict);
        await comment(repo, number, verdict).catch((error) =>
            console.error(`[rules] ${fullName}#${number}: could not comment:`, error)
        );
        return;
    }
}

const queues = new Map<string, Promise<void>>();
/** How many pull requests are read at once, so a burst of webhooks waits in
 *  line rather than spending the memory and GitHub's rate limit together. */
const gate = createGate(8);

/** Check one pull request. One at a time per pull request, so an older answer
 *  cannot land after a newer one. Never throws. */
export function enforcePull(fullName: string, number: number): Promise<void> {
    const key = `${fullName.toLowerCase()}#${number}`;
    const next = (queues.get(key) ?? Promise.resolve())
        .then(() => gate.run(() => enforce(fullName, number)))
        .catch((error) => console.error(`[rules] ${key}: could not check:`, error));
    queues.set(key, next);
    void next.then(() => {
        if (queues.get(key) === next) queues.delete(key);
    });
    return next;
}

const eventSchema = z.object({
    action: z.string(),
    repository: z.object({ full_name: z.string() }),
    pull_request: z.object({ number: z.number() }),
    changes: z.object({ base: z.unknown().optional() }).optional()
});

/** A `pull_request` webhook. Forks and the agent's own pull requests included:
 *  checking runs none of their code. */
export function enforcePullEvent(payload: unknown): Promise<void> {
    const event = eventSchema.safeParse(payload);
    if (!event.success) return Promise.resolve();
    const { action, changes, repository, pull_request } = event.data;
    const changed =
        ["opened", "synchronize", "reopened", "ready_for_review"].includes(action) ||
        (action === "edited" && changes?.base !== undefined);
    return changed ? enforcePull(repository.full_name, pull_request.number) : Promise.resolve();
}

/** Every open pull request again, for rules that just changed. */
export async function enforceOpenPulls(fullName: string): Promise<void> {
    try {
        const repo = await open(fullName, { pull_requests: "read" });
        if (!repo) return;
        for (let page = 1; page <= 10; page++) {
            const pulls = z.array(pullSchema).parse(await read(repo, `/pulls?state=open&per_page=100&page=${page}`));
            for (const pull of pulls) await enforcePull(fullName, pull.number);
            if (pulls.length < 100) break;
        }
    } catch (error) {
        console.error(`[rules] ${fullName}: could not check the open pull requests:`, error);
    }
}

// --- Making GitHub require the check ----------------------------------------------

export type RequiredState = { required: boolean } | { error: string };

async function rulesetId(repo: Repo): Promise<number | null> {
    const list = z
        .array(z.object({ id: z.number(), name: z.string() }))
        .parse(await read(repo, "/rulesets?per_page=100&includes_parents=false"));
    return list.find((row) => row.name === RULESET_NAME)?.id ?? null;
}

async function refusal(response: Response): Promise<string> {
    const body = (await response.json().catch(() => null)) as { message?: unknown } | null;
    return typeof body?.message === "string" ? body.message : `GitHub returned ${response.status}`;
}

/**
 * Whether the default branch requires the check, and changing that. With it on,
 * GitHub itself refuses a merge or a direct push that has not passed, with
 * nobody allowed past. `want` absent only asks.
 */
export async function requireRulesCheck(fullName: string, want?: boolean): Promise<RequiredState> {
    try {
        const repo = await open(fullName, { administration: want === undefined ? "read" : "write" });
        if (!repo) return { error: "Polaris has no GitHub App installation for this repository." };
        const id = await rulesetId(repo);
        if (want === undefined || want === (id !== null)) return { required: id !== null };
        const appId = await github.githubAppId();
        const response = want
            ? await request(repo, "/rulesets", {
                  method: "POST",
                  body: JSON.stringify({
                      name: RULESET_NAME,
                      target: "branch",
                      enforcement: "active",
                      bypass_actors: [],
                      conditions: { ref_name: { include: ["~DEFAULT_BRANCH"], exclude: [] } },
                      rules: [
                          {
                              type: "required_status_checks",
                              parameters: {
                                  strict_required_status_checks_policy: false,
                                  required_status_checks: [
                                      { context: RULES_CHECK_NAME, ...(appId ? { integration_id: appId } : {}) }
                                  ]
                              }
                          }
                      ]
                  })
              })
            : await request(repo, `/rulesets/${id}`, { method: "DELETE" });
        if (!response.ok) return { error: await refusal(response) };
        return { required: want };
    } catch (error) {
        return { error: error instanceof Error ? error.message : "GitHub could not be asked." };
    }
}
