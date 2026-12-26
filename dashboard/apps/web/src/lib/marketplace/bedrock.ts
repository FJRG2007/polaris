/**
 * Amazon Bedrock as a hosting target. The model list comes from the account's
 * own ListFoundationModels (never a hard-coded id), and the id a chat uses is
 * chosen from what that account was told, never guessed from a region prefix.
 *
 * Docs: https://docs.aws.amazon.com/bedrock/latest/APIReference/API_ListFoundationModels.html
 * Inference profiles: https://docs.aws.amazon.com/bedrock/latest/APIReference/API_ListInferenceProfiles.html
 * Both lists are read tolerantly: a row that does not parse is skipped.
 */

import { z } from "zod";
import * as cloud from "@/lib/polar/cloud-models";
import { paramsOf } from "@/lib/polar/local-models/hf";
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

/** A model the account's list carries, kept for the picker. */
export interface BedrockEntry {
    modelId: string;
    name: string;
    /** ON_DEMAND and/or INFERENCE_PROFILE; null when the list did not say. */
    types: string[] | null;
}

export interface BedrockCatalog {
    rows: MarketRow[];
    /** modelId -> inference profile ids that serve it, as the account listed them. */
    profiles: Record<string, string[]>;
    /** Active text models, as listed; what the picker is built from. */
    entries: BedrockEntry[];
    /** Whether the inference-profile list was read (it needs its own permission). */
    profilesRead: boolean;
}

/** Why a list could not be read: `permission` is a 401/403, anything else `failed`. */
export class BedrockListError extends Error {
    constructor(
        readonly reason: "permission" | "failed",
        readonly status: number | null,
        /** AWS's own name for the error (`x-amzn-ErrorType`), when it sent one. */
        readonly type: string | null = null
    ) {
        super(`Bedrock answered ${status ?? "nothing"}`);
        this.name = "BedrockListError";
    }
}

export function normalizeBedrock(models: unknown, profiles: unknown = null): BedrockCatalog {
    const list = z.object({ modelSummaries: z.array(z.unknown()) }).safeParse(models);
    const profileMap: Record<string, string[]> = {};
    const profileList = z
        .object({ inferenceProfileSummaries: z.array(z.unknown()) })
        .safeParse(profiles);
    if (profileList.success) {
        for (const raw of profileList.data.inferenceProfileSummaries) {
            const parsed = z
                .object({
                    inferenceProfileId: z.string(),
                    status: z.string().optional(),
                    models: z.array(z.object({ modelArn: z.string() })).optional()
                })
                .safeParse(raw);
            if (!parsed.success) continue;
            if (parsed.data.status !== undefined && parsed.data.status.toUpperCase() !== "ACTIVE")
                continue;
            for (const entry of parsed.data.models ?? []) {
                const id = entry.modelArn.split("/").pop();
                if (id) (profileMap[id] ??= []).push(parsed.data.inferenceProfileId);
            }
        }
    }
    const profilesRead = profileList.success;
    if (!list.success) return { rows: [], profiles: profileMap, entries: [], profilesRead };
    const rows: MarketRow[] = [];
    const entries: BedrockEntry[] = [];
    for (const raw of list.data.modelSummaries) {
        const model = summary.safeParse(raw);
        if (!model.success) continue;
        if ((model.data.modelLifecycle?.status ?? "ACTIVE").toUpperCase() === "LEGACY") continue;
        const inputs = (model.data.inputModalities ?? []).map((item) => item.toLowerCase());
        const outputs = (model.data.outputModalities ?? []).map((item) => item.toLowerCase());
        const ergo = model.data.modelId === ERGO_MODEL_ID;
        const name = (model.data.modelName ?? model.data.modelId).slice(0, 120);
        if (outputs.length === 0 || outputs.includes("text")) {
            entries.push({
                modelId: model.data.modelId,
                name,
                types: model.data.inferenceTypesSupported ?? null
            });
        }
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
            paramsB: paramsOf(null, model.data.modelId),
            license: "",
            tags: "",
            score: null,
            scoreSource: "",
            hosts: ",bedrock,",
            downloads: 0,
            releasedAt: ergo ? new Date("2026-12-01") : null
        });
    }
    return { rows, profiles: profileMap, entries, profilesRead };
}

