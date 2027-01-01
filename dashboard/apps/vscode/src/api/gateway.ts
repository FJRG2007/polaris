/**
 * Polar's chat-completions wire: the model list, and an answer whole or as it
 * is written. Asked at `/api/polar/v1`, and once at `/api/v1` on a Polaris
 * that does not have that address yet.
 */

import { z } from "zod";
import * as vscode from "vscode";
import { readSse } from "@polaris/sdk";
import { PolarisError, serverSentence } from "./errors";
import type { PolarisClient, RequestOptions } from "./client";

export interface WireMessage {
    readonly role: "system" | "user" | "assistant";
    readonly content: string;
}

export async function gateway(client: PolarisClient, method: string, path: string, options?: RequestOptions): Promise<Response> {
    try {
        return await client.request(method, `/api/polar/v1${path}`, options);
    } catch (caught) {
        if (!(caught instanceof PolarisError) || caught.status !== 404) throw caught;
        return client.request(method, `/api/v1${path}`, options);
    }
}

const models = z.object({ data: z.array(z.object({ id: z.string(), display_name: z.string().optional() })) });

/** The models this key can ask, Automatic first. */
export async function listModels(client: PolarisClient, signal?: AbortSignal): Promise<{ id: string; name: string }[]> {
    const response = await gateway(client, "GET", "/models", signal ? { signal } : {});
    const parsed = models.safeParse(await response.json().catch(() => null));
    const rows = parsed.success ? parsed.data.data : [];
    return [
        { id: "auto", name: vscode.l10n.t("Automatic") },
        ...rows.filter((row) => row.id !== "auto").map((row) => ({ id: row.id, name: row.display_name || row.id }))
    ];
}

const chunk = z.object({
    choices: z.array(z.object({ delta: z.object({ content: z.string().nullish() }).nullish() })).nullish(),
    error: z.unknown().optional()
});

/** The answer's pieces, in the order the model writes them. */
export async function* streamChat(
    client: PolarisClient,
    model: string,
    messages: WireMessage[],
    signal: AbortSignal
): AsyncGenerator<string> {
    const response = await gateway(client, "POST", "/chat/completions", { body: { model, messages, stream: true }, signal });
    if (!response.body) throw new PolarisError("server", vscode.l10n.t("Polaris sent no answer. Try again."));
    for await (const frame of readSse(response.body, { retry: null, lastId: null })) {
        if (frame.data === "[DONE]") return;
        let raw: unknown;
        try {
            raw = JSON.parse(frame.data);
        } catch {
            continue;
        }
        const parsed = chunk.safeParse(raw);
        if (!parsed.success) continue;
        if (parsed.data.error)
            throw new PolarisError("server", serverSentence(frame.data) || vscode.l10n.t("The model stopped with an error. Try again."));
        const piece = parsed.data.choices?.[0]?.delta?.content;
        if (piece) yield piece;
    }
}

/** A whole answer, for what is not shown as it is written. */
export async function completeChat(
    client: PolarisClient,
    model: string,
    messages: WireMessage[],
    signal: AbortSignal,
    maxTokens?: number
): Promise<string> {
    const response = await gateway(client, "POST", "/chat/completions", {
        body: { model, messages, stream: false, ...(maxTokens ? { max_tokens: maxTokens } : {}) },
        signal
    });
    const parsed = z
        .object({ choices: z.array(z.object({ message: z.object({ content: z.string().nullish() }) })).min(1) })
        .safeParse(await response.json().catch(() => null));
    if (!parsed.success) throw new PolarisError("server", vscode.l10n.t("Polaris sent no answer. Try again."));
    return parsed.data.choices[0]?.message.content ?? "";
}
