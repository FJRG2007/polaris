"use server";

/**
 * Agents app server actions.
 *
 * An agent works inside somebody's repository with credentials Polaris holds, so
 * every action re-validates its input and re-checks the connection rather than
 * trusting what the form last saw: the page may have been open since before a
 * permission was revoked, a runner pool was deleted, or a repository was made
 * public.
 */

import { repoCuesSchema } from "@/lib/agents/session-cues";
import { previewCommandSchema } from "@/lib/agents/session-preview-command";
import { roleAgentsSchema, storeRoleAgents } from "@/lib/agents/agent-roles";
import { z } from "zod";
import { prisma } from "@polaris/db";
import { revalidatePath } from "next/cache";
import { requirePermission } from "@/lib/session";
import { polarShelfOrg } from "@/lib/polar/shelf";
import type { GithubRepo } from "@/lib/github-service";
import { listReposForUser } from "@/lib/github-access";
import {
    githubInstallGapForRepo,
    installGapMessage,
    type GithubInstallGap
} from "@/lib/github-app-reach";
import { providersFor } from "@/lib/agents/model-keys";
import { polarAccessFor } from "@/lib/polar/access";
import { polarModelOptions } from "@/lib/polar/models";
import { instanceModelSlug } from "@/lib/agents/repo-model";
import { MODEL_GROUP_PROVIDER } from "@/lib/polar/groups/shared";
import { groupOption, listModelGroups } from "@/lib/polar/groups/store";
import { dispatchRun } from "@/lib/agents/agent-dispatch";
import { pauseAgentRuns, resumeAgentRuns } from "@/lib/agents/agent-pause";
import type { PickerModel } from "@/components/model-picker";
import { syncRepoWorkflow } from "@/lib/agents/agent-workflow";
import { listCatalogModels } from "@/lib/agents/model-catalog";
import { firstModelOf } from "@/lib/agents/model-default";
import { tryRunNow } from "@/lib/agents/limit-hold";
import { cancelServerRun } from "@/lib/agents/server-run-slots";
import { pickerRepoList, pickerRepoSearch } from "@/lib/github-repo-picker";
import { finishAgentRun, getAgentRun } from "@/lib/agents/agent-run-service";
import { modelProviders, providerForModel } from "@/lib/agents/agent-providers";
import { getTranslations } from "@/lib/i18n/request";
import type { NamespaceKey } from "@/lib/i18n/types";
import { reviewRunsPage, runsQuerySchema, type RunsPage } from "@/lib/code-review/runs";
import { repoModelChoices, type RepoModelChoices } from "@/lib/agents/repo-model-service";
import { agentText, knownAgentText } from "@/lib/agents/words";

type AgentsKey = NamespaceKey<"agents">;

/** A reply in the reader's language. */
async function say(key: AgentsKey, values?: Record<string, string | number>): Promise<string> {
    return (await getTranslations("agents"))(key, values);
}

/** What went wrong, in the reader's words: a sentence the agent services wrote is
 *  translated, anything else (GitHub's own answer) passes through. */
async function failure(caught: unknown, fallback: AgentsKey): Promise<string> {
    const t = await getTranslations("agents");
    return caught instanceof Error ? agentText(t, caught.message) : t(fallback);
}

/** The first thing a schema refused, in the reader's words. A sentence the shared
 *  schemas do not write is Zod's own English, so `fallback` stands in for it. */
async function schemaSay(message: string | undefined, fallback: AgentsKey): Promise<string> {
    const t = await getTranslations("agents");
    return (message ? knownAgentText(t, message) : null) ?? t(fallback);
}

