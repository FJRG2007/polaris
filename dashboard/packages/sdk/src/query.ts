/**
 * `query()`: one prompt to a Polaris agent session, followed to the end of
 * its turn as headless messages - the call shape of the Claude Agent SDK's
 * `query({ prompt, options })`, over the session API.
 *
 * Without `resume` a session is started; with it, that session is prompted
 * and only what the prompt starts is read. The last message is always a
 * `result`. Aborting the signal stops the turn on Polaris too, the way the
 * SDK's `abortController` cancels a run.
 *
 * Source: https://code.claude.com/docs/en/agent-sdk/typescript (`query()`,
 * `Options.resume`, `Options.model`, `Options.abortController`).
 */

import { createPolarisClient, type PolarisClient, type PolarisClientOptions } from "./client.js";
import { HeadlessTurn, turnOutcome, type HeadlessMessage, type TurnOutcome } from "./headless.js";

export interface QueryOptions {
    /** A client to reuse; otherwise one is made from `baseUrl` and `token`. */
    readonly client?: PolarisClient;
    readonly baseUrl?: string;
    readonly token?: string;
    readonly fetch?: PolarisClientOptions["fetch"];
    /** Prompt this session instead of starting one (the `session_id` of an earlier result). */
    readonly resume?: string;
    /** For a new session: the repository, as "owner/name". */
    readonly repo?: string;
    /** For a new session: which coding agent runs it. */
    readonly agent?: string;
    /** For a new session: the model, as "provider/model". */
    readonly model?: string;
    readonly title?: string;
    /** End the session once the turn is over. */
    readonly stopWhenDone?: boolean;
    readonly signal?: AbortSignal;
}

function clientOf(options: QueryOptions): PolarisClient {
    if (options.client) return options.client;
    if (!options.baseUrl || !options.token) throw new TypeError("query() needs a client, or a baseUrl and a token.");
    return createPolarisClient({
        baseUrl: options.baseUrl,
        token: options.token,
        ...(options.fetch ? { fetch: options.fetch } : {})
    });
}

/** Every message of the turn `prompt` starts, its `result` last. */
export async function* query({ prompt, options = {} }: { prompt: string; options?: QueryOptions }): AsyncGenerator<HeadlessMessage, void> {
    const client = clientOf(options);
    let id: string;
    let after: string | undefined;
    if (options.resume) {
        const detail = await client.sessions.get(options.resume);
        id = detail.session.id;
        after = detail.cursor;
        await client.sessions.prompt(id, { text: prompt });
    } else {
        const started = await client.sessions.create({
            prompt,
            repo: options.repo ?? "",
            agent: options.agent ?? "claude",
            title: options.title ?? "",
            model: options.model ?? ""
        });
        id = started.session.id;
    }
    const turn = new HeadlessTurn(id, { model: options.model });
    const onAbort = () => void client.sessions.abort(id).catch(() => undefined);
    options.signal?.addEventListener("abort", onAbort, { once: true });
    let outcome: TurnOutcome = "ended";
    // The first session frame is the state the stream opened on - still
    // "waiting" on a session a resume just answered - not news.
    let opened = false;
    try {
        for await (const frame of client.sessions.events(id, { after, signal: options.signal })) {
            yield* turn.push(frame);
            const snapshot = frame.type === "session" && !opened;
            if (frame.type === "session") opened = true;
            const ends = snapshot ? null : turnOutcome(frame);
            if (ends) {
                outcome = ends;
                break;
            }
        }
    } finally {
        options.signal?.removeEventListener("abort", onAbort);
    }
    if (options.stopWhenDone) await client.sessions.stop(id);
    yield turn.result(outcome, options.signal?.aborted ? "Interrupted." : undefined);
}
