"use server";

/**
 * Admin > Security, "Respond to a breach": the instance-wide answer to a
 * suspected breach of this server (`respondToBreach`, docs/incident-response.md).
 * Administrators only; every run is audited.
 */

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requireAdmin } from "@/lib/session";
import { respondToBreach, type BreachOutcome } from "@/lib/breach-response";

const choiceSchema = z
    .object({
        endSessions: z.boolean(),
        forgetTrusted: z.boolean(),
        notifyUsers: z.boolean(),
        message: z
            .string()
            .trim()
            .max(1000)
            .transform((value) => (value === "" ? null : value))
            .nullable()
            .default(null)
    })
    .refine((choice) => choice.endSessions || choice.forgetTrusted || choice.notifyUsers, {
        message: "nothing"
    });

export async function respondToBreachAction(input: unknown): Promise<{ outcome?: BreachOutcome; error?: "invalid" }> {
    const admin = await requireAdmin();
    const parsed = choiceSchema.safeParse(input);
    if (!parsed.success) return { error: "invalid" };
    const outcome = await respondToBreach(admin.id, admin.sessionId, parsed.data);
    revalidatePath("/admin/security");
    return { outcome };
}
