/**
 * Polar's gateway, as tools an agent can call: run one inference through the
 * same routing, keys and usage record the compatible API uses, list the
 * models and aliases it can address, and read the health of its providers'
 * keys and this month's usage.
 *
 * Every tool asks for `polar.use`, the permission Polar itself is given by
 * (roles, group policies, Capabilities), and checks it against the person's
 * live access as well, as the compatible API does: a key outlives a change of
 * policy. A key bound to a client profile is held to the profile here too.
 */

import { z } from "zod";
import { McpRefusal, defineMcpTool, type McpCaller } from "../protocol";
import type { CompatCaller } from "@/lib/polar/compat/auth";
import { isCompatError } from "@/lib/polar/compat/errors";
import { TIER_MODEL_IDS } from "@/lib/polar/compat/route-model";
import type { CompatCall, WireWriter } from "@/lib/polar/compat/run";
import type { ModelKeyView } from "@/lib/agents/model-keys";

// The gateway reaches the router, the key store and the session code; the
// catalog is read far more often than a gateway tool runs (every
// `tools/list`), so those load on the first call.
const run = () => import("@/lib/polar/compat/run");
const access = () => import("@/lib/polar/access");

/** The caller as the compatible API sees it, or a refusal the model reads. */
async function gatewayCaller(caller: McpCaller): Promise<CompatCaller> {
    const granted = await (await access()).polarAccessFor(caller.userId);
    if (!granted.use) throw new McpRefusal("This account is not allowed to use Polar.");
    const { bindingForKey } = await import("@/lib/polar/gateway/profiles");
    const { orgStillHeld } = await import("@/lib/polar/compat/auth");
    const { scopesFor } = await import("@/lib/polar/scope");
    const binding = caller.keyId
        ? await bindingForKey(caller.keyId)
        : { profile: null, orgId: null };
    // A key made for an organization acts for it only while its maker is on the roster.
    if (!(await orgStillHeld(caller.userId, binding.orgId))) {
        throw new McpRefusal(
            "This key was made for an organization this account is no longer part of."
        );
    }
    return {
        userId: caller.userId,
        keyId: caller.keyId ?? null,
        sessionId: caller.sessionId ?? null,
        access: granted,
        profile: binding.profile,
        urlTokenId: null,
        cache: null,
        orgId: binding.orgId,
        scope: scopesFor(caller.userId, binding.orgId)
    };
}

/** Longest answer the tool waits for. */
const INFER_TIMEOUT_MS = 180_000;
/** Most characters of an answer handed back. */
const ANSWER_MOST = 100_000;

const inferInput = z.object({
    prompt: z.string().min(1).max(200_000).describe("What to ask the model."),
    model: z
        .string()
        .max(300)
        .default("default")
        .describe(
            "A provider/model id, a Claude tier id (claude-sonnet-5-5...), or default for the person's routing."
        ),
    system: z
        .string()
        .max(50_000)
        .optional()
        .describe("A system prompt, put after any the key's profile enforces."),
    maxTokens: z.number().int().min(1).max(64_000).optional(),
    temperature: z.number().min(0).max(2).optional()
});

