/** What one seat may see of its match, again on every change. */

import * as http from "../../../../../../lib/party/http";
import { codeSchema } from "../../../../../../lib/party/schema";
import { watchMatch } from "../../../../../../lib/party/match-store";
import { PING_MS } from "../../../../../../lib/party/presence";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** Asks the screen to answer, and keeps a proxy from dropping a quiet stream. A
 *  named event, which a screen that does not know it ignores. */
const PING = "event: ping\ndata: 1\n\n";

export async function GET(
    request: Request,
    { params }: { params: Promise<{ code: string }> }
): Promise<Response> {
    const code = codeSchema.safeParse((await params).code);
    const token = http.tokenSchema.safeParse(new URL(request.url).searchParams.get("token"));
    if (!code.success || !token.success) return http.refuse("invalid");
    const encoder = new TextEncoder();
    let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
    let heartbeat: ReturnType<typeof setInterval> | null = null;
    let unwatch: (() => void) | null = null;
    let closed = false;
    // What the match says before the stream has started
    const waiting: string[] = [": open\n\n"];
    const write = (text: string) => {
        if (closed) return;
        if (!controller) return void waiting.push(text);
        try {
            controller.enqueue(encoder.encode(text));
        } catch {
            end();
        }
    };
    function end() {
        if (closed) return;
        closed = true;
        if (heartbeat) clearInterval(heartbeat);
        unwatch?.();
        try {
            controller?.close();
        } catch {
            // Already closed by the client
        }
    }
    unwatch = watchMatch(
        code.data,
        token.data,
        (event) => write(`data: ${JSON.stringify(event)}\n\n`),
        end
    );
    // EventSource gives up on it, and the screen then asks whether the seat is gone
    if (!unwatch) return http.refuse("missing");
    const stream = new ReadableStream<Uint8Array>({
        start(opened) {
            controller = opened;
            for (const text of waiting.splice(0)) write(text);
            write(PING);
            heartbeat = setInterval(() => write(PING), PING_MS);
        },
        cancel: end
    });
    request.signal.addEventListener("abort", end);
    return new Response(stream, {
        headers: {
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache, no-transform",
            Connection: "keep-alive",
            "X-Accel-Buffering": "no"
        }
    });
}