/** A warning from writing the workflow file, in the reader's words. */
async function warningText(error: string | undefined): Promise<{ warning?: string }> {
    return error ? { warning: agentText(await getTranslations("agents"), error) } : {};
}
import {
    inheritedConfig,
    listAgentDefaults,
    policyForNewRepo,
    saveAgentDefaults,
    savedReviewTiers,
    repoScopes,
    type AgentDefaultsView
} from "@/lib/agents/agent-defaults-service";
import {
    defaultConfigFor,
    getAgentRepo,
    poolsServing,
    removeAgentRepo,
    seedDefaultAutomations,
    setAgentRepoEnabled,
    upsertAgentRepo
} from "@/lib/agents/agent-repo-service";
import {
    agentDefaultsSchema,
    agentRepoConfigSchema,
    enableAgentRepoSchema,
    manualAgentRunSchema,
    policyAllowsVisibility,
    repoFullNameSchema,
    resolveReview,
    type AgentPolicy,
    type ResolvedReview,
    type AgentRepoConfigInput,
    type AgentTrigger,
    type ExecutionAdvice
} from "@polaris/core";

const AGENTS_PATH = "/polar/code-review";

/**
 * Whether a repository may be pointed at the pool a form names: one of this
 * account's own, the one it already uses, or the one the tiers above hand it.
 * Any other id is somebody else's pool.
 */
async function mayUsePool(
    userId: string,
    repoFullName: string,
    config: Pick<AgentRepoConfigInput, "execution" | "poolId">,
    current?: string | null
): Promise<boolean> {
    const { execution, poolId } = config;
    if (execution !== "runners" || !poolId || poolId === current) return true;
    const own = await prisma.runnerPool.findFirst({
        where: { id: poolId, ownerId: userId },
        select: { id: true }
    });
    return Boolean(own) || (await inheritedConfig(userId, repoFullName)).poolId === poolId;
}

/**
 * Every model a connected provider serves, for the picker.
 *
 * Narrowed to the connected providers rather than served whole: offering a model
 * nothing here holds a key for is offering a run that cannot start. An empty
 * result is normal - no provider connected, or a deployment that has not reached
 * the catalog yet - and the picker takes free text in that case.
 */
export async function agentModelChoices(): Promise<PickerModel[]> {
    const user = await requirePermission("agents.manage");
    const [providers, groups] = await Promise.all([providersFor(user.id), modelGroupChoices(user.id)]);
    const prefixes = modelProviders()
        .filter((provider) => providers.includes(provider.slug))
        .map((provider) => provider.modelPrefix);
    if (prefixes.length === 0) return groups;
    const models = await listCatalogModels(prefixes);
    return [...groups, ...models.map((model) => ({
        slug: model.slug,
        provider: model.provider,
        name: model.name,
        contextTokens: model.contextTokens,
        reasoning: model.reasoning,
        costInput: model.costInput
    }))];
}

/** The person's model groups as the picker's rows, stored as a model this
 *  instance serves; none without Polar, which serves it. */
async function modelGroupChoices(userId: string): Promise<PickerModel[]> {
    if (!(await polarAccessFor(userId)).use) return [];
    const [groups, options] = await Promise.all([listModelGroups(userId), polarModelOptions(userId)]);
    const polarWords = await getTranslations("polar");
    return groups.flatMap((group) => {
        const slug = instanceModelSlug(MODEL_GROUP_PROVIDER, group.id);
        if (!slug) return [];
        const option = groupOption(group, options, polarWords("modelGroups.title"));
        return {
            slug,
            provider: option.providerName,
            name: option.name,
            contextTokens: option.contextTokens,
            reasoning: option.reasoning,
            costInput: null
        };
    });
}

/**
 * Every model source this person has - keys, the Claude and ChatGPT plans,
 * machines, servers - for a repository's model picker, with the ones a
 * repository run cannot use marked and the model each choice stores.
 */
export async function repoModelChoicesAction(): Promise<RepoModelChoices> {
    const user = await requirePermission("agents.manage");
    return repoModelChoices(user.id, await polarShelfOrg(user));
}

/** Repositories this person can reach, for the picker. Asked as them, never with
 *  the instance's credentials: a repository list is personal. */
export async function listAgentRepoChoices(): Promise<{
    connected: boolean;
    login: string | null;
    repos: GithubRepo[];
}> {
    const user = await requirePermission("agents.manage");
    return pickerRepoList(user.id);
}

