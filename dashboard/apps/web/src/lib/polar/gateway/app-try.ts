/**
 * "Try it" on an app's page: one real request, made as the app through the
 * same checks, routing and accounting as a call with one of its keys, and what
 * answered it.
 *
 * Server-only.
 */

import { scopesFor } from "@/lib/polar/scope";
import { polarAccessFor } from "@/lib/polar/access";
import type { CompatCaller } from "@/lib/polar/compat/auth";
import type { GatewayProfile } from "@/lib/polar/gateway/profiles";
import { isCompatError, providerError } from "@/lib/polar/compat/errors";
import { openCall, prepareCall, type CompatCall } from "@/lib/polar/compat/run";

const TEXT_MOST = 2000;
const ANSWER_TOKENS = 300;

export type AppTry =
    | { ok: false; error: string }
    | {
          ok: true;
          text: string;
          provider: string;
          model: string;
          fallbacks: number;
          /** The steps that refused before, as the trail names them. */
          trail: string;
          tokens: number;
          ms: number;
      };

export async function tryApp(
    userId: string,
    profile: GatewayProfile & { orgId: string | null },
    input: { model: string; prompt: string },
    signal: AbortSignal
): Promise<AppTry> {
    const access = await polarAccessFor(userId);
    const caller: CompatCaller = {
        userId,
        keyId: null,
        sessionId: null,
        access: { ...access, actingOrg: profile.orgId },
        profile,
        urlTokenId: null,
        orgId: profile.orgId,
        scope: scopesFor(userId, profile.orgId)
    };
    const call: CompatCall = {
        caller,
        model: input.model,
        reasoning: undefined,
        messages: [{ role: "user", content: input.prompt }],
        maxOutputTokens: ANSWER_TOKENS,
        signal
    };
    const started = Date.now();
    const prepared = await prepareCall(call);
    if (isCompatError(prepared)) return { ok: false, error: prepared.message };
    const opened = await openCall(call, prepared);
    if (isCompatError(opened)) return { ok: false, error: opened.message };
    let text = "";
    let tokens = 0;
    for await (const part of opened.parts) {
        if (part.type === "text-delta" && text.length < TEXT_MOST) text += part.text;
        if (part.type === "error") return { ok: false, error: providerError(part.error).message };
        if (part.type === "finish") {
            opened.record(part);
            tokens = (part.totalUsage.inputTokens ?? 0) + (part.totalUsage.outputTokens ?? 0);
        }
    }
    const headers = opened.headers ?? {};
    return {
        ok: true,
        text: text.slice(0, TEXT_MOST),
        provider: headers["x-polar-provider"] ?? "",
        model: headers["x-polar-model"] ?? "",
        fallbacks: Number(headers["x-polar-fallbacks"] ?? 0),
        trail: headers["x-fallback-trail"] ?? "",
        tokens,
        ms: Date.now() - started
    };
}
