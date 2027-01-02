/**
 * How a message leaves the browser: it goes on being sent when the tab closes
 * right after Send, so it is answered with nobody there.
 *
 * A browser allows such requests 64 KiB at once between all of them, each for as
 * long as its answer lasts, and refuses what goes over. A chat is sent with what
 * was said before, so a long one does not fit: its words go back to its box if
 * the page leaves before Polaris has answered anything.
 */

import { keepDraftOf } from "@/components/polar/use-kept-draft";

/** Under the browser's 64 KiB, which other requests of the page share. */
const KEPT_BYTES = 56_000;
/** After this a request whose end was not seen no longer counts. */
const LONGEST_MS = 10 * 60_000;

let going = 0;
/** What was sent the ordinary way and nothing has come back for yet. */
const unheard = new Set<string>();

function countUntilDone(size: number): () => void {
    going += size;
    let counted = true;
    const done = (): void => {
        if (!counted) return;
        counted = false;
        clearTimeout(clock);
        going -= size;
    };
    const clock = setTimeout(done, LONGEST_MS);
    return done;
}

/** The chat and the newest words of a request to answer one. */
function lastWords(body: string): { threadId: string; words: string } | null {
    try {
        const sent = JSON.parse(body) as {
            threadId?: unknown;
            messages?: { role?: string; parts?: { type?: string; text?: string }[] }[];
        };
        const last = sent.messages?.at(-1);
        if (typeof sent.threadId !== "string" || last?.role !== "user") return null;
        const words = (last.parts ?? [])
            .filter((part) => part.type === "text")
            .map((part) => part.text ?? "")
            .join("\n");
        return words ? { threadId: sent.threadId, words } : null;
    } catch {
        return null;
    }
}

function giveBack(): void {
    for (const body of unheard) {
        const last = lastWords(body);
        if (last) keepDraftOf(last.threadId, last.words);
    }
}

/** `response`, telling when its last byte has been read or given up on. */
function endingWith(response: Response, done: () => void): Response {
    if (!response.body) {
        done();
        return response;
    }
    const reader = response.body.getReader();
    const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
            try {
                const { done: over, value } = await reader.read();
                if (!over) return controller.enqueue(value);
                controller.close();
            } catch (error) {
                controller.error(error);
            }
            done();
        },
        cancel(reason) {
            done();
            return reader.cancel(reason);
        }
    });
    const { status, statusText, headers } = response;
    return new Response(body, { status, statusText, headers });
}

export const sendFetch: typeof fetch = async (input, init) => {
    const { body } = init ?? {};
    if (typeof body !== "string") return fetch(input, init);
    const size = new Blob([body]).size;
    // Safari has not been tried reading an answer as it comes this way.
    if (going + size <= KEPT_BYTES && !navigator.vendor.startsWith("Apple")) {
        const done = countUntilDone(size);
        try {
            return endingWith(await fetch(input, { ...init, keepalive: true }), done);
        } catch (error) {
            done();
            throw error;
        }
    }
    if (unheard.size === 0) window.addEventListener("pagehide", giveBack);
    unheard.add(body);
    try {
        return await fetch(input, init);
    } finally {
        unheard.delete(body);
        if (unheard.size === 0) window.removeEventListener("pagehide", giveBack);
    }
};
