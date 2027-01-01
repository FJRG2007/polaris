/**
 * A live voice call in a Polar chat on ElevenLabs Agents, opened on the
 * person's own ElevenLabs key - the same key Polar's dictation and read-aloud
 * spend, entered in the Models keys dialog.
 *
 * ElevenLabs runs a call against an agent stored on the account, so the key
 * sets one up the first time and finds it again after, with nothing for the
 * person to do:
 *
 * 1. `ask_polar` as a client tool (`GET /v1/convai/tools?search=`, else
 *    `POST /v1/convai/tools`, elevenlabs.io/docs/api-reference/tools/create).
 *    Tools are referenced by id: inline tools on the prompt are deprecated.
 * 2. The agent, with that tool in `prompt.tool_ids` and the prompt and language
 *    left open to the call's own override (`GET /v1/convai/agents?search=`,
 *    else `POST /v1/convai/agents/create`,
 *    elevenlabs.io/docs/api-reference/agents/create).
 * 3. A signed URL for one conversation
 *    (`GET /v1/convai/conversation/get-signed-url`), which must be opened
 *    within 15 minutes (elevenlabs.io/docs/agents-platform/customization/authentication).
 *
 * The browser only ever sees the signed URL. The agent id is remembered per
 * key in this process, so a call after the first is one request.
 *
 * Server-only.
 */

import { z } from "zod";
import type { HistoryLine } from "@/lib/polar/voice-models";
import { createHash } from "node:crypto";
import { ASK_POLAR_TOOL, ELEVENLABS_CALL_SECONDS, type LiveGrant } from "@/lib/polar/live-voice";
import { ASK_POLAR_DEFINITION, liveInstructions } from "@/lib/polar/voice-realtime";

export const ELEVENLABS_API = "https://api.elevenlabs.io";
/** The stored agent's name, how it is found again. Versioned: an agent made
 *  to another shape is left alone, never reused. v2: calls run an hour, not
 *  ElevenLabs' default ten minutes. */
export const ELEVENLABS_AGENT_NAME = "Polar live call v2";
/** How long a signed URL may be used to start the conversation. */
const OPEN_SECONDS = 15 * 60;
/** How long `ask_polar` may take before ElevenLabs gives up on it (1-120). */
const TOOL_TIMEOUT_SECONDS = 120;
const REQUEST_TIMEOUT_MS = 15_000;
/** Agent ids remembered, by key hash; the oldest goes first past this. */
const REMEMBERED_MOST = 500;

const agentIds = new Map<string, string>();

/** For tests: forgets every remembered agent. */
export function forgetElevenLabsAgents(): void {
    agentIds.clear();
}

const toolList = z.object({
    tools: z.array(
        z
            .object({
                id: z.string().min(1).max(256),
                tool_config: z.object({ name: z.string(), type: z.string() }).passthrough()
            })
            .passthrough()
    )
});
const toolCreated = z.object({ id: z.string().min(1).max(256) });
const agentList = z.object({
    agents: z.array(
        z.object({ agent_id: z.string().min(1).max(256), name: z.string() }).passthrough()
    )
});
const agentCreated = z.object({ agent_id: z.string().min(1).max(256) });
const signedUrl = z.object({
    // The socket on ElevenLabs' own host and nowhere else.
    signed_url: z
        .string()
        .max(4_096)
        .regex(
            /^wss:\/\/api(\.[a-z]{2})?(\.residency)?\.elevenlabs\.io\/v1\/convai\/conversation\?/
        )
});

/** A refusal that means the key is no good, apart from any other failure. */
class Refused extends Error {
    constructor(readonly status: number) {
        super(`elevenlabs answered ${status}`);
    }
}

type Fetch = typeof fetch;

