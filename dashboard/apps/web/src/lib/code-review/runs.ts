/**
 * The runs of the repositories code review is connected to, a page at a time,
 * newest first.
 *
 * Server-only.
 */

import { z } from "zod";
import { prisma, type Prisma } from "@polaris/db";
import { compatModelOf } from "@/lib/agents/repo-model";
import { parseGateSteps } from "@/lib/agents/agent-gate";
import { polarScope, type PolarOrg } from "@/lib/polar/shelf";
import { catalogFacts } from "@/lib/agents/repo-model-service";
import { RUN_TITLE_MAX } from "@/lib/agents/agent-run-service";
import { providerForModel } from "@/lib/agents/agent-providers";
import { githubAppInstallationToken } from "@/lib/github-service";
import { modelProviderName } from "@/lib/agents/model-key-providers";
import type { AgentExecution, AgentRunState, AgentTrigger } from "@polaris/core";
import { RUN_STATE_FILTERS, type ReviewRun, type RunStateFilter } from "./run-list";

export const RUNS_PAGE = 30;
const RUNS_PAGE_MAX = 200;

export const runsQuerySchema = z.object({
    cursor: z.string().uuid().nullable(),
    query: z.string().max(120).default(""),
    repoId: z.string().uuid().nullable().default(null),
    state: z.enum(RUN_STATE_FILTERS).default("all"),
    /** One run, from a notification's link. */
    runId: z.string().uuid().nullable().default(null),
    limit: z.number().int().min(1).max(RUNS_PAGE_MAX).optional()
});
export type RunsQuery = z.infer<typeof runsQuerySchema>;

export interface RunsPage {
    items: ReviewRun[];
    next: string | null;
}

/** The page of each provider that adds credit, by the prefix of its models: the
 *  ones the run's own report links to (`agent-runtime/utils/runErrorRenderer`). */
const TOP_UP_URLS: Readonly<Record<string, string>> = {
    deepseek: "https://platform.deepseek.com/top_up",
    anthropic: "https://console.anthropic.com/settings/billing",
    openai: "https://platform.openai.com/account/billing",
    google: "https://aistudio.google.com/usage",
    opencode: "https://opencode.ai/zen",
    xai: "https://console.x.ai/team/default/billing",
    openrouter: "https://openrouter.ai/settings/credits"
};

const STATES: Readonly<Record<RunStateFilter, AgentRunState[] | null>> = {
    all: null,
    active: ["queued", "running"],
    succeeded: ["succeeded"],
    failed: ["failed"],
    cancelled: ["cancelled"]
};

function searchFor(text: string): Prisma.AgentRunWhereInput {
    const number = /^#?(\d{1,9})$/.exec(text)?.[1];
    const contains = { contains: text, mode: "insensitive" as const };
    return {
        OR: [
            { title: contains },
            { repo: { repoFullName: contains } },
            ...(number ? [{ prNumber: Number(number) }, { issueNumber: Number(number) }] : [])
        ]
    };
}

