"use server";

import { z } from "zod";
import { requireUser } from "@/lib/session";
import { decideFromBrowser, listSignInRequests, type SignInRequest } from "@/lib/device-approval";

const answerSchema = z.object({
    id: z.string().uuid(),
    approve: z.boolean(),
    picked: z.number().int().min(10).max(99).nullable(),
    pin: z.string().trim().max(32).default("")
});

export async function listSignInRequestsAction(): Promise<SignInRequest[]> {
    const user = await requireUser();
    return user.viewingAs ? [] : listSignInRequests(user.id);
}

export async function answerSignInRequestAction(
    input: unknown
): Promise<{ result: "approved" | "denied" | "mismatch" | "gone" | "tooMany" | "noPin" | "wrongPin" | "refused" }> {
    const user = await requireUser();
    const parsed = answerSchema.safeParse(input);
    if (!parsed.success || user.viewingAs) return { result: "refused" };
    const decided = await decideFromBrowser(user, parsed.data);
    if (!decided.ok) return { result: decided.reason };
    return { result: decided.outcome === "outdated" ? "refused" : decided.outcome };
}
