"use server";

/**
 * Code environments, from Polar settings: create, change, duplicate, delete
 * and pick the default. Every write is checked by the store against who may
 * change what (a person's own; the organization's with `agents.environments`),
 * budgeted, and refused for somebody viewing as another account. Secrets go in
 * and never come back out: what an action returns names them only.
 */

import { requireUser } from "@/lib/session";
import { polarAccessFor } from "@/lib/polar/access";
import { getTranslations } from "@/lib/i18n/request";
import * as store from "@/lib/agents/environments/store";
import type { EnvironmentIssue } from "@/lib/agents/environments/schema";
import { mayWrite } from "@/lib/agents/environments/service";
import { environmentMachineSchema, readEnvironmentMachineRow, saveEnvironmentMachineRow, type EnvironmentMachine } from "@/lib/agents/machine/environment";
import { actorForUser } from "@/lib/agents/environments/actor";

type Result<T> = { ok: true; value: T } | { ok: false; error: string; issues?: EnvironmentIssue[] };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function writer(): Promise<{ actor: store.EnvironmentActor } | { error: string }> {
    const t = await getTranslations("polar");
    const user = await requireUser();
    if (!(await polarAccessFor(user.id)).use) return { error: t("environments.errors.noAccess") };
    if (user.viewingAs) return { error: t("environments.errors.viewingAs") };
    if (!(await mayWrite(user.id))) return { error: t("environments.errors.rateLimited") };
    const actor = await actorForUser(user);
    // An organization this person no longer belongs to keeps nothing of theirs.
    if (!actor) return { error: t("environments.errors.noAccess") };
    return { actor };
}

async function refusal(refused: store.StoreRefusal | { problem: "notContainer" }): Promise<{ ok: false; error: string; issues?: EnvironmentIssue[] }> {
    const t = await getTranslations("polar");
    if (refused.problem === "issues") return { ok: false, error: t("environments.errors.issues"), issues: refused.issues };
    if (refused.problem === "inUse") return { ok: false, error: t("environments.errors.inUse", { count: refused.count }) };
    return { ok: false, error: t(`environments.errors.${refused.problem}`) };
}

export async function saveEnvironment(id: unknown, input: unknown): Promise<Result<store.EnvironmentView>> {
    const who = await writer();
    if ("error" in who) return { ok: false, error: who.error };
    if (id !== null && (typeof id !== "string" || !UUID.test(id))) return refusal({ problem: "notFound" });
    const saved = id === null ? await store.createEnvironment(who.actor, input) : await store.updateEnvironment(who.actor, id, input);
    if ("problem" in saved) return refusal(saved);
    return { ok: true, value: saved.view };
}

export async function duplicateEnvironment(id: unknown): Promise<Result<store.EnvironmentView>> {
    const who = await writer();
    if ("error" in who) return { ok: false, error: who.error };
    if (typeof id !== "string" || !UUID.test(id)) return refusal({ problem: "notFound" });
    const copied = await store.duplicateEnvironment(who.actor, id);
    if ("problem" in copied) return refusal(copied);
    return { ok: true, value: copied.view };
}

export async function deleteEnvironment(id: unknown): Promise<Result<null>> {
    const who = await writer();
    if ("error" in who) return { ok: false, error: who.error };
    if (typeof id !== "string" || !UUID.test(id)) return refusal({ problem: "notFound" });
    const deleted = await store.deleteEnvironment(who.actor, id);
    if ("problem" in deleted) return refusal(deleted);
    return { ok: true, value: null };
}

export async function setDefaultEnvironment(id: unknown): Promise<Result<null>> {
    const who = await writer();
    if ("error" in who) return { ok: false, error: who.error };
    if (id !== null && (typeof id !== "string" || !UUID.test(id))) return refusal({ problem: "notFound" });
    const done = await store.setDefaultEnvironment(who.actor, id);
    if ("problem" in done) return refusal(done);
    return { ok: true, value: null };
}

/** The machine of an environment this person may change; refused otherwise. */
export async function readEnvironmentMachine(id: unknown): Promise<Result<EnvironmentMachine>> {
    const who = await writer();
    if ("error" in who) return { ok: false, error: who.error };
    if (typeof id !== "string" || !UUID.test(id)) return refusal({ problem: "notFound" });
    const refused = await store.environmentRefusal(who.actor, id);
    if (refused) return refusal(refused);
    return { ok: true, value: await readEnvironmentMachineRow(id) };
}

export async function saveEnvironmentMachine(id: unknown, input: unknown): Promise<Result<null>> {
    const who = await writer();
    if ("error" in who) return { ok: false, error: who.error };
    if (typeof id !== "string" || !UUID.test(id)) return refusal({ problem: "notFound" });
    const parsed = environmentMachineSchema.safeParse(input);
    if (!parsed.success) return { ok: false, error: (await getTranslations("polar"))("machine.errors.invalid") };
    const refused = await store.environmentRefusal(who.actor, id);
    if (refused) return refusal(refused);
    await saveEnvironmentMachineRow(id, parsed.data);
    return { ok: true, value: null };
}
