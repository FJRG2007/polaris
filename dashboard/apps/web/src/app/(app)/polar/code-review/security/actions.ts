"use server";

/** The Security page's actions: a page of findings, dismiss or reopen one, and
 *  start a scan now. */

import { z } from "zod";
import { securityRepos } from "./repos";
import { revalidatePath } from "next/cache";
import { agentText } from "@/lib/agents/words";
import { requirePermission } from "@/lib/session";
import { getTranslations } from "@/lib/i18n/request";
import { CODE_REVIEW_PATH } from "@/lib/code-review/preferences";
import { startSecurityScan } from "@/lib/code-review/security-scan";
import {
    dismissSchema,
    findingFiltersSchema
} from "@/lib/code-review/security-findings-schema";
import {
    dismissFinding,
    listFindings,
    reopenFinding,
    type FindingsPage
} from "@/lib/code-review/security-findings";

const PATH = `${CODE_REVIEW_PATH}/security`;

type SecurityError =
    | "request"
    | "failed"
    | "changed"
    | "running"
    | "notFound"
    | "noBase"
    | "unchanged"
    | "unreachable";

async function say(key: SecurityError): Promise<string> {
    const t = await getTranslations("polar");
    return t(`codeReview.findings.errors.${key}`);
}

export async function listFindingsAction(
    input: unknown
): Promise<FindingsPage | { error: string }> {
    const user = await requirePermission("agents.read");
    const parsed = findingFiltersSchema.safeParse(input);
    if (!parsed.success) return { error: await say("request") };
    try {
        const repos = await securityRepos(user);
        return await listFindings(
            repos.map((repo) => repo.id),
            parsed.data
        );
    } catch (error) {
        console.error("[security-findings] list:", error);
        return { error: await say("failed") };
    }
}

export async function dismissFindingAction(input: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("agents.manage");
    const parsed = dismissSchema.safeParse(input);
    if (!parsed.success) return { error: await say("request") };
    const repos = await securityRepos(user);
    const done = await dismissFinding(
        repos.map((repo) => repo.id),
        user.id,
        parsed.data.findingId,
        parsed.data.reason,
        parsed.data.note
    );
    revalidatePath(PATH);
    return done ? {} : { error: await say("changed") };
}

export async function reopenFindingAction(input: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("agents.manage");
    const parsed = z.object({ findingId: z.string().uuid() }).strict().safeParse(input);
    if (!parsed.success) return { error: await say("request") };
    const repos = await securityRepos(user);
    const done = await reopenFinding(
        repos.map((repo) => repo.id),
        user.id,
        parsed.data.findingId
    );
    revalidatePath(PATH);
    return done ? {} : { error: await say("changed") };
}

export async function scanNowAction(input: unknown): Promise<{ error?: string }> {
    const user = await requirePermission("agents.manage");
    const parsed = z
        .object({ repoId: z.string().uuid(), scope: z.enum(["deep", "delta"]) })
        .strict()
        .safeParse(input);
    if (!parsed.success) return { error: await say("request") };
    const result = await startSecurityScan({
        ...parsed.data,
        ownerId: user.id,
        startedById: user.id
    }).catch((error) => {
        console.error("[security-findings] scan:", error);
        return { failed: "" };
    });
    revalidatePath(PATH);
    if ("runId" in result) return {};
    if ("error" in result) return { error: await say(result.error) };
    return {
        error: result.failed
            ? agentText(await getTranslations("agents"), result.failed)
            : await say("failed")
    };
}
