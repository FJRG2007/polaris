/**
 * What a provider's refusal means, in words the person reading Polar can act on.
 *
 * A provider that refuses a call answers with a status and a body of its own
 * making - Cerebras's 402 `payment_required_error` that says "Visit your billing
 * tab", OpenAI's 429 `insufficient_quota`, Anthropic's 400 "credit balance is
 * too low". The body is read here to tell those apart. Only its sentence is
 * ever shown (`providerSaid`), scrubbed, and only to the person whose key it
 * is: the rest names internals, and sometimes the account it belongs to.
 *
 * Isomorphic: the route classifies and encodes, the panel decodes and words it.
 */

import { z } from "zod";
import type { UIMessage } from "ai";

/** `key`: the key is refused. `credit`: the account behind it cannot pay.
 *  `paid`: it has no credit and the model has no free variant to fall back on
 *  (`credit.ts`). `rate`: this key's own limit. `busy`: the provider or the
 *  model is saturated for everybody, so another model answers where this one
 *  cannot. `down`: the provider failed. `model`: it does not serve this model
 *  to this key. `content`: it refused what the conversation says (its
 *  content policy), not the key or the account. */
export const FAILURE_KINDS = [
    "key",
    "credit",
    "paid",
    "rate",
    "busy",
    "down",
    "model",
    "content",
    "other"
] as const;
export type FailureKind = (typeof FAILURE_KINDS)[number];

/** The providers a stand-in's answer says it was routed past, as stored on
 *  the answer's metadata. */
const passedOverSchema = z
    .array(z.object({ provider: z.string().min(1).max(80), kind: z.enum(FAILURE_KINDS) }))
    .max(6);

/** A stored answer's `passedOver`, read back through its schema: an answer
 *  saved before it existed, or a malformed one, names nobody. Pure. */
export function passedOverOf(value: unknown): Array<{ provider: string; kind: FailureKind }> {
    const parsed = passedOverSchema.safeParse(value);
    return parsed.success ? parsed.data : [];
}

/** Why Amazon Bedrock refused a streamed call: `permission` (the IAM identity
 *  of the key lacks `bedrock:InvokeModelWithResponseStream`) or `no-streaming`
 *  (the model does not stream). */
export const BEDROCK_STREAM_REFUSALS = ["permission", "no-streaming"] as const;
export type BedrockStreamRefusal = (typeof BEDROCK_STREAM_REFUSALS)[number];

/** The specific cause behind a failure's kind, when the words for the kind
 *  alone would send the reader the wrong way. */
export const FAILURE_DETAILS = [
    "bedrock-stream-permission",
    "bedrock-no-streaming",
    "bedrock-model-access",
    "bedrock-model-id"
] as const;
export type FailureDetail = (typeof FAILURE_DETAILS)[number];

export interface ProviderFailure {
    kind: FailureKind;
    status: number | null;
    detail?: FailureDetail;
}

/**
 * What each provider calls each refusal, from its own error reference. A body
 * names the reason in a structured field - OpenAI's and Groq's `error.code`,
 * Anthropic's, Cerebras's and Moonshot's `error.type`, Gemini's `error.status`,
 * OpenRouter's `error.metadata.error_type` - and that field decides before the
 * status or the message does: Gemini's and Groq's rate-limit messages both
 * mention billing, and OpenAI says "no credit" with a 429.
 *
 * - OpenAI: developers.openai.com/api/docs/guides/error-codes
 * - Anthropic: platform.claude.com/docs/en/api/errors
 * - Gemini: aistudio.google.com/docs/api-errors
 * - Groq: console.groq.com/docs/errors
 * - DeepSeek: api-docs.deepseek.com/quick_start/error_codes
 * - Cerebras: inference-docs.cerebras.ai/support/error
 * - xAI: docs.x.ai/docs/key-information/debugging
 * - Together: docs.together.ai/docs/error-codes
 * - OpenRouter: openrouter.ai/docs/api-reference/errors
 * - LiteLLM: docs.litellm.ai/docs/exception_mapping
 * - Venice: docs.venice.ai/api-reference/error-codes (read 2026-12-05). Its
 *   body is usually `{"error": "<sentence>"}` with no code, so most of its
 *   refusals are read from the status and the sentence; the codes below are
 *   the ones it sends where a body does carry one.
 */