/**
 * The cross-region prefixes a source Region may call, nearest first (AWS:
 * profiles are named by geography, and a Region lists the ones it can call).
 * Empty for a Region with no geography profile known; global comes after these.
 */
export function geographyPrefixes(region: string): string[] {
    if (region.startsWith("us-gov-")) return ["us-gov"];
    if (region.startsWith("us-")) return ["us"];
    if (region.startsWith("ca-")) return ["ca", "us"];
    if (region.startsWith("eu-")) return ["eu"];
    if (/^ap-northeast-[13]$/.test(region)) return ["jp", "apac"];
    if (/^ap-southeast-[24]$/.test(region)) return ["au", "apac"];
    if (region.startsWith("ap-")) return ["apac"];
    return [];
}

/** The geography a profile id starts with ("eu" of "eu.anthropic.claude-..."), or null. */
export function profilePrefix(id: string): string | null {
    const match = /^(us-gov|us|eu|apac|global|jp|au|ca)\.[a-z]/.exec(id);
    return match ? (match[1] ?? null) : null;
}

/** The profile to call from a Region: its geography, then global, then whatever else it listed. */
export function pickProfile(listed: readonly string[], region: string): string | null {
    const order = [...geographyPrefixes(region), "global"];
    const rank = (id: string) => {
        const at = order.indexOf(profilePrefix(id) ?? "");
        return at === -1 ? order.length : at;
    };
    return [...listed].sort((a, b) => rank(a) - rank(b))[0] ?? null;
}

/**
 * The id to chat with: the raw id when the account may call it on demand, else
 * a profile the account listed for its Region. Null when it can be called
 * neither way.
 */
export function chatModelId(
    modelId: string,
    summaryTypes: readonly string[] | null,
    profiles: Record<string, string[]>,
    region = ""
): string | null {
    if (summaryTypes?.includes("ON_DEMAND")) return modelId;
    const listed = profiles[modelId];
    if (listed && listed.length > 0) return pickProfile(listed, region);
    if (modelId === ERGO_MODEL_ID) return ERGO_DEFAULT_PROFILE;
    return summaryTypes === null ? modelId : null;
}

async function get(credential: Bedrock, path: string): Promise<unknown> {
    const region = credential.region;
    const url = `https://bedrock.${region}.amazonaws.com${path}`;
    const signed =
        credential.method === "keys"
            ? cloud.bedrockSigningFetch(credential)
            : (input: RequestInfo | URL, init?: RequestInit) =>
                  fetch(input, {
                      ...init,
                      headers: {
                          authorization: `Bearer ${credentials.cloudBearer(credential) ?? ""}`
                      }
                  });
    const response = await signed(url, {
        method: "GET",
        signal: AbortSignal.timeout(15_000),
        cache: "no-store"
    });
    if (!response.ok) {
        throw new BedrockListError(
            response.status === 401 || response.status === 403 ? "permission" : "failed",
            response.status,
            response.headers?.get("x-amzn-errortype") ?? null
        );
    }
    return response.json();
}

/** The account's models and profiles. Profiles are best effort. */
export async function listBedrock(credential: Bedrock): Promise<BedrockCatalog> {
    let models: unknown;
    try {
        models = await get(credential, "/foundation-models");
    } catch (caught) {
        throw caught instanceof BedrockListError ? caught : new BedrockListError("failed", null);
    }
    const profiles = await get(credential, "/inference-profiles?maxResults=1000").catch(() => null);
    return normalizeBedrock(models, profiles);
}
