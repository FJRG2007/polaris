"use server";

/**
 * Asking a second administrator, as Admin > Security shows it: the setting, the
 * requests waiting, and what the reader may do with each.
 *
 * Turning it on, or letting requests wait less, only asks more of everybody.
 * Turning it off is itself a change somebody else has to approve.
 */

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/session";
import { stepUpRefusal } from "@/lib/step-up-gate";
import { getTranslations } from "@/lib/i18n/request";
import * as service from "@/lib/second-person/service";
import { applySecondPerson } from "@/lib/second-person/changes";
import { readSecondPerson } from "@/lib/second-person/settings";
import { secondPersonSchema, type SecondPersonState } from "@/lib/second-person/kinds";

type Answer = { error?: string; ok?: string; stepUp?: boolean; held?: boolean };

const idSchema = z.string().uuid();

export async function secondPersonStateAction(): Promise<SecondPersonState> {
    const admin = await requireAdmin();
    return service.secondPersonState(admin.id);
}

export async function saveSecondPersonAction(input: unknown): Promise<Answer> {
    const admin = await requireAdmin();
    const t = await getTranslations("admin");
    const parsed = secondPersonSchema.safeParse(input);
    if (!parsed.success) return { error: t("security.errors.checkForm") };
    const next = parsed.data;
    const previous = await readSecondPerson();
    if (next.enabled === previous.enabled && next.hours === previous.hours)
        return { ok: t("security.saved") };

    if (next.enabled && !previous.enabled) {
        // With nobody to ask it would do nothing while reading as if it did.
        if (admin.viewingAs) return { error: t("secondPerson.errors.viewingAs") };
        if ((await service.approversBesides(admin.id)).able.length === 0)
            return { error: t("secondPerson.errors.needSecond") };
    } else {
        const unproved = await stepUpRefusal(admin, "lower-security");
        if (unproved) return unproved;
        const held = await service.secondPerson(admin, "security.second-person", next);
        if (held) {
            revalidatePath("/admin/security");
            return held;
        }
    }
    await applySecondPerson(admin.id, next);
    revalidatePath("/admin/security");
    return { ok: t("security.saved") };
}

export async function decideHeldChangeAction(id: unknown, approve: unknown): Promise<Answer> {
    const admin = await requireAdmin();
    const parsed = idSchema.safeParse(id);
    if (!parsed.success)
        return { error: (await getTranslations("admin"))("secondPerson.errors.decided") };
    if (approve === true) {
        const unproved = await stepUpRefusal(admin, "second-person");
        if (unproved) return unproved;
    }
    const result = await service.decideChange(admin, parsed.data, approve === true);
    revalidatePath("/admin/security");
    return result;
}

export async function withdrawHeldChangeAction(id: unknown): Promise<Answer> {
    const admin = await requireAdmin();
    const parsed = idSchema.safeParse(id);
    if (!parsed.success)
        return { error: (await getTranslations("admin"))("secondPerson.errors.decided") };
    const result = await service.withdrawChange(admin, parsed.data);
    revalidatePath("/admin/security");
    return result;
}
