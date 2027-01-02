/**
 * Apps for programs: list, create and change them, for the API and for MCP.
 * Needs `polar.apps`, and never a credential that is itself held to an app:
 * an app must not be able to change its own rules.
 *
 * Server-only.
 */

import { polarAccessFor } from "@/lib/polar/access";
import { rateLimit } from "@/lib/rate-limit-service";
import * as store from "@/lib/polar/gateway/profiles";
import { appChangeSchema, appCreateSchema } from "@/lib/polar/gateway/app-api-schema";
import { appConnectionChoices, rulesWithin } from "@/lib/polar/gateway/app-connections";

/** Changes one account may make a minute. */
const WRITES_PER_MINUTE = 30;
const MODELS_NAMED_MOST = 200;

export class AppApiRefusal extends Error {
    constructor(
        readonly status: number,
        message: string
    ) {
        super(message);
    }
}

// i18n-ignore: status bodies read by programs, in English like the rest of the API
const NOT_FOUND = "No such app.";

/** Refuses a credential of an app, and an account without Polar. */
export async function mayManageApps(userId: string, apiKeyId: string | null): Promise<void> {
    if (apiKeyId && (await store.bindingForKey(apiKeyId)).profile)
        throw new AppApiRefusal(403, "A key of an app may not read or change apps.");
    if (!(await polarAccessFor(userId)).use)
        throw new AppApiRefusal(403, "This account is not allowed to use Polar.");
}

export function publicApp(profile: store.GatewayProfile, organizationId: string | null = null) {
    return {
        id: profile.id,
        name: profile.name,
        systemPrompt: profile.systemPrompt,
        model: profile.model,
        monthlyTokens: profile.monthlyTokens,
        monthlyRequests: profile.monthlyRequests,
        monthlyUsd: profile.monthlyUsd,
        rules: profile.app ?? null,
        organizationId
    };
}

export async function listApps(userId: string) {
    const view = await store.gatewayView(userId);
    return view.profiles.map((profile) => publicApp(profile, profile.orgId));
}

/** What an app may be given, with the ids its rules name them by. */
export async function listAppConnections(userId: string) {
    const choices = await appConnectionChoices(userId);
    return choices.map((choice) => ({
        provider: choice.provider,
        keyId: choice.keyId,
        label: choice.label,
        models: choice.models.slice(0, MODELS_NAMED_MOST).map((model) => model.id)
    }));
}

/** Creates an app of the person's own, or changes one of theirs. */
export async function saveApp(userId: string, appId: string | null, input: unknown) {
    const parsed = (appId ? appChangeSchema : appCreateSchema).safeParse(input);
    if (!parsed.success) {
        const issue = parsed.error.issues[0];
        throw new AppApiRefusal(400, `${issue?.path.join(".") || "body"}: ${issue?.message ?? "invalid"}`);
    }
    const limited = await rateLimit(`polar-apps-write:${userId}`, WRITES_PER_MINUTE, 60_000);
    if (!limited.ok) throw new AppApiRefusal(429, "Too many changes to apps. Try again in a minute.");
    const held = appId ? (await store.gatewayView(userId)).profiles.find((p) => p.id === appId) : null;
    if (appId && !held) throw new AppApiRefusal(404, NOT_FOUND);
    const { rules, ...change } = parsed.data;
    const orgId = appId ? await store.profileOrgId(userId, appId) : null;
    if (rules && !rulesWithin(rules, await appConnectionChoices(userId, orgId)))
        throw new AppApiRefusal(400, "rules: names a connection or model this account does not have.");
    const next = store.profileInputSchema.parse({
        name: change.name ?? held?.name,
        systemPrompt: change.systemPrompt ?? held?.systemPrompt ?? "",
        model: change.model !== undefined ? change.model : (held?.model ?? null),
        monthlyTokens:
            change.monthlyTokens !== undefined ? change.monthlyTokens : (held?.monthlyTokens ?? null),
        monthlyRequests:
            change.monthlyRequests !== undefined
                ? change.monthlyRequests
                : (held?.monthlyRequests ?? null),
        monthlyUsd: change.monthlyUsd !== undefined ? change.monthlyUsd : (held?.monthlyUsd ?? null),
        app: rules
    });
    const saved = appId
        ? await store.updateProfile(userId, appId, next)
        : await store.createProfile(userId, next);
    if (saved === "too_many") throw new AppApiRefusal(409, "This account has the most apps it can have.");
    if (saved === "not_found") throw new AppApiRefusal(404, NOT_FOUND);
    return publicApp(saved, orgId);
}
