"use server";

/**
 * A space's signed moderation rules (docs/chat-e2ee-moderation.md): read by
 * every member, written by whoever runs the space. Same two gates as
 * `actions.ts`: `chat.use`, then the space itself.
 */

import { z } from "zod";
import { requirePermission } from "@/lib/session";
import { guardChat } from "@/lib/chat/chat-guard";
import { getTranslations } from "@/lib/i18n/request";
import * as moderation from "@/lib/chat/space-moderation";
import { signedPolicySchema } from "@/lib/chat/space-moderation-rules";

const spaceIdSchema = z.string().uuid();

async function actor(): Promise<{ id: string }> {
    const user = await requirePermission("chat.use");
    return { id: user.id };
}

export async function spaceModerationAction(spaceId: unknown): Promise<{ policy?: moderation.ServedPolicy | null; error?: string }> {
    const me = await actor();
    const parsed = spaceIdSchema.safeParse(spaceId);
    if (!parsed.success) return { error: (await getTranslations("chat"))("errors.notInSpace") };
    const result = await guardChat(() => moderation.spaceModeration(me, parsed.data));
    return result.error ? { error: result.error } : { policy: result.value ?? null };
}

export async function setSpaceModerationAction(spaceId: unknown, signed: unknown): Promise<{ error?: string }> {
    const me = await actor();
    const id = spaceIdSchema.safeParse(spaceId);
    const record = signedPolicySchema.safeParse(signed);
    if (!id.success || !record.success) return { error: (await getTranslations("chat"))("errors.moderationRulesRefused") };
    const result = await guardChat(() => moderation.setSpaceModeration(me, id.data, record.data));
    return result.error ? { error: result.error } : {};
}