/** Anything the account's own list does not hold, looked up on GitHub as the
 *  operator types. */
export async function searchAgentRepoChoices(
    query: string,
    owner?: string
): Promise<{ repos: GithubRepo[] }> {
    const user = await requirePermission("agents.manage");
    return { repos: await pickerRepoSearch(user.id, query, { installGaps: true, owner }) };
}

/**
 * Everything the repository form needs once a repository is picked.
 *
 * One call rather than four, because none of it is answerable before the
 * repository is known and all of it is needed the moment it is: what Polaris
 * advises, which pools could serve it, which model providers are connected, what
 * the tiers above it already decided, and whether those tiers allow a repository
 * of this visibility at all.
 */
export async function adviseRepoAction(input: unknown): Promise<{
    advice?: ExecutionAdvice;
    pools?: Array<{ id: string; name: string }>;
    /** Every pool this person has, so a repository no pool covers yet still says
     *  which machines exist rather than only that none does. */
    allPools?: Array<{ id: string; name: string }>;
    providers?: string[];
    defaults?: AgentRepoConfigInput;
    policy?: AgentPolicy;
    /** What each automatic-review setting resolves to above this repository. */
    review?: ResolvedReview;
    /** The GitHub App is why this repository cannot be reached, found now
     *  rather than at the save. */
    githubGap?: GithubInstallGap;
    error?: string;
}> {
    const user = await requirePermission("agents.manage");
    const parsed = z
        .object({ repoFullName: repoFullNameSchema, isPrivate: z.boolean() })
        .safeParse(input);
    if (!parsed.success) return { error: await say("text.pickRepository") };

    const [pools, allPools, providers, policy, gap, reviewTiers] = await Promise.all([
        poolsServing(user.id, parsed.data.repoFullName),
        prisma.runnerPool.findMany({
            where: { ownerId: user.id, enabled: true },
            select: { id: true, name: true },
            orderBy: { name: "asc" }
        }),
        providersFor(user.id),
        policyForNewRepo(user.id, parsed.data.repoFullName),
        githubInstallGapForRepo(user.id, parsed.data.repoFullName),
        savedReviewTiers(user.id, { repoFullName: parsed.data.repoFullName, review: null })
    ]);

    // The first connected provider's model is only a starting point; the tiers
    // above may name one, and `defaultConfigFor` lets them win.
    const firstModel = firstModelOf(providers);
    const { advice, ...defaults } = await defaultConfigFor(
        user.id,
        parsed.data.repoFullName,
        parsed.data.isPrivate,
        firstModel
    );

    return {
        advice,
        pools: pools.map((pool) => ({ id: pool.id, name: pool.name })),
        allPools,
        providers,
        defaults,
        policy,
        review: resolveReview(...reviewTiers),
        ...(gap ? { githubGap: gap } : {})
    };
}

/** Why the GitHub App keeps this person from `repoFullName`, as the sentence and
 *  the step that fixes it, or null when it does not. */
async function installGap(
    userId: string,
    repoFullName: string
): Promise<{ error: string; githubGap: GithubInstallGap } | null> {
    const gap = await githubInstallGapForRepo(userId, repoFullName);
    if (!gap) return null;
    const message = installGapMessage(gap, repoFullName);
    return { error: await say(message.key, message.values), githubGap: gap };
}

