/**
 * Amazon Bedrock as a hosting target. The model list comes from the account's
 * own ListFoundationModels (never a hard-coded id), and the id a chat uses is
 * chosen from what that account was told, never guessed from a region prefix.
 *
 * Docs: https://docs.aws.amazon.com/bedrock/latest/APIReference/API_ListFoundationModels.html
 * The inference-profiles list is read tolerantly: its shape is not verified here.
 */

import { z } from "zod";
import * as cloud from "@/lib/polar/cloud-models";
import * as credentials from "@/lib/agents/cloud-credentials";
import { wrapList, kindOf, looksUncensored, type MarketRow } from "@/lib/marketplace/normalize";

type Bedrock = Extract<credentials.CloudCredential, { provider: "amazon-bedrock" }>;

/** Amazon Ergo. In-Region inference is not supported, so chat goes through a profile. */
export const ERGO_MODEL_ID = "amazon.ergo-1.0";
export const ERGO_DEFAULT_PROFILE = "global.amazon.ergo-1.0";
/** The AWS model card states "over 400 output tokens per second"; kept as that source says. */
export const ERGO_TOKENS_PER_SEC = 400;

const summary = z.object({
    modelId: z.string(),
    modelName: z.string().optional(),
    providerName: z.string().optional(),
    inputModalities: z.array(z.string()).optional(),
    outputModalities: z.array(z.string()).optional(),
    inferenceTypesSupported: z.array(z.string()).optional(),
    modelLifecycle: z.object({ status: z.string().optional() }).partial().nullish()
});

export interface BedrockCatalog {
    rows: MarketRow[];
    /** modelId -> inference profile ids that serve it, as the account listed them. */
    profiles: Record<string, string[]>;
}

export function normalizeBedrock(models: unknown, profiles: unknown = null): BedrockCatalog {
    const list = z.object({ modelSummaries: z.array(z.unknown()) }).safeParse(models);
    const profileMap: Record<string, string[]> = {};
    const profileList = z.object({ inferenceProfileSummaries: z.array(z.unknown()) }).safeParse(profiles);
    if (profileList.success) {
        for (const raw of profileList.data.inferenceProfileSummaries) {
            const parsed = z.object({
                inferenceProfileId: z.string(),
                models: z.array(z.object({ modelArn: z.string() })).optional()
            }).safeParse(raw);
            if (!parsed.success) continue;
            for (const entry of parsed.data.models ?? []) {
                const id = entry.modelArn.split("/").pop();
                if (id) (profileMap[id] ??= []).push(parsed.data.inferenceProfileId);
            }
        }
    }
    if (!list.success) return { rows: [], profiles: profileMap };
    const rows: MarketRow[] = [];
    for (const raw of list.data.modelSummaries) {
        const model = summary.safeParse(raw);
        if (!model.success) continue;
        if ((model.data.modelLifecycle?.status ?? "ACTIVE").toUpperCase() === "LEGACY") continue;
        const inputs = (model.data.inputModalities ?? []).map(item => item.toLowerCase());
        const outputs = (model.data.outputModalities ?? []).map(item => item.toLowerCase());
        const ergo = model.data.modelId === ERGO_MODEL_ID;
        const name = (model.data.modelName ?? model.data.modelId).slice(0, 120);
        rows.push({
            id: `bedrock:${model.data.modelId}`.slice(0, 300),
            source: "bedrock",
            modelId: model.data.modelId,
            maker: (model.data.providerName ?? "").slice(0, 80),
            name,
            description: "",
            inputs: wrapList(inputs),
            outputs: wrapList(outputs),
            kind: kindOf(inputs, outputs),
            contextTokens: ergo ? 1_000_000 : null,
            priceIn: ergo ? 1 : null,
            priceOut: ergo ? 3 : null,
            tokensPerSec: ergo ? ERGO_TOKENS_PER_SEC : null,
            speedSource: ergo ? "AWS model card" : "",
            openWeights: ergo,
            uncensored: looksUncensored(name, model.data.modelId),
            license: "",
            tags: "",
            score: null,
            scoreSource: "",
            hosts: ",bedrock,",
            downloads: 0,
            releasedAt: ergo ? new Date("2026-12-01") : null
        });
    }
    return { rows, profiles: profileMap };
}

/** The id to chat with: the raw id when the account may call it on demand, else a listed profile. */
export function chatModelId(modelId: string, summaryTypes: readonly string[] | null, profiles: Record<string, string[]>): string | null {
    if (summaryTypes?.includes("ON_DEMAND")) return modelId;
    const listed = profiles[modelId];
    if (listed && listed.length > 0) return listed.find(id => id.startsWith("global.")) ?? listed[0] ?? null;
    return modelId === ERGO_MODEL_ID ? ERGO_DEFAULT_PROFILE : null;
}

async function get(credential: Bedrock, path: string): Promise<unknown> {
    const region = credential.region;
    const url = `https://bedrock.${region}.amazonaws.com${path}`;
    const signed = credential.method === "keys"
        ? cloud.bedrockSigningFetch(credential)
        : (input: RequestInfo | URL, init?: RequestInit) => fetch(input, { ...init, headers: { authorization: `Bearer ${credentials.cloudBearer(credential) ?? ""}` } });
    const response = await signed(url, { method: "GET", signal: AbortSignal.timeout(15_000), cache: "no-store" });
    if (!response.ok) throw new Error(`Bedrock answered ${response.status}`);
    return response.json();
}

/** The account's models and profiles. Profiles are best effort. */
export async function listBedrock(credential: Bedrock): Promise<BedrockCatalog> {
    const models = await get(credential, "/foundation-models");
    const profiles = await get(credential, "/inference-profiles").catch(() => null);
    return normalizeBedrock(models, profiles);
}
