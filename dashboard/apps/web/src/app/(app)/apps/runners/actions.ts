"use server";

/**
 * Runners app server actions. A pool hands one of the operator's machines to
 * GitHub, so every action here re-validates its input and re-checks the connection
 * and the machine rather than trusting what the form last saw - the page may have
 * been open since before a permission was revoked or a container engine removed.
 */

import { prisma } from "@polaris/db";
import { revalidatePath } from "next/cache";
import { requirePermission } from "@/lib/session";
import type { GithubRepo } from "@/lib/github-service";
import { resolveScope } from "@/lib/runners/runner-targets";
import { listConnectedAccounts } from "@/lib/connections/store";
import { reconcileRunnerPools } from "@/lib/runners/runner-reconciler";
import { pickerRepoList, pickerRepoSearch } from "@/lib/github-repo-picker";
import { createRunnerPoolSchema, runnerScopeSchema, serverIdSchema, updateRunnerPoolSchema } from "@polaris/core";
import { getTranslations } from "@/lib/i18n/request";
import type { NamespaceKey } from "@/lib/i18n/types";
import { knownRunnerText, runnerText } from "@/lib/runners/words";
import {
    createRunnerPool,
    deleteRunnerPool,
    probeRunnerHost,
    refreshRunnerPoolTargets,
    updateRunnerPool,
    type RunnerHostReadiness
} from "@/lib/runners/runner-service";

const RUNNERS_PATH = "/apps/runners";

type RunnersKey = NamespaceKey<"runners">;

/** A reply in the reader's language. */
async function say(key: RunnersKey): Promise<string> {
    return (await getTranslations("runners"))(key);
}

/** What went wrong, in the reader's words: a sentence the runner service wrote is
 *  translated, anything else (GitHub's, a machine's) passes through. */
async function failure(caught: unknown, fallback: RunnersKey): Promise<string> {
    const t = await getTranslations("runners");
    return caught instanceof Error ? runnerText(t, caught.message) : t(fallback);
}

/** The first thing a schema refused, in the reader's words. A sentence the shared
 *  schemas do not write is Zod's own English, so `fallback` stands in for it. */
async function schemaSay(message: string | undefined, fallback: RunnersKey): Promise<string> {
    const t = await getTranslations("runners");
    return (message ? knownRunnerText(t, message) : null) ?? t(fallback);
}

export async function createRunnerPoolAction(input: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    const parsed = createRunnerPoolSchema.safeParse(input);
    if (!parsed.success) return { error: await schemaSay(parsed.error.issues[0]?.message, "errors.checkPool") };
    try {
        await createRunnerPool(user.id, parsed.data);
    } catch (caught) {
        return { error: await failure(caught, "errors.create") };
    }
    revalidatePath(RUNNERS_PATH, "layout");
    return {};
}

export async function updateRunnerPoolAction(input: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    const parsed = updateRunnerPoolSchema.safeParse(input);
    if (!parsed.success) return { error: await schemaSay(parsed.error.issues[0]?.message, "errors.checkPool") };
    try {
        // Raising the concurrency re-checks the machine, and a changed scope is
        // re-checked against the connection, so this can refuse with something
        // worth reading rather than only "not found".
        if (!(await updateRunnerPool(user.id, parsed.data))) return { error: await say("notes.poolNotFound") };
    } catch (caught) {
        return { error: await failure(caught, "errors.change") };
    }
    revalidatePath(RUNNERS_PATH, "layout");
    return {};
}

/** Removing a pool also stops what it left running, which can take a moment on a
 *  machine that has to be reached over SSH first. */
export async function deleteRunnerPoolAction(poolId: string): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    try {
        await deleteRunnerPool(user.id, poolId);
    } catch (caught) {
        return { error: await failure(caught, "errors.remove") };
    }
    revalidatePath(RUNNERS_PATH, "layout");
    return {};
}

/** Asked by the form when a server is picked, so the isolation choice and the
 *  concurrency reflect what that machine can actually do rather than what it
 *  could when it was added. */
