/**
 * The browser half of `poll-route`: one timed read, asked through its route.
 *
 * Rejects when the read could not be had - a failed request, a refusal, an
 * abort - the way the server action it replaces rejected, so a caller's existing
 * failure handling keeps working unchanged.
 */

import { z } from "zod";
import { useCallback, useEffect, useRef } from "react";
import { fromWire } from "@/lib/app-bundles/wire";
import { isNetworkFailure } from "@/lib/reachability";

const answerSchema = z.object({ value: z.unknown() });

/** The waits before a read the network cut is asked again. */
const RETRY_WAITS_MS = [300, 1_200];

/**
 * One read, asked again when the network cut it: a browser drops every request
 * in flight when the connection changes (another Wi-Fi, a VPN coming up), with
 * the server fine the whole time. Only for reads, which are safe to repeat;
 * not for an answer, an abort, or a device that says it is offline.
 */
async function askAgain(ask: () => Promise<Response>, signal?: AbortSignal): Promise<Response> {
    for (let attempt = 0; ; attempt++) {
        try {
            return await ask();
        } catch (error) {
            const wait = RETRY_WAITS_MS[attempt];
            const offline = typeof navigator !== "undefined" && navigator.onLine === false;
            if (wait === undefined || offline || signal?.aborted || !isNetworkFailure(error)) throw error;
            await new Promise((resolve) => setTimeout(resolve, wait));
            if (signal?.aborted) throw error;
        }
    }
}

export async function readPoll<T>(
    path: string,
    query: Record<string, string>,
    signal?: AbortSignal,
    /** Another way to ask, such as one that answers from the device offline. */
    ask: (url: string, init?: RequestInit) => Promise<Response> = (url, init) => fetch(url, init)
): Promise<T> {
    const search = new URLSearchParams(query).toString();
    const url = search ? `${path}?${search}` : path;
    const response = await askAgain(() => ask(url, { cache: "no-store", signal }), signal);
    if (!response.ok) throw new Error(`${path} answered ${response.status}`);
    const parsed = answerSchema.safeParse(await response.json());
    if (!parsed.success) throw new Error(`${path} answered something unreadable`);
    return fromWire(parsed.data.value) as T;
}

/**
 * A press sent to an `actionRoute`, answered the way the server action it
 * replaces answered. Rejects like `readPoll` does, so `runAction` and every
 * existing `.catch` keep working unchanged.
 */
export async function sendAction<T>(path: string, body: unknown, signal?: AbortSignal, keepalive?: boolean): Promise<T> {
    const response = await fetch(path, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        cache: "no-store",
        // The browser finishes it even when the page is left first (bodies under 64 KiB only).
        keepalive,
        signal
    });
    if (!response.ok) throw new Error(`${path} answered ${response.status}`);
    const parsed = answerSchema.safeParse(await response.json());
    if (!parsed.success) throw new Error(`${path} answered something unreadable`);
    return fromWire(parsed.data.value) as T;
}

/**
 * A signal that aborts when the component unmounts, read at the moment of each
 * ask so a remount (Strict Mode's included) gets a fresh one.
 */
export function useUnmountSignal(): () => AbortSignal | undefined {
    const controller = useRef<AbortController | null>(null);
    useEffect(() => {
        controller.current = new AbortController();
        return () => controller.current?.abort();
    }, []);
    return useCallback(() => controller.current?.signal, []);
}