export async function enableRepoAction(
    input: unknown
): Promise<{ error?: string; warning?: string; githubGap?: GithubInstallGap }> {
    const user = await requirePermission("agents.manage");
    const parsed = enableAgentRepoSchema.extend({ isPrivate: z.boolean() }).safeParse(input);
    if (!parsed.success)
        return { error: await schemaSay(parsed.error.issues[0]?.message, "errors.checkSettings") };

    // The form's repository is a claim, not proof. Runs dispatch with the
    // instance's App installation token, which reaches every repository the App
    // is installed on - so without this, anybody holding `agents.manage` (which
    // `member` holds by default) could point a push-capable agent at a repository
    // they cannot even read. Checked against what this person's own linked GitHub
    // account sees, and the visibility is taken from GitHub rather than from the
    // form for the same reason: it decides the default shell policy.
    const reachable = await listReposForUser(user.id).catch(() => null);
    if (!reachable) return { error: await say("errors.accessUnchecked") };
    const match = reachable.find(
        (repo) => repo.fullName.toLowerCase() === parsed.data.repoFullName.toLowerCase()
    );
    // The usual reason an account that sees a repository on GitHub cannot reach
    // it here is that Polaris's App is not installed on its owner, or not given
    // this repository: say so, with the button, rather than "unreachable".
    if (!match) {
        return (
            (await installGap(user.id, parsed.data.repoFullName)) ?? {
                error: await say("errors.unreachableRepo")
            }
        );
    }

    // A model whose provider is not connected produces a run that starts, asks for
    // a key, and fails. Refusing here costs a sentence instead of a failed run.
    const provider = providerForModel(parsed.data.config.model);
    if (provider && !(await providersFor(user.id)).includes(provider.slug)) {
        return { error: await say("errors.connectProvider", { provider: provider.name }) };
    }

    // The visibility comes from GitHub rather than from the form, so this is the
    // real answer to a switch somebody set deliberately. Enabling a repository
    // the tiers above have turned off would produce one that looks enabled and
    // never runs.
    const policy = await policyForNewRepo(user.id, match.fullName);
    if (!policyAllowsVisibility(policy, match.private)) {
        return {
            error: match.private ? await say("errors.privateOff") : await say("errors.publicOff")
        };
    }

    if (!(await mayUsePool(user.id, match.fullName, parsed.data.config)))
        return { error: await say("errors.poolNotYours") };

    let repoId: string;
    try {
        const saved = await upsertAgentRepo(
            user.id,
            {
                repoFullName: match.fullName,
                installationId: parsed.data.installationId,
                isPrivate: match.private,
                config: parsed.data.config
            },
            await polarShelfOrg(user)
        );
        if (!saved) return { error: await say("errors.repoOtherWorkspace") };
        repoId = saved.id;
        // A repository with no rules answers a mention and nothing else, so
        // somebody who just added one and opened an issue would wait for a run
        // that was never going to happen. Only on the first save: rules somebody
        // deleted stay deleted.
        if (saved.created) await seedDefaultAutomations(saved.id);
    } catch (caught) {
        return { error: await failure(caught, "errors.enable") };
    }

    // The workflow file goes in now, not at the first run: a repository somebody
    // just added for GitHub Actions has to look configured in GitHub the moment
    // they add it, and writing it at dispatch instead left the first run racing
    // GitHub registering a file committed seconds earlier.
    const { error } = await syncRepoWorkflow({
        repoId,
        repoFullName: match.fullName,
        execution: parsed.data.config.execution,
        poolId: parsed.data.config.poolId,
        enabled: parsed.data.config.enabled
    });

    revalidatePath(AGENTS_PATH);
    // A warning, not a refusal: the settings are saved and correct, the
    // repository just does not carry them yet. It is on the row as well.
    return warningText(error);
}

/** Longest setup script a repository may keep: a few install lines, not a program. */
const REPO_SETUP_MAX = 8000;