const CODES: Readonly<Record<string, FailureKind>> = {
    // No credit, or a spend ceiling the account set itself.
    insufficient_quota: "credit",
    billing_hard_limit_reached: "credit",
    credit_balance_exhausted: "credit",
    organization_spend_limit_exceeded: "credit",
    project_spend_limit_exceeded: "credit",
    organization_usage_limit_exceeded: "credit",
    billing_error: "credit",
    payment_required: "credit",
    payment_required_error: "credit",
    insufficient_funds: "credit",
    // SaladCloud AI Gateway (docs.salad.com/ai-gateway/reference/errors).
    credits_exhausted: "credit",
    insufficient_balance: "credit",
    budget_exceeded: "credit",
    exceeded_current_quota_error: "credit",
    failed_precondition: "credit",
    openrouter_guardrail_budget: "credit",
    openrouter_in_flight_budget: "credit",
    // Venice: a key's own USD or DIEM ceiling.
    api_key_usd_spend_limit_exceeded: "credit",
    api_key_diem_spend_limit_exceeded: "credit",
    // Alibaba Model Studio (alibabacloud.com/help/en/model-studio/error-code).
    arrearage: "credit",
    // Vercel AI Gateway (vercel.com/docs/ai-gateway, FAQ): a budget reached,
    // and free credit waiting for a payment method.
    quota_for_entity_exceeded: "credit",
    customer_verification_required: "credit",
    // Z.AI numbers its reasons (docs.z.ai/api-reference/api-code): no balance,
    // a coding plan or enterprise package that expired.
    "1113": "credit",
    "1309": "credit",
    "1314": "credit",
    // A refusal for what the conversation says, which no key change answers.
    content_filter: "content",
    content_policy_violation: "content",
    data_inspection_failed: "content",
    datainspectionfailed: "content",
    "1301": "content",
    // Venice: a model only its paid plan may use.
    pro_only_model: "paid",
    // The provider or the model is saturated for everybody.
    overloaded_error: "busy",
    server_is_overloaded: "busy",
    engine_overloaded_error: "busy",
    provider_overloaded: "busy",
    service_tier_capacity_exceeded: "busy",
    queue_exceeded: "busy",
    model_rate_limit_exceeded: "busy",
    upstream_provider: "busy",
    unavailable: "busy",
    service_unavailable: "busy",
    // Venice's 429 and 503 for a model saturated for everybody.
    model_overloaded: "busy",
    model_at_capacity: "busy",
    // This key's own limit.
    rate_limit_exceeded: "rate",
    rate_limit_error: "rate",
    rate_limit_reached_error: "rate",
    rate_limited: "rate",
    too_many_requests_error: "rate",
    token_quota_exceeded: "rate",
    request_quota_exceeded: "rate",
    resource_exhausted: "rate",
    quota_exceeded: "rate",
    slow_down: "rate",
    // Alibaba's and Z.AI's own limits.
    "throttling.ratequota": "rate",
    "throttling.allocationquota": "rate",
    "1302": "rate",
    // Z.AI's 429 for a service overloaded for everybody.
    "1305": "busy",
    // A model this key cannot have.
    model_not_found: "model",
    modelnotfound: "model",
    // Z.AI: an unknown model, or one the subscription does not include.
    "1211": "model",
    "1311": "model",
    model_decommissioned: "model",
    model_not_available: "model",
    // Mistral's 400 `invalid_model` (code 1500): a model its index lists but
    // its API does not serve.
    invalid_model: "model",
    unknown_model: "model",
    model_not_supported: "model",
    deploymentnotfound: "model",
    not_found_error: "model",
    not_found: "model",
    // The key itself.
    authentication_error: "key",
    invalid_api_key: "key",
    invalidapikey: "key",
    access_denied: "key",
    accessdenied: "key",
    api_key_invalid: "key",
    invalid_authentication_error: "key",
    unauthenticated: "key",
    permission_error: "key",
    permission_denied: "key",
    permission_denied_error: "key",
    // Venice.
    authentication_failed: "key",
    authentication_failed_inactive_key: "key",
    api_access_disabled: "key",
    // Down, not busy: the model failed rather than refused.
    provider_unavailable: "down",
    api_error: "down",
    internal_server_error: "down",
    timeout_error: "down",
    deadline_exceeded: "down",
    // Venice.
    model_offline: "down",
    inference_failed: "down"
};

/** Which kind wins when a body names more than one: a credit refusal is often
 *  worded as a quota, and a model's upstream limit as a rate limit. */
const RANK: readonly FailureKind[] = ["credit", "paid", "content", "busy", "rate", "model", "key", "down"];

/** Out of credit, in the words of a body with no structured reason: Anthropic's
 *  400 "credit balance is too low", xAI's credits and spending limits,
 *  DeepSeek's "Insufficient Balance", LiteLLM's budget. Never plain "billing":
 *  Gemini's and Groq's rate limits say that word too. */
const CREDIT =
    /payment[_ ]required|insufficient[_ ](quota|funds|balance|credits?)|insufficient \w+ or \w+ balance|credit balance|out of (credits?|balance)|(no|any) credits\b|used all (available )?credits|spend(ing)? (limit|cap)|budget has been exceeded|billing[_ ]hard[_ ]limit|quota exceeded\. check your plan and billing/i;
/** Whether a failure's words say the account cannot pay, for a tool that hands
 *  over only text (Codex, Claude Code). Pure. */
export function saysOutOfCredit(text: string): boolean {
    return CREDIT.test(text);
}
/** Saturated for everybody, in words: OpenRouter's shared `:free` models
 *  "rate-limited upstream", an engine "overloaded". */