const inferTool = defineMcpTool<z.infer<typeof inferInput>>({
    name: "polar_gateway_infer",
    // i18n-ignore shown by the calling client, which has no locale to ask for
    title: "Ask a model through Polar",
    description:
        // i18n-ignore read by the calling model, not shown to a person
        "Run one completion through Polar's gateway: the person's routing, keys, fallbacks and limits, recorded as their API usage. Returns the model's text. No tools are run.",
    input: inferInput,
    category: "polaris",
    scope: "polar.use",
    readOnly: false,
    destructive: false,
    async run(input, caller) {
        const compat = await gatewayCaller(caller);
        const { answerFrames, openCall, prepareCall } = await run();
        const call: CompatCall = {
            caller: compat,
            model: input.model,
            reasoning: undefined,
            messages: [
                ...(input.system ? [{ role: "system" as const, content: input.system }] : []),
                { role: "user" as const, content: input.prompt }
            ],
            maxOutputTokens: input.maxTokens,
            temperature: input.temperature,
            signal: AbortSignal.timeout(INFER_TIMEOUT_MS)
        };
        const prepared = await prepareCall(call);
        if (isCompatError(prepared)) throw new McpRefusal(prepared.message);
        const opened = await openCall(call, prepared);
        if (isCompatError(opened)) throw new McpRefusal(opened.message);
        let text = "";
        let failure: string | null = null;
        let finishReason: string | null = null;
        let usage: { inputTokens?: number; outputTokens?: number } = {};
        const writer: WireWriter<null> = {
            start: () => [],
            part: (part) => {
                if (part.type === "text-delta" && text.length < ANSWER_MOST) text += part.text;
                return [];
            },
            finish: (finish) => {
                finishReason = finish.finishReason;
                usage = finish.totalUsage;
                return [];
            },
            error: (error) => {
                failure = error.message;
                return [];
            }
        };
        for await (const _ of answerFrames(opened, writer)) {
            // The writer collects; nothing is framed.
        }
        if (failure) throw new McpRefusal(failure);
        return {
            text: text.slice(0, ANSWER_MOST) || "(The model wrote nothing.)",
            structured: {
                text: text.slice(0, ANSWER_MOST),
                finishReason,
                cached: opened.cached === true,
                inputTokens: usage.inputTokens ?? null,
                outputTokens: usage.outputTokens ?? null
            }
        };
    }
});

/** Most models listed. */
const MODELS_MOST = 500;

const modelsInput = z.object({
    search: z.string().max(100).optional().describe("Only ids containing this text.")
});

const modelsTool = defineMcpTool<z.infer<typeof modelsInput>>({
    name: "polar_gateway_models",
    // i18n-ignore shown by the calling client, which has no locale to ask for
    title: "List Polar's models",
    description:
        // i18n-ignore read by the calling model, not shown to a person
        "The model ids this person can send to Polar's gateway: the Claude tier aliases (which land on their routing), every provider/model they hold a key for, and the embedding families.",
    input: modelsInput,
    category: "polaris",
    scope: "polar.use",
    readOnly: true,
    async run(input, caller) {
        const compat = await gatewayCaller(caller);
        const [{ modelList }, { polarModelOptions }, { EMBEDDING_FAMILIES }] = await Promise.all([
            import("@/lib/polar/compat/models"),
            import("@/lib/polar/models"),
            import("@/lib/polar/gateway/embeddings")
        ]);
        const list = modelList(await polarModelOptions(compat.userId, compat.access));
        const needle = input.search?.trim().toLowerCase();
        const aliases = new Set<string>(TIER_MODEL_IDS.map((tier) => tier.id));
        const models = list.data
            .filter((entry) => !aliases.has(entry.id))
            .filter((entry) => !needle || entry.id.toLowerCase().includes(needle));
        const shown = models.slice(0, MODELS_MOST);
        const embeddings = EMBEDDING_FAMILIES.map((family) => ({
            id: family.id,
            dimensions: family.dimensions
        }));
        return {
            text: [
                `Aliases: ${[...aliases].join(", ")}`,
                `Models (${models.length}${models.length > shown.length ? `, first ${shown.length}` : ""}):`,
                ...shown.map((entry) => `${entry.id}  ${entry.display_name}`),
                `Embedding families: ${embeddings.map((family) => `${family.id} (${family.dimensions})`).join(", ")}`
            ].join("\n"),
            structured: {
                aliases: [...aliases],
                pinned: compat.profile?.model ?? null,
                models: shown.map((entry) => ({
                    id: entry.id,
                    name: entry.display_name,
                    provider: entry.owned_by
                })),
                more: models.length - shown.length,
                embeddings
            }
        };
    }
});

const emptyInput = z.object({});

interface ProviderHealth {
    provider: string;
    keys: number;
    ready: number;
    cooling: number;
    off: number;
    /** When the first cooling key is back, when none is ready. */
    readyAt: string | null;
    reasons: string[];
}