export async function updateRepoConfigAction(
    input: unknown
): Promise<{ error?: string; warning?: string }> {
    const user = await requirePermission("agents.manage");
    const parsed = z
        .object({
            repoId: z.string().uuid(),
            config: agentRepoConfigSchema,
            // Optional so a caller that predates it changes nothing.
            setup: z
                .object({
                    script: z
                        .string()
                        .max(REPO_SETUP_MAX)
                        .transform((value) => value.trim()),
                    required: z.boolean()
                })
                .optional(),
            // Standing instructions for the repository's sessions; optional likewise.
            cues: repoCuesSchema.optional(),
            previewCommand: previewCommandSchema.optional(),
            // The agent and model per orchestration role; optional likewise.
            roles: roleAgentsSchema.optional()
        })
        .safeParse(input);
    if (!parsed.success)
        return { error: await schemaSay(parsed.error.issues[0]?.message, "errors.checkSettings") };

    const org = await polarShelfOrg(user);
    const existing = await getAgentRepo(user.id, parsed.data.repoId, org);
    if (!existing) return { error: await say("errors.repoNotFound") };

    // Same refusal as the enable path: a model whose provider has no stored key
    // produces a run that starts, asks for one, and fails.
    const provider = providerForModel(parsed.data.config.model);
    if (provider && !(await providersFor(user.id)).includes(provider.slug)) {
        return { error: await say("errors.connectProvider", { provider: provider.name }) };
    }

    if (!(await mayUsePool(user.id, existing.repoFullName, parsed.data.config, existing.poolId)))
        return { error: await say("errors.poolNotYours") };

    try {
        const saved = await upsertAgentRepo(
            user.id,
            {
                repoFullName: existing.repoFullName,
                installationId: existing.installationId,
                isPrivate: existing.isPrivate,
                config: parsed.data.config
            },
            org
        );
        if (!saved) return { error: await say("errors.repoNotFound") };
        if (parsed.data.setup) {
            await prisma.agentRepo.update({
                where: { id: existing.id },
                data: {
                    setupScript: parsed.data.setup.script,
                    setupRequired: parsed.data.setup.required
                }
            });
        }
        if (parsed.data.cues !== undefined) {
            await prisma.agentRepo.update({
                where: { id: existing.id },
                data: { cues: parsed.data.cues }
            });
        }
        if (parsed.data.previewCommand !== undefined) {
            await prisma.agentRepo.update({
                where: { id: existing.id },
                data: { previewCommand: parsed.data.previewCommand }
            });
        }
        if (parsed.data.roles) {
            await prisma.agentRepo.update({
                where: { id: existing.id },
                data: { roleAgents: storeRoleAgents(parsed.data.roles) }
            });
        }
    } catch (caught) {
        return { error: await failure(caught, "errors.saveSettings") };
    }

    // A change of execution changes the file, and a move to `server` means there
    // should not be one at all.
    const { error } = await syncRepoWorkflow({
        repoId: existing.id,
        repoFullName: existing.repoFullName,
        execution: parsed.data.config.execution,
        poolId: parsed.data.config.poolId,
        enabled: parsed.data.config.enabled
    });

    revalidatePath(AGENTS_PATH);
    return warningText(error);
}

export async function setRepoEnabledAction(
    input: unknown
): Promise<{ error?: string; warning?: string }> {
    const user = await requirePermission("agents.manage");
    const parsed = z.object({ repoId: z.string().uuid(), enabled: z.boolean() }).safeParse(input);
    if (!parsed.success) return { error: await say("errors.checkRequest") };
    const org = await polarShelfOrg(user);
    if (!(await setAgentRepoEnabled(user.id, parsed.data.repoId, parsed.data.enabled, org))) {
        return { error: await say("errors.repoNotFound") };
    }

    // Turning a repository off takes its workflow with it. Left behind, it is a
    // workflow anybody can still start by hand from the Actions tab against a
    // repository Polaris no longer considers enabled.
    const repo = await getAgentRepo(user.id, parsed.data.repoId, org);
    const { error } = repo
        ? await syncRepoWorkflow({
              repoId: repo.id,
              repoFullName: repo.repoFullName,
              execution: repo.execution,
              poolId: repo.poolId,
              enabled: parsed.data.enabled
          })
        : {};

    revalidatePath(AGENTS_PATH);
    return warningText(error);
}

