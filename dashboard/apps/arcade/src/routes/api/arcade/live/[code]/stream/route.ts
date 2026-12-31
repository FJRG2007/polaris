/** A seat's frames as they happen, as server-sent events. */

import * as http from "../../../../../../lib/party/http";
import { watchRoom } from "../../../../../../lib/live/rooms";
import { roomCodeSchema } from "../../../../../../lib/live/schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
/** Frames a connection may be behind before it is skipped until it catches up. */
const MAX_BEHIND = 10;

export async function GET(
    request: Request,
    { params }: { params: Promise<{ code: string }> }
): Promise<Response> {
    const code = roomCodeSchema.safeParse((await params).code);
    const token = http.tokenSchema.safeParse(new URL(request.url).searchParams.get("token"));
    if (!code.success || !token.success) return http.refuse("invalid");
    const encoder = new TextEncoder();
    let unwatch: (() => void) | null = null;
    let closed = false;
    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const end = () => {
        if (closed) return;
        closed = true;
        unwatch?.();
        try {
            controller.close();
        } catch {
            // Already closed by the client
        }
    };
    const stream = new ReadableStream<Uint8Array>({
        start(opened) {
            controller = opened;
        },
        cancel: end
    });
    const write = (text: string) => {
        if (closed) return;
        try {
            controller.enqueue(encoder.encode(text));
        } catch {
            end();
        }
    };
    write(": open\n\n");
    unwatch = watchRoom(code.data, {
        token: token.data,
        ready: () => (controller.desiredSize ?? 0) > -MAX_BEHIND,
        send: (frame) => write(`data: ${JSON.stringify(frame)}\n\n`),
        end: () => {
            // Told apart from a dropped connection, so the screen does not retry
            write('data: {"closed":true}\n\n');
            end();
        }
    });
    if (!unwatch) return http.refuse("missing");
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