/** Each provider's keys summed up: how many answer now. Pure. */
export function providerHealth(keys: readonly ModelKeyView[], now = Date.now()): ProviderHealth[] {
    const by = new Map<string, ProviderHealth>();
    for (const key of keys) {
        const entry =
            by.get(key.provider) ??
            ({
                provider: key.provider,
                keys: 0,
                ready: 0,
                cooling: 0,
                off: 0,
                readyAt: null,
                reasons: []
            } as ProviderHealth);
        entry.keys += 1;
        const expired = key.expiresAt !== null && Date.parse(key.expiresAt) <= now;
        const cooling = key.coolingUntil !== null && Date.parse(key.coolingUntil) > now;
        if (!key.enabled || expired) entry.off += 1;
        else if (cooling) {
            entry.cooling += 1;
            if (!entry.readyAt || Date.parse(key.coolingUntil!) < Date.parse(entry.readyAt))
                entry.readyAt = key.coolingUntil;
            if (key.coolingReason && !entry.reasons.includes(key.coolingReason))
                entry.reasons.push(key.coolingReason);
        } else entry.ready += 1;
        by.set(key.provider, entry);
    }
    return [...by.values()]
        .map((entry) => (entry.ready > 0 ? { ...entry, readyAt: null } : entry))
        .sort((a, b) => a.provider.localeCompare(b.provider));
}

const healthTool = defineMcpTool<z.infer<typeof emptyInput>>({
    name: "polar_gateway_health",
    // i18n-ignore shown by the calling client, which has no locale to ask for
    title: "Polar provider health",
    description:
        // i18n-ignore read by the calling model, not shown to a person
        "Per provider: how many of this person's model keys (and the shared ones they may spend) answer now, how many are cooling down after a refusal and when the first is back. Never shows a key.",
    input: emptyInput,
    category: "polaris",
    scope: "polar.use",
    readOnly: true,
    async run(_input, caller) {
        const compat = await gatewayCaller(caller);
        const { INSTANCE, listModelKeys } = await import("@/lib/agents/model-keys");
        const [own, sources] = await Promise.all([
            listModelKeys(caller.userId),
            (await access()).polarKeySources(caller.userId, compat.access)
        ]);
        // The shared keys only for somebody allowed to spend them.
        const shared =
            compat.access.spend && [...sources.values()].includes("instance")
                ? await listModelKeys(INSTANCE)
                : [];
        const sharedUsable = shared.filter((key) => sources.has(key.provider));
        const health = {
            own: providerHealth(own),
            shared: providerHealth(sharedUsable)
        };
        const line = (entry: ProviderHealth) =>
            `${entry.provider}: ${entry.ready}/${entry.keys} ready${entry.cooling ? `, ${entry.cooling} cooling${entry.readyAt ? ` until ${entry.readyAt}` : ""}` : ""}${entry.off ? `, ${entry.off} off` : ""}`;
        return {
            text: [
                "Your keys:",
                ...(health.own.length ? health.own.map(line) : ["none"]),
                "Shared keys:",
                ...(health.shared.length ? health.shared.map(line) : ["none"])
            ].join("\n"),
            structured: health
        };
    }
});

const usageTool = defineMcpTool<z.infer<typeof emptyInput>>({
    name: "polar_gateway_usage",
    // i18n-ignore shown by the calling client, which has no locale to ask for
    title: "Polar gateway usage",
    description:
        // i18n-ignore read by the calling model, not shown to a person
        "This person's gateway use this month: requests and tokens in total, per provider and per key or URL token, with each key's monthly limits and what is left.",
    input: emptyInput,
    category: "polaris",
    scope: "polar.use",
    readOnly: true,
    async run(_input, caller) {
        const compat = await gatewayCaller(caller);
        const { gatewayUsageReport } = await import("@/lib/polar/gateway/usage-report");
        const report = await gatewayUsageReport(compat.userId, {
            apiKeyId: compat.keyId,
            urlTokenId: null
        });
        return {
            text: `${report.month}: ${report.requests} requests, ${report.tokens.total} tokens (${report.cachedRequests} from the cache). Resets ${report.resetsAt}.`,
            structured: report
        };
    }
});

export const GATEWAY_TOOLS = [inferTool, modelsTool, healthTool, usageTool];