export async function removeRepoAction(
    input: unknown
): Promise<{ error?: string; warning?: string }> {
    const user = await requirePermission("agents.manage");
    const parsed = z.object({ repoId: z.string().uuid() }).safeParse(input);
    if (!parsed.success) return { error: await say("errors.checkRequest") };

    // Taken out before the row goes, because afterwards there is nothing left to
    // say which repository the file was in.
    const org = await polarShelfOrg(user);
    const repo = await getAgentRepo(user.id, parsed.data.repoId, org);
    const warning = repo
        ? (
              await syncRepoWorkflow({
                  repoId: repo.id,
                  repoFullName: repo.repoFullName,
                  execution: repo.execution,
                  poolId: repo.poolId,
                  enabled: false
              })
          ).error
        : undefined;

    if (!(await removeAgentRepo(user.id, parsed.data.repoId, org)))
        return { error: await say("errors.repoNotFound") };
    revalidatePath(AGENTS_PATH);
    return warningText(warning);
}

/** Start a run by hand, with a prompt the operator writes. */
export async function startRunAction(
    input: unknown
): Promise<{ runId?: string; error?: string; githubGap?: GithubInstallGap }> {
    const user = await requirePermission("agents.manage");
    const parsed = manualAgentRunSchema.safeParse(input);
    if (!parsed.success)
        return { error: await schemaSay(parsed.error.issues[0]?.message, "text.sayWhat") };

    const repo = await prisma.agentRepo.findFirst({
        where: { ownerId: user.id, repoFullName: parsed.data.repoFullName, enabled: true }
    });
    if (!repo) return { error: await say("errors.notEnabled") };
    // Before a run exists: one that cannot reach its repository would only fail.
    const gap = await installGap(user.id, repo.repoFullName);
    if (gap) return gap;

    const result = await dispatchRun({
        repo,
        trigger: "manual",
        prompt: parsed.data.prompt,
        mode: parsed.data.mode,
        issueNumber: parsed.data.issueNumber,
        startedById: user.id
    });
    revalidatePath(`${AGENTS_PATH}/runs`);
    return result.error
        ? { runId: result.runId, error: agentText(await getTranslations("agents"), result.error) }
        : { runId: result.runId };
}

/** One page of runs, newest first, narrowed by repository, state or a search. */
export async function listReviewRunsAction(input: unknown): Promise<RunsPage | { error: string }> {
    const user = await requirePermission("agents.read");
    const parsed = runsQuerySchema.safeParse(input);
    if (!parsed.success) return { error: await say("errors.checkRequest") };
    return reviewRunsPage(user.id, await polarShelfOrg(user), parsed.data);
}

/**
 * Do a run that failed or was canceled again: the same work, on the model the
 * repository is set to now. Pressed by somebody, so it starts while automatic
 * runs are paused.
 */
export async function retryRunAction(input: unknown): Promise<{ runId?: string; error?: string }> {
    const user = await requirePermission("agents.manage");
    const parsed = z.object({ runId: z.string().uuid() }).safeParse(input);
    if (!parsed.success) return { error: await say("errors.checkRequest") };
    const run = await prisma.agentRun.findFirst({
        where: { id: parsed.data.runId, repo: { ownerId: user.id } },
        include: { repo: true }
    });
    if (!run) return { error: await say("errors.runNotFound") };
    if (run.state !== "failed" && run.state !== "cancelled")
        return { error: await say("errors.runNotOver") };
    if (!run.repo.enabled) return { error: await say("errors.notEnabled") };
    if (!run.prompt) return { error: await say("errors.runTooOld") };
    const result = await dispatchRun({
        repo: run.repo,
        trigger: run.trigger as AgentTrigger,
        prompt: run.prompt,
        title: run.title,
        mode: run.mode,
        instructions: run.instructions,
        issueNumber: run.issueNumber,
        prNumber: run.prNumber,
        startedById: user.id,
        parentRunId: run.parentRunId ?? run.id,
        byHand: true
    });
    revalidatePath(`${AGENTS_PATH}/runs`);
    return result.error
        ? { runId: result.runId, error: agentText(await getTranslations("agents"), result.error) }
        : { runId: result.runId };
}