async function call<T>(
    fetcher: Fetch,
    apiKey: string,
    path: string,
    schema: z.ZodType<T>,
    body?: unknown
): Promise<T> {
    const response = await fetcher(`${ELEVENLABS_API}${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: {
            "xi-api-key": apiKey,
            ...(body === undefined ? {} : { "Content-Type": "application/json" })
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        cache: "no-store"
    });
    if (!response.ok) throw new Refused(response.status);
    return schema.parse(await response.json());
}

/** `ask_polar` as ElevenLabs stores a client tool. */
export function askPolarToolConfig() {
    return {
        tool_config: {
            type: "client",
            name: ASK_POLAR_TOOL,
            description: ASK_POLAR_DEFINITION.description,
            parameters: {
                type: "object",
                properties: {
                    request: {
                        type: "string",
                        description: "What the person asked, in their words."
                    }
                },
                required: ["request"]
            },
            // The call waits for Polar's answer and reads it out.
            expects_response: true,
            response_timeout_secs: TOOL_TIMEOUT_SECONDS
        }
    };
}

/** The stored agent: the tool by id, prompt and language open to each call. */
export function agentConfig(toolId: string) {
    return {
        name: ELEVENLABS_AGENT_NAME,
        conversation_config: {
            agent: {
                // Empty: the agent waits for the person to speak first.
                first_message: "",
                language: "en",
                prompt: { prompt: liveInstructions(null), tool_ids: [toolId] }
            },
            conversation: { max_duration_seconds: ELEVENLABS_CALL_SECONDS }
        },
        platform_settings: {
            overrides: {
                conversation_config_override: {
                    agent: { language: true, prompt: { prompt: true } }
                }
            }
        }
    };
}

async function toolId(fetcher: Fetch, apiKey: string): Promise<string> {
    const listed = await call(
        fetcher,
        apiKey,
        `/v1/convai/tools?search=${ASK_POLAR_TOOL}&types=client&page_size=100`,
        toolList
    );
    const found = listed.tools.find(
        (tool) => tool.tool_config.type === "client" && tool.tool_config.name === ASK_POLAR_TOOL
    );
    if (found) return found.id;
    return (await call(fetcher, apiKey, "/v1/convai/tools", toolCreated, askPolarToolConfig())).id;
}

async function agentId(fetcher: Fetch, apiKey: string): Promise<string> {
    const search = encodeURIComponent(ELEVENLABS_AGENT_NAME);
    const listed = await call(
        fetcher,
        apiKey,
        `/v1/convai/agents?search=${search}&page_size=100`,
        agentList
    );
    const found = listed.agents.find((agent) => agent.name === ELEVENLABS_AGENT_NAME);
    if (found) return found.agent_id;
    const tool = await toolId(fetcher, apiKey);
    return (
        await call(fetcher, apiKey, "/v1/convai/agents/create", agentCreated, agentConfig(tool))
    ).agent_id;
}

function remember(hash: string, id: string): void {
    agentIds.delete(hash);
    agentIds.set(hash, id);
    if (agentIds.size > REMEMBERED_MOST) agentIds.delete(agentIds.keys().next().value as string);
}

/** The agent's language for a locale: its primary subtag, or none. Pure. */
export function agentLanguage(lang: string | null): string | null {
    const primary = lang?.split(/[-_]/)[0]?.toLowerCase() ?? "";
    return /^[a-z]{2}$/.test(primary) ? primary : null;
}

/**
 * A signed URL for one ElevenLabs live call, or null when ElevenLabs refused
 * or did not answer. The key is only sent to ElevenLabs and never returned.
 */
export async function mintElevenLabsCall(input: {
    apiKey: string;
    lang: string | null;
    fetch?: Fetch;
    now?: () => number;
    history?: readonly HistoryLine[];
    onRefused?: (status: number) => void;
}): Promise<Extract<LiveGrant, { provider: "elevenlabs" }> | null> {
    const fetcher = input.fetch ?? fetch;
    const now = (input.now ?? Date.now)();
    const hash = createHash("sha256").update(input.apiKey).digest("hex");
    try {
        let id = agentIds.get(hash) ?? null;
        let url: string | null = null;
        for (let attempt = 0; attempt < 2 && !url; attempt++) {
            id ??= await agentId(fetcher, input.apiKey);
            try {
                url = (
                    await call(
                        fetcher,
                        input.apiKey,
                        `/v1/convai/conversation/get-signed-url?agent_id=${encodeURIComponent(id)}`,
                        signedUrl
                    )
                ).signed_url;
            } catch (error) {
                // A remembered agent deleted on the account: found or made again, once.
                if (!(error instanceof Refused) || error.status !== 404 || attempt > 0) throw error;
                agentIds.delete(hash);
                id = null;
            }
        }
        if (!url || !id) return null;
        remember(hash, id);
        return {
            provider: "elevenlabs",
            signedUrl: url,
            prompt: liveInstructions(input.lang, input.history),
            language: agentLanguage(input.lang),
            expiresAt: Math.floor(now / 1000) + OPEN_SECONDS
        };
    } catch (error) {
        // The status or the error's name only: a body may quote the request.
        const reason =
            error instanceof Refused
                ? String(error.status)
                : error instanceof Error
                  ? error.name
                  : "error";
        console.warn(`polar: no ElevenLabs live call (${reason})`);
        if (error instanceof Refused) input.onRefused?.(error.status);
        return null;
    }
}
