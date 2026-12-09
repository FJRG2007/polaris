"use server";

/**
 * The model marketplace for the deployment: search the stored catalog, refresh it
 * now, and read the Bedrock account's own model list. Administrators only.
 */

import { z } from "zod";
import { addKey, type KeyActionResult } from "@/lib/agents/model-key-actions";
import { instanceScope } from "../providers/scope";
import { INSTANCE, heldModelKey, listModelKeys } from "@/lib/agents/model-keys";
import { readCloudSecret } from "@/lib/agents/cloud-credentials";
import { listBedrock } from "@/lib/marketplace/bedrock";
import { refreshMarketplace, searchMarket, storeRows } from "@/lib/marketplace/refresh";
import { marketSearchSchema } from "@/lib/marketplace/search";
import { requireAdmin } from "@/lib/session";
import { keyNameBase, nextFreeName } from "@/lib/agents/next-free-name";

export async function searchMarketAction(input: unknown) {
    await requireAdmin();
    return searchMarket(marketSearchSchema.parse(input));
}

export async function refreshMarketAction(): Promise<{ stored: number; failed: string[] }> {
    await requireAdmin();
    return refreshMarketplace();
}

export type BedrockListResult = { ok: true; models: number } | { ok: false; reason: "no-key" | "unreadable" | "refused" };

/** Reads the connected Bedrock account's models and stores them as cards hosted there. */
export async function refreshBedrockAction(): Promise<BedrockListResult> {
    await requireAdmin();
    const key = (await listModelKeys(INSTANCE)).find(item => item.provider === "amazon-bedrock" && item.enabled);
    if (!key) return { ok: false, reason: "no-key" };
    const held = await heldModelKey(INSTANCE, key.id);
    const credential = held?.secret ? readCloudSecret(held.secret) : null;
    if (!credential || credential.provider !== "amazon-bedrock") return { ok: false, reason: "unreadable" };
    try {
        const catalog = await listBedrock(credential);
        await storeRows(catalog.rows);
        return { ok: true, models: catalog.rows.length };
    } catch {
        return { ok: false, reason: "refused" };
    }
}

/** The provider slug Hugging Face keys are stored under (see the AI provider catalog). */
const HF_PROVIDER = "huggingface";

/** Whether the deployment already holds an enabled Hugging Face token. */
export async function huggingFaceStatusAction(): Promise<{ connected: boolean }> {
    await requireAdmin();
    const keys = await listModelKeys(INSTANCE);
    return { connected: keys.some(item => item.provider === HF_PROVIDER && item.enabled) };
}

const tokenSchema = z.object({ token: z.string().trim().min(1).max(512).regex(/^\S+$/) });

/** Stores a Hugging Face token as the deployment's `huggingface` key, through the same write the provider keys screen uses. */
export async function connectHuggingFaceAction(input: unknown): Promise<KeyActionResult> {
    await requireAdmin();
    const parsed = tokenSchema.safeParse(input);
    if (!parsed.success) return { error: "token" };
    // Key names take letters, digits, hyphens and underscores only, and are
    // unique per owner: the next free one, never a name the schema refuses.
    const taken = new Set((await listModelKeys(INSTANCE)).map(key => key.name.trim().toLowerCase()));
    const name = nextFreeName(keyNameBase("Hugging Face"), taken);
    return addKey(await instanceScope(), { provider: HF_PROVIDER, name, secret: parsed.data.token });
}