export async function probeRunnerHostAction(
    serverId: string
): Promise<{ readiness?: RunnerHostReadiness; error?: string }> {
    const user = await requirePermission("system.manage");
    if (!serverIdSchema.safeParse(serverId).success) return { error: await say("errors.chooseServer") };
    try {
        return { readiness: await probeRunnerHost(user.id, serverId) };
    } catch (caught) {
        return { error: await failure(caught, "errors.unreachable") };
    }
}

/** Force a reconcile instead of waiting out the interval, for an operator who
 *  just fixed whatever a pool was complaining about. */
export async function reconcileRunnersAction(): Promise<void> {
    await requirePermission("system.manage");
    await reconcileRunnerPools();
    revalidatePath(RUNNERS_PATH, "layout");
}

/** Re-read what a pool's scope comes to, for somebody who just created a
 *  repository or just had a colleague link their account. */
export async function refreshPoolTargetsAction(poolId: string): Promise<{ error?: string }> {
    const user = await requirePermission("system.manage");
    try {
        if (!(await refreshRunnerPoolTargets(user.id, poolId))) return { error: await say("notes.poolNotFound") };
    } catch (caught) {
        return { error: await failure(caught, "errors.reread") };
    }
    revalidatePath(RUNNERS_PATH, "layout");
    return {};
}

/**
 * What a scope would actually come to, before it is saved.
 *
 * The form asks for this because the number matters: a scope naming an account is
 * a promise about repositories nobody has listed yet, and "this serves 34
 * repositories" is the difference between a considered choice and a surprise.
 */
export async function previewScopeAction(
    input: unknown
): Promise<{ targets?: string[]; note?: string | null; error?: string }> {
    await requirePermission("system.manage");
    const parsed = runnerScopeSchema.safeParse(input);
    if (!parsed.success) return { error: await schemaSay(parsed.error.issues[0]?.message, "errors.checkScope") };
    try {
        const resolution = await resolveScope(parsed.data);
        const t = await getTranslations("runners");
        return {
            targets: resolution.targets.map((target) => target.key),
            note: resolution.note === null ? null : runnerText(t, resolution.note)
        };
    } catch (caught) {
        return { error: await failure(caught, "errors.readScope") };
    }
}

/** The operator's own GitHub accounts and the repositories they can register
 *  runners on, for the pool's repository picker. Their accounts rather than the
 *  instance's, so the picker offers what this person can actually reach. */
export async function githubReposAction(): Promise<{ connected: boolean; login: string | null; repos: GithubRepo[] }> {
    const user = await requirePermission("system.manage");
    return pickerRepoList(user.id);
}

/**
 * Repositories matching what was typed, beyond the connected account's own list.
 * Called as the operator types, so a query GitHub will not answer - too short,
 * rate limited, no such repository - is an empty list rather than an error.
 */
export async function searchGithubReposAction(
    query: string,
    owner?: string
): Promise<{ repos: GithubRepo[] }> {
    const user = await requirePermission("system.manage");
    return { repos: await pickerRepoSearch(user.id, query, { owner }) };
}

/**
 * Who a pool can be pointed at: the people who have linked a GitHub account, and
 * the groups they can be reached through.
 *
 * Only linked people are offered. Somebody who has not linked one cannot have
 * their repositories served, and listing them would offer a choice that silently
 * does nothing.
 */
export async function runnerPrincipalsAction(): Promise<{
    people: Array<{ userId: string; name: string; login: string }>;
    groups: Array<{ id: string; name: string; linked: number }>;
}> {
    await requirePermission("system.manage");
    const [linked, groups] = await Promise.all([
        listConnectedAccounts("github"),
        prisma.group.findMany({
            select: {
                id: true,
                name: true,
                _count: {
                    select: { members: { where: { user: { linkedAccounts: { some: { provider: "github" } } } } } }
                }
            },
            orderBy: { name: "asc" }
        })
    ]);
    return {
        people: linked.map((account) => ({ userId: account.userId, name: account.name, login: account.label })),
        groups: groups.map((group) => ({ id: group.id, name: group.name, linked: group._count.members }))
    };
}
