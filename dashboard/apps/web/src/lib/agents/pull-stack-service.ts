/**
 * The stack of one pull request on GitHub, read and merged with the person's
 * own sign-in and no other, so their own permission decides. Server-only.
 *
 * REST: docs.github.com/en/rest/pulls/pulls
 */

import { z } from "zod";
import * as stack from "./pull-stack";
import { mergePullRequest, type MergeMethod } from "@/lib/github-service";

const API = "https://api.github.com";
const TIMEOUT_MS = 15_000;
/** Pages of a hundred open pull requests before giving up. */
const PAGES = 10;

const pullSchema = z.object({
    number: z.number().int(),
    title: z.string(),
    draft: z.boolean().optional(),
    state: z.string(),
    merged_at: z.string().nullish(),
    base: z.object({ ref: z.string() }),
    head: z.object({
        ref: z.string(),
        sha: z.string(),
        repo: z.object({ full_name: z.string() }).nullish()
    })
});

export interface StackRepo {
    readonly owner: string;
    readonly repo: string;
    readonly token: string;
}

export interface StackView {
    readonly trunk: string;
    readonly plan: stack.StackPlan;
}

const root = ({ owner, repo }: StackRepo): string =>
    `${API}/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

const headers = (token: string): Record<string, string> => ({
    Authorization: `Bearer ${token}`,
    Accept: "application/vnd.github+json",
    "X-GitHub-Api-Version": "2022-11-28"
});

async function get(target: StackRepo, path: string): Promise<unknown> {
    const res = await fetch(`${root(target)}${path}`, {
        headers: headers(target.token),
        cache: "no-store",
        signal: AbortSignal.timeout(TIMEOUT_MS)
    });
    if (!res.ok) throw new Error(`The code host answered ${res.status}.`);
    return res.json();
}

function factOf(target: StackRepo, pull: z.infer<typeof pullSchema>): stack.StackFact {
    const own = `${target.owner}/${target.repo}`.toLowerCase();
    return {
        number: pull.number,
        title: pull.title,
        base: pull.base.ref,
        head: pull.head.ref,
        headSha: pull.head.sha,
        fork: pull.head.repo?.full_name.toLowerCase() !== own,
        draft: pull.draft === true,
        state: pull.state === "open" ? "open" : pull.merged_at ? "merged" : "closed"
    };
}

async function openPulls(target: StackRepo): Promise<stack.StackFact[] | null> {
    const found: stack.StackFact[] = [];
    try {
        for (let page = 1; page <= PAGES; page += 1) {
            const rows = z
                .array(pullSchema)
                .parse(await get(target, `/pulls?state=open&per_page=100&page=${page}`));
            found.push(...rows.map((row) => factOf(target, row)));
            if (rows.length < 100) return found;
        }
    } catch {
        return null;
    }
    // Part of a list could hide a second child.
    return null;
}

/** The chain under pull request `number`, or null when GitHub would not say. */
export async function readStack(target: StackRepo, number: number): Promise<StackView | null> {
    try {
        const trunk = z
            .object({ default_branch: z.string().min(1) })
            .parse(await get(target, "")).default_branch;
        const pulls = await openPulls(target);
        if (!pulls) return null;
        if (!pulls.some((pull) => pull.number === number))
            pulls.push(factOf(target, pullSchema.parse(await get(target, `/pulls/${number}`))));
        let plan = stack.planStack(pulls, number, trunk);
        if (!plan.ok && plan.reason === "gap" && plan.branch) {
            // Say it was a closed link when that is what is missing.
            const head = encodeURIComponent(`${target.owner}:${plan.branch}`);
            const closed = z
                .array(pullSchema)
                .parse(await get(target, `/pulls?state=closed&head=${head}&per_page=5`));
            plan = stack.planStack(
                [...pulls, ...closed.map((row) => factOf(target, row))],
                number,
                trunk
            );
        }
        return { trunk, plan };
    } catch {
        return null;
    }
}

async function retarget(
    target: StackRepo,
    number: number,
    base: string
): Promise<stack.StackAnswer> {
    try {
        const res = await fetch(`${root(target)}/pulls/${number}`, {
            method: "PATCH",
            headers: { ...headers(target.token), "Content-Type": "application/json" },
            body: JSON.stringify({ base }),
            cache: "no-store",
            signal: AbortSignal.timeout(TIMEOUT_MS)
        });
        if (res.ok) return { ok: true };
        const said = z.object({ message: z.string() }).safeParse(await res.json().catch(() => null));
        return { ok: false, message: said.success ? said.data.message.slice(0, 500) : "" };
    } catch {
        return { ok: false, message: "" };
    }
}

/**
 * Merge the chain the person confirmed, each at the head they saw. Refused
 * outright, with nothing changed, when it is not the chain that is there now.
 */
export async function mergeStack(
    target: StackRepo,
    number: number,
    confirmed: readonly { readonly number: number; readonly headSha: string }[],
    method: MergeMethod
): Promise<stack.StackRun> {
    const stopped = (reason: "moved" | "unreachable"): stack.StackRun => ({
        merged: [],
        stopped: { number, reason, message: "" }
    });
    const view = await readStack(target, number);
    if (!view) return stopped("unreachable");
    const { plan, trunk } = view;
    if (
        !plan.ok ||
        plan.chain.length !== confirmed.length ||
        plan.chain.some(
            (link, index) =>
                link.number !== confirmed[index]!.number ||
                link.headSha !== confirmed[index]!.headSha
        )
    )
        return stopped("moved");
    return stack.runStack(
        {
            read: () => openPulls(target),
            retarget: (pull, base) => retarget(target, pull, base),
            merge: async (pull, sha) => {
                const result = await mergePullRequest(
                    target.owner,
                    target.repo,
                    pull,
                    { method, sha },
                    target.token
                );
                return result.ok ? { ok: true } : { ok: false, message: result.message };
            }
        },
        plan.chain,
        trunk
    );
}
