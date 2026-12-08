"use server";

/**
 * The model marketplace for the deployment: search the stored catalog, refresh it
 * now, and read the Bedrock account's own model list. Administrators only.
 */

import { INSTANCE, heldModelKey, listModelKeys } from "@/lib/agents/model-keys";
import { readCloudSecret } from "@/lib/agents/cloud-credentials";
import { listBedrock } from "@/lib/marketplace/bedrock";
import { refreshMarketplace, searchMarket, storeRows } from "@/lib/marketplace/refresh";
import { marketSearchSchema } from "@/lib/marketplace/search";
import { instanceScope } from "../providers/scope";

export async function searchMarketAction(input: unknown) {
    await instanceScope();
    return searchMarket(marketSearchSchema.parse(input));
}

export async function refreshMarketAction(): Promise<{ stored: number; failed: string[] }> {
    await instanceScope();
    return refreshMarketplace();
}

export type BedrockListResult = { ok: true; models: number } | { ok: false; reason: "no-key" | "unreadable" | "refused" };

/** Reads the connected Bedrock account's models and stores them as cards hosted there. */
export async function refreshBedrockAction(): Promise<BedrockListResult> {
    await instanceScope();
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
