/**
 * The browser's side of `/api/polar/code/*` for the session lifecycle: reads
 * and presses in the wire format `codeAnswer` writes. A refusal the server
 * words comes back as `{ error }`; a request that fails outright rejects, for
 * the caller to say in its own words.
 */

import { readPoll } from "@/lib/poll-fetch";
import { fromWire } from "@/lib/app-bundles/wire";

export function readLifecycle<T>(path: string, query: Record<string, string> = {}, signal?: AbortSignal): Promise<T> {
    return readPoll<T>(path, query, signal);
}

export async function postLifecycle<T>(path: string, body: unknown): Promise<T> {
    const response = await fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body)
    });
    if (!response.ok) throw new Error(`${path} answered ${response.status}`);
    const answer = (await response.json()) as { value?: unknown };
    return fromWire(answer.value) as T;
}
