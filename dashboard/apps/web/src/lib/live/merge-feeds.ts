/**
 * Several server-sent event responses written as one, each frame named after the
 * feed it came from - see `feeds.ts`.
 */

import { feedEvent, REFUSED_EVENT } from "./feeds";

/**
 * One frame of feed `index`, as the merged stream writes it. A comment (the
 * heartbeat) passes as it is; a frame with data is given the feed's name.
 */
function named(frame: string, index: number): string {
    return /^data:/m.test(frame) ? `event: ${feedEvent(index)}\n${frame}\n\n` : `${frame}\n\n`;
}

/**
 * Merge the feeds' responses, in the order they were asked for. A feed that was
 * not opened (null) is named once and left out. Any feed ending ends the whole
 * stream, so the browser connects again and every feed is whole.
 */
export function mergeFeeds(bodies: ReadonlyArray<ReadableStream<Uint8Array> | null>): ReadableStream<Uint8Array> {
    const encoder = new TextEncoder();
    const readers = bodies.map((body) => body?.getReader() ?? null);
    let closed = false;

    function release(): void {
        closed = true;
        for (const reader of readers) void reader?.cancel().catch(() => undefined);
    }

    return new ReadableStream<Uint8Array>({
        start(controller) {
            function finish(): void {
                if (closed) return;
                release();
                try {
                    controller.close();
                } catch {
                    // Already closed by the request being aborted.
                }
            }

            async function pump(reader: ReadableStreamDefaultReader<Uint8Array>, index: number): Promise<void> {
                const decoder = new TextDecoder();
                let held = "";
                for (;;) {
                    const { done, value } = await reader.read();
                    if (done || closed) return;
                    held += decoder.decode(value, { stream: true });
                    const frames = held.split("\n\n");
                    held = frames.pop() ?? "";
                    for (const frame of frames) controller.enqueue(encoder.encode(named(frame, index)));
                }
            }

            controller.enqueue(encoder.encode(":ok\n\n"));
            readers.forEach((reader, index) => {
                if (!reader) {
                    controller.enqueue(encoder.encode(`event: ${REFUSED_EVENT}\ndata: ${index}\n\n`));
                    return;
                }
                void pump(reader, index).then(finish, finish);
            });
        },
        cancel: release
    });
}
