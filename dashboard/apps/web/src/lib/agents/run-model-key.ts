/**
 * How a repository run uses a model that only this instance can reach: a
 * ChatGPT or Claude plan, a computer's local models, a deployment server.
 *
 * The run does not get the sign-in. It gets this instance's own OpenAI-compatible
 * API as its endpoint (`/api/v1`, the one `lib/polar/compat/chat.ts` serves) and a
 * key made for that one run: signed (`scoped-model-token.ts`), carrying its own
 * expiry, and accepted only while the run is queued or running and only for the
 * model it was dispatched on. Nothing stores it, and the run ending, being
 * canceled, or the repository being switched off revokes it.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { isTerminalRunState, type AgentRunState } from "@polaris/core";
import { TIMEOUT_MINUTES } from "@/lib/agents/agent-workflow";
import { compatModelOf } from "@/lib/agents/repo-model";
import { mintScopedToken, readScopedToken, type TokenKind } from "@/lib/agents/scoped-model-token";
import { polarCatalogue } from "@/lib/polar/models";

const KIND: TokenKind = { prefix: "rn.", label: "run-model" };

/** The runtime's one routing slug for "an OpenAI-compatible endpoint, model from the environment". */
export const RUN_ENDPOINT_MODEL = "openai-compatible/byok";
/** After the job's own ceiling, so a run cut at the limit still closes out its calls. */
const GRACE_MS = 5 * 60_000;
/** What an endpoint that publishes no catalog is told a run may write at once. */
const MAX_OUTPUT_TOKENS = 16_384;

/** When a run's key stops working whatever the run says: its ceiling plus a grace. */
export function runKeyExpiry(startedAt: Date): Date {
    return new Date(startedAt.getTime() + TIMEOUT_MINUTES * 60_000 + GRACE_MS);
}

export function runModelToken(runId: string, startedAt: Date): string {
    return mintScopedToken(KIND, runId, runKeyExpiry(startedAt));
}

/** Who a run key spends for, and the one `provider/model` it may call. */
export interface RunKeyHolder {
    runId: string;
    userId: string;
    model: string;
}

/** The run a key was made for, while it is live; else null. */
export async function runForModelToken(
    token: string,
    now = Date.now()
): Promise<RunKeyHolder | null> {
    const runId = readScopedToken(KIND, token, true, now);
    if (!runId) return null;
    const row = await prisma.agentRun.findUnique({
        where: { id: runId },
        select: { state: true, model: true, repo: { select: { ownerId: true, enabled: true } } }
    });
    if (!row || !row.repo.enabled || isTerminalRunState(row.state as AgentRunState)) return null;
    const model = compatModelOf(row.model);
    return model ? { runId, userId: row.repo.ownerId, model } : null;
}

/** What a run on an instance model is told, in place of a provider key. */
export interface RunEndpoint {
    /** The model slug the runtime starts on. */
    model: string;
    /** Added over the run's provider keys. */
    secrets: Record<string, string>;
}

/**
 * The endpoint, key and model a run on `storedModel` is handed, or null when
 * the model is an ordinary provider's. The window comes from the owner's own
 * catalog, because an endpoint publishes none and a run told nothing answers
 * in slices most models refuse.
 */
export async function runEndpointFor(input: {
    ownerId: string;
    storedModel: string;
    runId: string;
    startedAt: Date;
    apiUrl: string;
}): Promise<RunEndpoint | null> {
    const compat = compatModelOf(input.storedModel);
    if (!compat) return null;
    const secrets: Record<string, string> = {
        OPENAI_COMPATIBLE_BASE_URL: `${input.apiUrl.replace(/\/+$/, "")}/api/v1`,
        OPENAI_COMPATIBLE_API_KEY: runModelToken(input.runId, input.startedAt),
        OPENAI_COMPATIBLE_MODEL: compat,
        OPENAI_COMPATIBLE_MAX_OUTPUT: String(MAX_OUTPUT_TOKENS)
    };
    const [provider, ...rest] = compat.split("/");
    const catalogue = await polarCatalogue(input.ownerId).catch(() => []);
    const known = catalogue
        .find((entry) => entry.provider === provider)
        ?.models.find((entry) => entry.model === rest.join("/"));
    if (known?.contextTokens && known.contextTokens > 0)
        secrets.OPENAI_COMPATIBLE_CONTEXT = String(known.contextTokens);
    return { model: RUN_ENDPOINT_MODEL, secrets };
}