/** Pause or resume every run nobody starts by hand (`lib/agents/agent-pause.ts`). */
export async function setAgentPauseAction(input: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("agents.manage");
    const parsed = z.object({ paused: z.boolean() }).safeParse(input);
    if (!parsed.success) return { error: await say("errors.checkRequest") };
    if (parsed.data.paused) await pauseAgentRuns(user.id, "manual");
    else await resumeAgentRuns(user.id);
    revalidatePath(`${AGENTS_PATH}/runs`);
    return {};
}

/** Start a run waiting for a plan limit now: the provider granted a reset. */
export async function tryRunNowAction(input: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("agents.manage");
    const parsed = z.object({ runId: z.string().uuid() }).safeParse(input);
    if (!parsed.success) return { error: await say("errors.checkRequest") };
    if (!(await getAgentRun(user.id, parsed.data.runId)))
        return { error: await say("errors.runNotFound") };
    const outcome = await tryRunNow(parsed.data.runId);
    revalidatePath(`${AGENTS_PATH}/runs`);
    if (outcome === "disabled") return { error: await say("errors.notEnabled") };
    if (outcome === "gone") return { error: await say("errors.runNotWaiting") };
    return {};
}

/** Stop a run that is still going. */
export async function cancelRunAction(input: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("agents.manage");
    const parsed = z.object({ runId: z.string().uuid() }).safeParse(input);
    if (!parsed.success) return { error: await say("errors.checkRequest") };

    const run = await getAgentRun(user.id, parsed.data.runId);
    if (!run) return { error: await say("errors.runNotFound") };

    // Only the container is ours to stop. A GitHub-scheduled job is canceled at
    // GitHub, and saying so is better than a button that appears to work.
    // i18n-ignore stored on the run, and said in the reader's words by lib/agents/words
    const reason = "Canceled from Polaris.";
    if (run.execution === "server") await cancelServerRun(run.id, reason);
    else await finishAgentRun(run.id, { state: "cancelled", error: reason });
    revalidatePath(`${AGENTS_PATH}/runs`);
    return {};
}

/**
 * The tiers above a repository, for the settings screen.
 *
 * The general tier is always returned, even when nobody has set it, so the
 * screen has a row to render rather than an empty state that hides where the
 * defaults come from.
 */
export async function listAgentDefaultsAction(): Promise<{
    tiers: AgentDefaultsView[];
    owners: string[];
}> {
    const user = await requirePermission("agents.manage");
    // The accounts worth offering a tier for are the ones this person actually
    // has repositories in; anything else would be a list of every organization
    // on GitHub.
    const [tiers, owners] = await Promise.all([listAgentDefaults(user.id), repoScopes(user.id)]);
    return { tiers, owners };
}

/** Store one tier. A tier that decides nothing is removed rather than kept. */
export async function saveAgentDefaultsAction(input: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("agents.manage");
    const parsed = agentDefaultsSchema.safeParse(input);
    if (!parsed.success)
        return { error: await schemaSay(parsed.error.issues[0]?.message, "errors.checkSettings") };

    // Same refusal as the repository paths: a model whose provider has no stored
    // key produces runs that start, ask for one, and fail - and here it would do
    // that to every repository the tier covers.
    if (parsed.data.model) {
        const provider = providerForModel(parsed.data.model);
        if (provider && !(await providersFor(user.id)).includes(provider.slug)) {
            return {
                error: await say("errors.connectProviderDefault", { provider: provider.name })
            };
        }
    }

    // A pool from a form is a claim. Storing one this person does not own would
    // point every repository under the tier at somebody else's machine.
    if (parsed.data.poolId) {
        const pool = await prisma.runnerPool.findFirst({
            where: { id: parsed.data.poolId, ownerId: user.id },
            select: { id: true }
        });
        if (!pool) return { error: await say("errors.poolNotYours") };
    }

    try {
        await saveAgentDefaults(user.id, parsed.data);
    } catch (caught) {
        return { error: await failure(caught, "errors.saveSettings") };
    }
    revalidatePath(`${AGENTS_PATH}/defaults`);
    revalidatePath(AGENTS_PATH);
    return {};
}