const BUSY = /upstream|model[_ ]rate[_ ]limit|overloaded|over capacity|at capacity/i;
/** The model asked for is not one the provider serves to this key: Ollama's
 *  model "not found, try pulling it first", OpenAI's "does not exist or you do
 *  not have access to it", Groq's decommissioned models. */
const MODEL =
    /inference profile|on-demand throughput|model[_ ]not[_ ]found|no such model|unknown model|invalid model\b|decommissioned|no endpoints found|model\b[^.]{0,80}\b(not found|does not exist|is not supported|(does not|doesn't) support (chat completions|this endpoint))/i;
/** The key is not set up for this call, in the words of a 400 that names no
 *  reason of its own: Anthropic's `invalid_request_error` "This API key is not
 *  scoped to a workspace, so this request must include the
 *  anthropic-workspace-id header", an "invalid API key" sent as a bad request.
 *  Another key or provider answers what this one cannot. */
const KEY_SETUP =
    /not scoped to a workspace|workspace[_ -]id header|\bapi[_ -]?key\b[^.]{0,60}\b(is (not valid|invalid|expired|revoked|disabled)|not (valid|found|scoped))|(invalid|incorrect|expired|revoked) api[_ -]?key/i;
/** Sent with no credential at all: Venice answers a call without a key with
 *  a 402 "Authentication required" (its pay-per-call wallet offer), which is
 *  the key missing, not the account out of credit. */
const NO_KEY_SENT = /authentication required/i;
/** A model the account's plan does not include: Venice's 401 "only available
 *  to Pro users". The key is fine; the plan is not. */
const PLAN_ONLY = /only available to pro\b/i;
/** Refused for what the request said, not for who sent it: OpenRouter's
 *  moderation flag and guardrail block, or a provider's "cannot be served
 *  under the content policy", are 401/403s that are not about the key. */
const CONTENT =
    /flagged|moderation|guardrail|request blocked|content[ _-]?(policy|filter|management)|safety (policy|system)|usage polic/i;

/** Most characters of a body read for its reasons. */
const BODY_MOST = 16_384;

/** The short strings a body names its reason with, lower-cased, and its
 *  messages. Reads `error`, `metadata` and Gemini's `details` a few levels
 *  deep, an array's first entry (Gemini's streaming errors), and a body that
 *  is not JSON as text. */
function reasonsOf(body: unknown): {
    reasons: string[];
    text: string;
    forwarded: boolean;
    code: number | null;
} {
    const reasons: string[] = [];
    // OpenRouter's error object carries the HTTP status as a number in `code`,
    // on a refused call and on an error sent mid-stream after a 200.
    let code: number | null = null;
    const texts: string[] = [];
    let forwarded = false;
    const read = (value: unknown, depth: number) => {
        if (typeof value !== "object" || value === null || depth > 3) return;
        const entry = value as Record<string, unknown>;
        for (const key of ["type", "code", "status", "error_type", "limit_source", "reason"]) {
            const named = entry[key];
            if (typeof named === "string" && named.length <= 80) reasons.push(named.toLowerCase());
        }
        for (const key of ["code", "status"]) {
            const number = entry[key];
            if (
                code === null &&
                Number.isInteger(number) &&
                (number as number) >= 400 &&
                (number as number) <= 599
            ) {
                code = number as number;
            }
        }
        // OpenRouter names the upstream provider whose own refusal it passes on.
        // Merge Gateway marks it `source: "provider"` beside the vendor's name.
        if (
            typeof entry.provider_name === "string" ||
            typeof entry.provider_code === "string" ||
            (entry.source === "provider" && typeof entry.provider === "string")
        ) {
            forwarded = true;
        }
        // xAI puts its sentence in `error` itself.
        if (typeof entry.error === "string") texts.push(entry.error);
        for (const key of ["message", "raw"]) {
            const said = entry[key];
            if (typeof said === "string") texts.push(said);
        }
        read(entry.error, depth + 1);
        read(entry.metadata, depth + 1);
        if (Array.isArray(entry.details)) {
            for (const item of entry.details.slice(0, 8)) read(item, depth + 1);
        }
    };
    let parsed: unknown = body;
    if (typeof body === "string") {
        const capped = body.slice(0, BODY_MOST);
        try {
            parsed = JSON.parse(capped);
        } catch {
            parsed = null;
            texts.push(capped);
        }
    }
    read(Array.isArray(parsed) ? parsed[0] : parsed, 0);
    return { reasons, text: texts.join(" "), forwarded, code };
}

/** The kind a body's structured reasons name, the strongest first. */
function kindOfReasons(reasons: readonly string[]): FailureKind | null {
    const named = new Set(reasons.map((reason) => CODES[reason]).filter(Boolean));
    return RANK.find((kind) => named.has(kind)) ?? null;
}

/** The kind a status says, for a body that names no reason. */
function kindOfStatus(status: number, text: string): FailureKind {
    if (status === 402) return "credit";
    if (status === 401 || status === 403) return CONTENT.test(text) ? "content" : "key";
    if (status === 404) return "model";
    // Groq's 498 is its flex tier at capacity; Anthropic's and Together's 529
    // and the 503 every provider documents are an overloaded service.
    if (status === 498 || status === 503 || status === 529) return "busy";
    if (status === 429) return BUSY.test(text) ? "busy" : "rate";
    if (status === 408 || status >= 500) return "down";
    return "other";
}

export interface CallErrorShape {
    statusCode?: unknown;
    responseHeaders?: unknown;
    responseBody?: unknown;
    message?: unknown;
    lastError?: unknown;
    cause?: unknown;
}

/** The innermost error that carries a status: a retry wraps its last attempt. */
export function callError(error: unknown, depth = 0): CallErrorShape | null {
    if (typeof error !== "object" || error === null || depth > 4) return null;
    const shape = error as CallErrorShape;
    if (typeof shape.statusCode === "number") return shape;
    return callError(shape.lastError, depth + 1) ?? callError(shape.cause, depth + 1);
}

/** The action ConverseStream is authorized by (AWS ConverseStream reference:
 *  "requires permission for the `bedrock:InvokeModelWithResponseStream`
 *  action"); IAM names it in an AccessDeniedException's message. */
const STREAM_ACTION = /bedrock:InvokeModelWithResponseStream/i;
/** AWS documents ValidationException for ConverseStream but not its wording
 *  for a model that cannot stream ("check `responseStreamingSupported`"), so
 *  the exception name decides and the message only has to speak of streaming
 *  as unsupported. */
const NO_STREAMING = /stream\w*[^.]{0,60}\bnot\b|(\bnot\b|n't|\bno\b)[^.]{0,60}stream/i;

/** The exception an AWS error is, from `x-amzn-ErrorType` (its value can carry
 *  a `:url` suffix) or the body's own type, lower-cased. */
function amazonErrorType(found: CallErrorShape, reasons: readonly string[]): string | null {
    const headers = found.responseHeaders;
    if (typeof headers === "object" && headers !== null) {
        for (const [name, value] of Object.entries(headers as Record<string, unknown>)) {
            if (name.toLowerCase() === "x-amzn-errortype" && typeof value === "string") {
                return (value.split(":")[0] ?? "").trim().toLowerCase();
            }
        }
    }
    return reasons.find((reason) => reason.endsWith("exception")) ?? null;
}

/**
 * Why Amazon Bedrock refused a streamed call, or null for any other error.
 * Pure. Matches the documented exceptions (AccessDeniedException, 403, with the
 * action named in the message; ValidationException, 400) and never an error
 * string of AWS's own invention.
 */
export function bedrockStreamRefusal(error: unknown): BedrockStreamRefusal | null {
    const found = callError(error);
    if (!found) return null;
    const status = found.statusCode as number;
    const { reasons, text: said } = reasonsOf(found.responseBody);
    const text = `${said} ${typeof found.message === "string" ? found.message : ""}`;
    const type = amazonErrorType(found, reasons);
    if (STREAM_ACTION.test(text) && (type === "accessdeniedexception" || status === 403))
        return "permission";
    if (status === 400 && type === "validationexception" && NO_STREAMING.test(text))
        return "no-streaming";
    return null;
}

/** Bedrock's own words for a model this AWS account has no access to:
 *  "<model> is not available for this account" (seen from the service) and
 *  the Marketplace agreement still being created (AWS troubleshooting guide,
 *  MPAgreementBeingCreated: "Your account is not authorized to access this
 *  model"). Only read as Bedrock's when the error is an AWS one. */
const MODEL_ACCESS =
    /is not available for this account|not authorized to access this model|use case details have not been submitted/i;
/** The documented exceptions that mean the same: Anthropic's use case form
 *  not filled (FTUFormNotFilled, 404) and the model's Marketplace agreement
 *  being created (MPAgreementBeingCreated, 403). */
const MODEL_ACCESS_TYPES = ["ftuformnotfilled", "mpagreementbeingcreated"];

/**
 * Whether Amazon Bedrock refused because this AWS account is not entitled to
 * the model, which no key change fixes. Pure.
 */
export function bedrockModelAccessRefused(error: unknown): boolean {
    const found = callError(error);
    if (!found) return false;
    const { reasons, text: said } = reasonsOf(found.responseBody);
    const text = `${said} ${typeof found.message === "string" ? found.message : ""}`;
    const type = amazonErrorType(found, reasons);
    if (type && MODEL_ACCESS_TYPES.includes(type)) return true;
    return MODEL_ACCESS.test(text) && (/bedrock/i.test(text) || hasAmazonHeader(found));
}

/** Bedrock's ValidationException for a model id the Region or account does not
 *  answer to ("The provided model identifier is invalid."). */
const MODEL_ID_INVALID = /provided model identifier is invalid/i;

/**
 * Whether Amazon Bedrock refused the model id itself: the model is not offered
 * under that id in the key's Region for this account (for instance a profile
 * id of another geography, or a model only a profile serves). Neither the key
 * nor the account's access is at fault. Pure.
 */
export function bedrockModelIdInvalid(error: unknown): boolean {
    const found = callError(error);
    if (!found || found.statusCode !== 400) return false;
    const { reasons, text: said } = reasonsOf(found.responseBody);
    const text = `${said} ${typeof found.message === "string" ? found.message : ""}`;
    if (!MODEL_ID_INVALID.test(text)) return false;
    return amazonErrorType(found, reasons) === "validationexception";
}

function hasAmazonHeader(found: CallErrorShape): boolean {
    const headers = found.responseHeaders;
    return (
        typeof headers === "object" &&
        headers !== null &&
        Object.keys(headers).some((name) => name.toLowerCase() === "x-amzn-errortype")
    );
}

/** What `credit.ts` marks a refusal with when the model needs credit the
 *  account does not have and has no free variant. */
export const PAID_MODEL_MARK = "polarPaidModel";

/** Whether an error, or one it wraps, carries that mark. */
export function isPaidModelError(error: unknown, depth = 0): boolean {
    if (typeof error !== "object" || error === null || depth > 4) return false;
    const shape = error as { [PAID_MODEL_MARK]?: unknown; lastError?: unknown; cause?: unknown };
    if (shape[PAID_MODEL_MARK] === true) return true;
    return isPaidModelError(shape.lastError, depth + 1) || isPaidModelError(shape.cause, depth + 1);
}

/**
 * Pure. Structured reasons first, then credit in the message (a 400 or a 429
 * that says the account cannot pay), then the status, then the message. A
 * stream that failed after it started carries no status, only the provider's
 * error object (Anthropic's mid-stream `overloaded_error`): its reasons decide.
 * Anything else is `other`.
 */
export function classifyProviderFailure(error: unknown): ProviderFailure {
    if (isPaidModelError(error)) return { kind: "paid", status: 402 };
    const refusal = bedrockStreamRefusal(error);
    if (refusal) {
        const status = (callError(error)?.statusCode as number | undefined) ?? null;
        return refusal === "permission"
            ? { kind: "key", status, detail: "bedrock-stream-permission" }
            : { kind: "model", status, detail: "bedrock-no-streaming" };
    }
    if (bedrockModelAccessRefused(error)) {
        const status = (callError(error)?.statusCode as number | undefined) ?? null;
        return { kind: "model", status, detail: "bedrock-model-access" };
    }
    if (bedrockModelIdInvalid(error))
        return { kind: "model", status: 400, detail: "bedrock-model-id" };
    const found = callError(error);
    if (!found) {
        const read = reasonsOf(error);
        const named = kindOfReasons(read.reasons);
        if (named) return { kind: named, status: null };
        if (read.code !== null)
            return { kind: kindOfStatus(read.code, read.text), status: read.code };
        return { kind: "other", status: null };
    }
    const status = found.statusCode as number;
    const { reasons, text: said, forwarded } = reasonsOf(found.responseBody);
    const text = `${said} ${typeof found.message === "string" ? found.message : ""}`;
    const named = kindOfReasons(reasons);
    if (status === 402 && NO_KEY_SENT.test(text)) return { kind: "key", status };
    if (PLAN_ONLY.test(text)) return { kind: "paid", status };
    if (named === "credit" || (named !== "busy" && CREDIT.test(text))) {
        return { kind: "credit", status };
    }
    // OpenRouter forwards an upstream provider's own 429 with the provider's
    // name on it: that limit is the provider's, shared by everyone routed there.
    if (status === 429 && forwarded) {
        return { kind: "busy", status };
    }
    // A generic server-error type on a 4xx (Ollama's 404 `api_error`) says
    // less than the status does.
    // A refusal for the conversation's content is not the key's fault, whatever reason code it wears.
    if ((status === 401 || status === 403 || named === "key") && CONTENT.test(text))
        return { kind: "content", status };
    if (named && !(named === "down" && status < 500)) return { kind: named, status };
    if (status === 429 && BUSY.test(text)) return { kind: "busy", status };
    if (status < 500 && status !== 404 && MODEL.test(text)) return { kind: "model", status };
    if (status === 400 && KEY_SETUP.test(text)) return { kind: "key", status };
    return { kind: kindOfStatus(status, text), status };
}

/** Most refusals a failure lists. */
export const TRIED_MOST = 32;

/** What the stream's error part carries to the panel. */
export const polarFailureSchema = z.object({
    code: z.literal("provider"),
    kind: z.enum(FAILURE_KINDS),
    /** The provider's display name, as the picker shows it. */
    provider: z.string().max(80),
    /** Its integration slug, so the panel can offer a model elsewhere. */
    slug: z.string().max(64),
    /** Whose key was spent: the reader's own, or the deployment's. */
    payer: z.enum(["own", "instance"]),
    /** The model that failed, as the picker names it: the one the provider
     *  refused, which is not always the one picked. Absent on a failure
     *  stored before it was recorded. */
    model: z.string().max(160).optional(),
    /** The specific cause, when the kind's sentence alone would mislead. */
    detail: z.enum(FAILURE_DETAILS).optional(),
    /** The provider's own sentence about the refusal (`providerSaid`), only
     *  on the reader's own key: on the deployment's key it is about an
     *  account the reader does not hold. */
    said: z.string().max(300).optional(),
    /** Every model the turn asked before it gave up, in order, when it asked
     *  more than one: the reader sees each and why, not only the last. */
    tried: z
        .array(
            z.object({
                provider: z.string().max(80),
                model: z.string().max(160),
                kind: z.enum(FAILURE_KINDS),
                /** The key's name, set only when the same model was asked on
                 *  more than one key, so the entries do not read as repeats. */
                key: z.string().max(40).optional()
            })
        )
        .max(TRIED_MOST)
        .optional(),
    /** The model was picked by hand and the person keeps picked models to
     *  themselves (`pinnedFallsBack` off), so nothing else was asked. */
    keptToPick: z.literal(true).optional()
});
export type PolarFailure = z.infer<typeof polarFailureSchema>;

/** Why a turn on the person's own Claude subscription did not answer: the
 *  runner's machine words (`chat.event` errors), `offline` for nowhere to run
 *  it (no computer online and no subscription linked), and for a turn run on
 *  the server, `relink` (the linked subscription was refused) and
 *  `server-unavailable` (Claude Code could not be prepared there). Each is a
 *  `polar.claudeSubscription` sentence. */
export const SUBSCRIPTION_FAILURES = [
    "signed-out",
    "rate-limited",
    "not-installed",
    "failed",
    "offline",
    "relink",
    "server-unavailable"
] as const;
export type SubscriptionFailure = (typeof SUBSCRIPTION_FAILURES)[number];

export const subscriptionFailureSchema = z.object({
    code: z.literal("subscription"),
    reason: z.enum(SUBSCRIPTION_FAILURES)
});
export type SubscriptionFailureRecord = z.infer<typeof subscriptionFailureSchema>;

/** A subscription failure a stream reported, or null for anything else. */
export function decodeSubscriptionFailure(
    text: string | undefined
): SubscriptionFailureRecord | null {
    if (!text) return null;
    try {
        const parsed = subscriptionFailureSchema.safeParse(JSON.parse(text));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

export function encodePolarFailure(failure: PolarFailure): string {
    return JSON.stringify(failure);
}

/** The failure a stream reported, or null for anything else - an older build's
 *  bare `polar_failed`, a dropped connection. */
export function decodePolarFailure(text: string | undefined): PolarFailure | null {
    if (!text) return null;
    try {
        const parsed = polarFailureSchema.safeParse(JSON.parse(text));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/** A turn refused because its chat is still answering the one before (409 `running`). */
export interface RunningRefusal {
    code: "running";
}

const runningRefusalSchema = z.object({ error: z.literal("running") });

/** A turn refused before any model was asked because its routing could not
 *  place it (`router/profile-route.ts`): an `auto:<name>` naming no profile,
 *  or images or tools no model it may land on takes. */
export const ROUTE_REFUSALS = [
    "unknown_profile",
    "no_tool_model",
    "no_vision_model",
    "group_limit",
    "model_not_allowed",
    "spend_limit",
    "feature_off"
] as const;
export interface RouteRefusal {
    code: "route";
    reason: (typeof ROUTE_REFUSALS)[number];
}

const routeRefusalSchema = z.object({ error: z.enum(ROUTE_REFUSALS) });

/** Why a send got no answer at all: a provider's refusal, the chat still
 *  answering, or null for anything else. */
export function decodeLooseFailure(
    text: string | undefined
): PolarFailure | RunningRefusal | RouteRefusal | RuleFailure | null {
    const failure = decodePolarFailure(text) ?? decodeRuleFailure(text);
    if (failure || !text) return failure;
    try {
        const json: unknown = JSON.parse(text);
        const route = routeRefusalSchema.safeParse(json);
        if (route.success) return { code: "route", reason: route.data.error };
        return runningRefusalSchema.safeParse(json).success ? { code: "running" } : null;
    } catch {
        return null;
    }
}

/**
 * Why a turn has no answer, kept in the conversation as a part of the answer it
 * replaced, so a reload, another device and the chat's history all show it.
 * A provider's refusal, the shared key's ceiling, or a file the model could not
 * be handed.
 */
/** Why a turn on a model served on the person's own computer did not answer:
 *  `offline` (that computer is not connected), `unreachable` (nothing answers
 *  at the server's port), `model-missing` (the server no longer has that
 *  model), `rate-limited` (the server is busy), `not-allowed` (the computer no
 *  longer allows that address), `failed` (anything else). Each is a
 *  `polar.localModels.errors` sentence, with the server's name. */
export const LOCAL_FAILURES = [
    "offline",
    "unreachable",
    "model-missing",
    "rate-limited",
    "not-allowed",
    "failed"
] as const;
export type LocalFailure = (typeof LOCAL_FAILURES)[number];

export const localFailureSchema = z.object({
    code: z.literal("local"),
    reason: z.enum(LOCAL_FAILURES),
    /** The server's display name (Ollama, LM Studio, vLLM, llama.cpp). */
    server: z.string().max(40)
});
export type LocalFailureRecord = z.infer<typeof localFailureSchema>;

/** A local model failure a stream reported, or null for anything else. */
export function decodeLocalFailure(text: string | undefined): LocalFailureRecord | null {
    if (!text) return null;
    try {
        const parsed = localFailureSchema.safeParse(JSON.parse(text));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

/** A turn one of the AI rules stopped (`rules/guard.ts`): refused, put to the
 *  person first, or refused because the rules could not be read. */
export const ruleFailureSchema = z.object({
    code: z.literal("rule"),
    reason: z.enum(["blocked", "ask", "unavailable"]),
    rule: z.string().max(80),
    /** The rule's own words to the person, when it has any. */
    message: z.string().max(500),
    /** What "send anyway" confirms. */
    ask: z.string().max(64).optional()
});
export type RuleFailure = z.infer<typeof ruleFailureSchema>;

export function decodeRuleFailure(text: string | undefined): RuleFailure | null {
    if (!text) return null;
    try {
        const parsed = ruleFailureSchema.safeParse(JSON.parse(text));
        return parsed.success ? parsed.data : null;
    } catch {
        return null;
    }
}

export const storedFailureSchema = z.discriminatedUnion("code", [
    ruleFailureSchema,
    polarFailureSchema,
    z.object({
        code: z.literal("usage_limit"),
        used: z.number().nonnegative(),
        amount: z.number().nonnegative(),
        period: z.enum(["day", "week", "month"])
    }),
    z.object({
        code: z.literal("file_unreadable"),
        name: z.string().max(255),
        /** Absent on a failure stored before it was known: the kind of file. */
        reason: z.enum(["type", "missing", "budget"]).optional()
    }),
    z.object({ code: z.literal("too_many_runs"), max: z.number().int().min(1).max(100) }),
    /** A UserPromptSubmit hook of the person's refused the message (`user-hooks/chat.ts`). */
    z.object({ code: z.literal("hook_blocked"), reason: z.string().max(2_000) }),
    /** The turn ended with nothing to show, asked twice (`unanswered.ts`). */
    z.object({
        code: z.literal("no_answer"),
        reason: z.enum(["length", "content", "empty", "error"])
    }),
    subscriptionFailureSchema,
    localFailureSchema
]);
export type StoredFailure = z.infer<typeof storedFailureSchema>;

/** The message part a failure is stored as. */
export const FAILURE_PART = "data-polar-failure";

type Part = UIMessage["parts"][number];

function isFailurePart(part: Part): boolean {
    return part.type === FAILURE_PART;
}

/** The failure a message part carries, or null for any other part or a stored
 *  one that no longer reads. */
export function failureOf(part: Part): StoredFailure | null {
    if (!isFailurePart(part)) return null;
    const parsed = storedFailureSchema.safeParse((part as { data?: unknown }).data);
    return parsed.success ? parsed.data : null;
}

/** The failure a message ends with, if any. */
export function messageFailure(message: UIMessage | undefined): StoredFailure | null {
    for (const part of [...(message?.parts ?? [])].reverse()) {
        const failure = failureOf(part);
        if (failure) return failure;
    }
    return null;
}

/** Whether a stored failure is a provider refusing what the conversation said,
 *  including one stored before `content` existed, read from the provider's own words. */
export function refusedForContent(failure: StoredFailure | null): boolean {
    if (!failure || failure.code !== "provider") return false;
    if (failure.kind === "content") return true;
    return (failure.kind === "key" || failure.kind === "other") && CONTENT.test(failure.said ?? "");
}

/**
 * The conversation as a model may read it: failures are for the person, not the
 * model, and an answer that held nothing but one is left out entirely - a
 * provider refuses an empty assistant message. A message the provider refused
 * for its content is left out too, with its answer, so the conversation goes on
 * without it instead of every later message being refused for it - except the
 * newest one, which is what is being asked now.
 */
export function withoutFailures<T extends UIMessage>(messages: readonly T[]): T[] {
    let lastUser = -1;
    messages.forEach((message, index) => {
        if (message.role === "user") lastUser = index;
    });
    const dropped = new Set<number>();
    messages.forEach((message, index) => {
        if (message.role !== "assistant" || !refusedForContent(messageFailure(message))) return;
        dropped.add(index);
        for (let at = index - 1; at >= 0 && messages[at]!.role === "user" && at !== lastUser; at--)
            dropped.add(at);
    });
    return messages.flatMap((message, index) => {
        if (dropped.has(index)) return [];
        if (!message.parts.some(isFailurePart)) return [message];
        const parts = message.parts.filter((part) => !isFailurePart(part));
        const empty = parts.every((part) => part.type === "step-start");
        return message.role === "assistant" && empty ? [] : [{ ...message, parts }];
    });
}

/**
 * The parts to store for a message whose row already holds `stored`: a failure
 * the row keeps survives a later turn re-sending the message without it, from a
 * screen that never received it.
 */
export function keepStoredFailures(incoming: readonly Part[], stored: unknown): Part[] {
    if (incoming.some(isFailurePart) || !Array.isArray(stored)) return [...incoming];
    const kept = (stored as Part[]).filter(
        (part) => !!part && typeof part === "object" && failureOf(part) !== null
    );
    return [...incoming, ...kept];
}

/** One log line for a failed call: provider, status and kind, never the body
 *  or a stack, so a key that keeps failing does not bury the log. */
export function failureLogLine(
    what: string,
    provider: string,
    failure: ProviderFailure,
    error?: unknown
): string {
    const line = `polar: ${what} failed at ${provider} (${failure.status ?? "no status"}, ${failure.kind})`;
    // What the provider said, scrubbed: "400, other" alone leaves a refusal
    // nobody can act on without reproducing it.
    return error === undefined ? line : `${line}: ${scrubbedBody(error)}`;
}

/** Characters of a refusal's body a log line keeps. */
const LOGGED_BODY_MOST = 200;

/** Anything in a body that could name a credential or an account: a key or
 *  token shaped string, an id with a known prefix, a UUID, an email, a long
 *  run of letters and digits. */
const SECRETISH = [
    /[\w.+-]+@[\w-]+(\.[\w-]+)+/g,
    /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi,
    /\b(sk|pk|rk|gsk|csk|xai|key|org|acct|account|user|proj|project|ws|wrkspc|req|sess)[-_][\w-]{4,}/gi,
    /\b(Bearer|Basic)\s+\S+/gi,
    /[A-Za-z0-9_\-]{24,}/g
];

/** A refusal's body as a log may hold it: its first characters with every
 *  credential- or account-shaped string replaced. Pure. */
export function scrubbedBody(error: unknown): string {
    const found = callError(error);
    const raw = found?.responseBody ?? (error instanceof Error ? error.message : error);
    let text =
        typeof raw === "string"
            ? raw
            : (() => {
                  try {
                      return JSON.stringify(raw) ?? "";
                  } catch {
                      return "";
                  }
              })();
    text = text.slice(0, BODY_MOST);
    for (const pattern of SECRETISH) text = text.replace(pattern, "[redacted]");
    return text.replace(/\s+/g, " ").trim().slice(0, LOGGED_BODY_MOST);
}

/** Characters of the provider's own sentence a reader is shown. */
const SAID_MOST = 280;

/**
 * What the provider said about a refusal, in its own words, for the person
 * whose key it is: Venice's "Insufficient USD or Diem balance to complete
 * request", Groq's "The model ... does not support chat completions". Only
 * the sentence a body carries (`message`, `error`), never the rest of it, with
 * every credential- or account-shaped string replaced. Null when the body
 * holds no sentence. Pure.
 */
export function providerSaid(error: unknown): string | null {
    const found = callError(error);
    const body =
        found?.responseBody ?? (typeof error === "object" && error !== null ? error : null);
    let text = body === null || body === undefined ? "" : reasonsOf(body).text;
    if (!text && found && typeof found.message === "string") text = found.message;
    text = text.replace(/\s+/g, " ").trim();
    if (!text) return null;
    for (const pattern of SECRETISH) text = text.replace(pattern, "[redacted]");
    return text.length > SAID_MOST ? `${text.slice(0, SAID_MOST - 3)}...` : text;
}

/** One log line for a refusal the router moved past: who, which model, what
 *  it was read as, and the scrubbed start of what the provider said, so a
 *  report shows the whole trail of a turn. */
export function refusalLogLine(
    provider: string,
    model: string,
    failure: ProviderFailure,
    error: unknown
): string {
    return `polar: ${provider}/${model} refused (${failure.status ?? "no status"}, ${failure.kind}): ${scrubbedBody(error)}`;
}

/** How a ChatGPT plan out of its window is told to a caller, and how a run that
 *  ended on it starts its stored error. */
export const PLAN_LIMIT_MESSAGE = "ChatGPT plan limit reached";

const usageLimitSchema = z.object({
    error: z.object({
        type: z.string().optional(),
        resets_at: z.number().positive().optional(),
        resets_in_seconds: z.number().positive().optional()
    })
});

/**
 * A 429 that says when it ends: ChatGPT's `usage_limit_reached` body carries
 * `resets_at` (unix seconds) and `resets_in_seconds`. Null for any other
 * refusal, and for a reset already past. Pure.
 */
export function usageLimitOf(
    error: unknown,
    now = Date.now()
): { resetAt: number; plan: boolean } | null {
    const found = callError(error);
    if (found?.statusCode !== 429 || typeof found.responseBody !== "string") return null;
    let json: unknown;
    try {
        json = JSON.parse(found.responseBody);
    } catch {
        return null;
    }
    const parsed = usageLimitSchema.safeParse(json);
    if (!parsed.success) return null;
    const { type, resets_at: at, resets_in_seconds: seconds } = parsed.data.error;
    const resetAt = at ? at * 1000 : seconds ? now + seconds * 1000 : null;
    if (resetAt === null || resetAt <= now || Number.isNaN(new Date(resetAt).getTime()))
        return null;
    return { resetAt, plan: type === "usage_limit_reached" };
}