export async function reviewRunsPage(
    userId: string,
    org: PolarOrg | undefined,
    input: RunsQuery
): Promise<RunsPage> {
    const scope = polarScope(org);
    if (!scope) return { items: [], next: null };
    const size = input.limit ?? RUNS_PAGE;
    const states = STATES[input.state];
    const text = input.query.trim();
    // A notification opens its run whichever workspace is open.
    const where: Prisma.AgentRunWhereInput = input.runId
        ? { id: input.runId, repo: { ownerId: userId } }
        : {
              repo: { ownerId: userId, ...scope },
              ...(input.repoId ? { repoId: input.repoId } : {}),
              ...(states ? { state: { in: states } } : {}),
              ...(text ? searchFor(text) : {})
          };
    const rows = await prisma.agentRun.findMany({
        where,
        orderBy: [{ createdAt: "desc" }, { id: "desc" }],
        ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
        take: size + 1,
        select: {
            id: true,
            repoId: true,
            trigger: true,
            execution: true,
            state: true,
            heldUntil: true,
            model: true,
            accountName: true,
            title: true,
            issueNumber: true,
            prNumber: true,
            githubRunId: true,
            createdAt: true,
            startedAt: true,
            finishedAt: true,
            failureKind: true,
            error: true,
            gateSteps: true,
            repo: { select: { repoFullName: true, pool: { select: { name: true } } } }
        }
    });
    const page = rows.slice(0, size);
    const { names } = await catalogFacts([...new Set(page.map((row) => row.model))]);
    void fillTitles(page).catch((error) =>
        console.error("polaris: could not read the titles of older runs:", error)
    );
    return {
        items: page.map((row) => ({
            id: row.id,
            repoId: row.repoId,
            repoFullName: row.repo.repoFullName,
            trigger: row.trigger as AgentTrigger,
            execution: row.execution as AgentExecution,
            poolName: row.execution === "runners" ? (row.repo.pool?.name ?? null) : null,
            state: row.state as AgentRunState,
            heldUntil: row.state === "queued" ? (row.heldUntil?.toISOString() ?? null) : null,
            model:
                names[row.model] ??
                compatModelOf(row.model)?.split("/").slice(1).join("/") ??
                row.model,
            accountName: row.accountName,
            provider: providerOf(row.model),
            number: row.prNumber ?? row.issueNumber,
            isPull: row.prNumber !== null,
            title: row.title,
            githubRunId: row.githubRunId,
            createdAt: row.createdAt.toISOString(),
            startedAt: row.startedAt?.toISOString() ?? null,
            finishedAt: row.finishedAt?.toISOString() ?? null,
            failureKind: row.failureKind,
            error: row.error,
            gateSteps: parseGateSteps(row.gateSteps)
        })),
        next: rows.length > size ? (page.at(-1)?.id ?? null) : null
    };
}

function providerOf(model: string): ReviewRun["provider"] {
    const through = compatModelOf(model)?.split("/")[0];
    if (through) return { name: modelProviderName(through), topUpUrl: null };
    const provider = providerForModel(model);
    if (!provider) return null;
    return { name: provider.name, topUpUrl: TOP_UP_URLS[provider.modelPrefix] ?? null };
}

/** How many titles one page asks GitHub for, and the ones this process already asked. */
const TITLES_AT_ONCE = 10;
const ASKED_MAX = 5_000;
const asked = new Set<string>();
const titleSchema = z.object({ title: z.string() });

/**
 * Runs from before titles were kept, given theirs. Behind the page rather than
 * in front of it: the row shows its number meanwhile, and each pull request is
 * asked about once.
 */
async function fillTitles(
    rows: readonly {
        repoId: string;
        title: string | null;
        prNumber: number | null;
        issueNumber: number | null;
        repo: { repoFullName: string };
    }[]
): Promise<void> {
    const wanted = new Map<string, { repoId: string; name: string; number: number }>();
    for (const row of rows) {
        const number = row.prNumber ?? row.issueNumber;
        const key = `${row.repoId}:${number}`;
        if (row.title !== null || number === null || asked.has(key)) continue;
        wanted.set(key, { repoId: row.repoId, name: row.repo.repoFullName, number });
        if (wanted.size === TITLES_AT_ONCE) break;
    }
    if (asked.size > ASKED_MAX) asked.clear();
    for (const key of wanted.keys()) asked.add(key);
    await Promise.all(
        [...wanted.values()].map(async ({ repoId, name, number }) => {
            const [owner, repo] = name.split("/");
            const token = await githubAppInstallationToken(owner).catch(() => null);
            if (!token || !owner || !repo) return;
            // GitHub answers for a pull request here too: it is an issue with a branch.
            const response = await fetch(
                `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/issues/${number}`,
                {
                    headers: {
                        Authorization: `Bearer ${token}`,
                        Accept: "application/vnd.github+json",
                        "User-Agent": "polaris",
                        "X-GitHub-Api-Version": "2022-11-28"
                    },
                    cache: "no-store",
                    signal: AbortSignal.timeout(10_000)
                }
            ).catch(() => null);
            if (!response?.ok) return;
            const parsed = titleSchema.safeParse(await response.json().catch(() => null));
            if (!parsed.success) return;
            await prisma.agentRun.updateMany({
                where: { repoId, title: null, OR: [{ prNumber: number }, { issueNumber: number }] },
                data: { title: parsed.data.title.slice(0, RUN_TITLE_MAX) }
            });
        })
    );
}
