"use server";

/** Connecting forges and their pipelines. Everything is held to the signed-in
 *  owner by the store, whatever the form said. */

import { z } from "zod";
import * as core from "@polaris/core";
import { revalidatePath } from "next/cache";
import * as store from "@/lib/forges/store";
import { ForgeError } from "@/lib/forges/api";
import { requirePermission } from "@/lib/session";
import { recordAudit } from "@/lib/audit-service";
import { getTranslations } from "@/lib/i18n/request";

const PATH = "/apps/runners/forges";
const id = z.string().uuid();
const repo = z
    .string()
    .trim()
    .max(300)
    .regex(/^[A-Za-z0-9._-]+(\/[A-Za-z0-9._-]+)+$/)
    .refine((value) => !value.split("/").includes(".."));

const accountSchema = z.object({
    kind: z.enum(core.FORGE_KINDS),
    address: z.string().trim().max(300),
    token: z.string().trim().min(1).max(2000),
    workspace: z.string().trim().max(100)
});

const pipelineSchema = z.object({
    accountId: id,
    poolId: id,
    repo,
    workflow: core.ciWorkflowFileSchema.nullable(),
    triggers: core.forgeTriggersSchema,
    allowForks: z.boolean(),
    secrets: z.string().max(100_000)
});

export interface Answer<T> {
    error?: string;
    data?: T;
}

/** Run one change for the signed-in owner, wording whatever it refused. */
async function answer<S extends z.ZodType, T>(
    schema: S,
    input: unknown,
    work: (ownerId: string, parsed: z.output<S>) => Promise<T>,
    audit?: string
): Promise<Answer<T>> {
    const user = await requirePermission("system.manage");
    const t = await getTranslations("runnerForges");
    const parsed = schema.safeParse(input);
    if (!parsed.success) return { error: t("errors.check") };
    try {
        const data = await work(user.id, parsed.data);
        if (audit) {
            await recordAudit({ actorId: user.id, action: audit, targetType: "forge" });
            revalidatePath(PATH);
        }
        return { data };
    } catch (caught) {
        if (caught instanceof store.ForgeRefusal) return { error: t(`errors.${caught.code}`) };
        if (caught instanceof ForgeError)
            return {
                error:
                    caught.status === 401 || caught.status === 403
                        ? t("errors.denied")
                        : t("errors.forge")
            };
        console.error("polaris: a forge change failed:", caught);
        return { error: t("errors.failed") };
    }
}

export async function connectForgeAction(input: unknown) {
    return answer(accountSchema, input, store.connectAccount, "runner.forge.connect");
}

export async function removeForgeAction(input: unknown) {
    return answer(id, input, store.removeAccount, "runner.forge.remove");
}

export async function searchForgeReposAction(input: unknown) {
    return answer(
        z.object({ accountId: id, search: z.string().max(200) }),
        input,
        (owner, parsed) => store.searchRepos(owner, parsed.accountId, parsed.search)
    );
}

export async function inspectForgeRepoAction(input: unknown) {
    return answer(z.object({ accountId: id, repo }), input, (owner, parsed) =>
        store.inspectRepo(owner, parsed.accountId, parsed.repo)
    );
}

export async function addPipelineAction(input: unknown) {
    return answer(pipelineSchema, input, store.addPipeline, "runner.forge.pipeline.add");
}

export async function removePipelineAction(input: unknown) {
    return answer(id, input, store.removePipeline, "runner.forge.pipeline.remove");
}

export async function setPipelineEnabledAction(input: unknown) {
    return answer(
        z.object({ id, enabled: z.boolean() }),
        input,
        (owner, parsed) => store.setPipelineEnabled(owner, parsed.id, parsed.enabled),
        "runner.forge.pipeline.toggle"
    );
}
