/**
 * The game's end of a pad: GET is the stream of the phone's controls (and
 * whether a phone holds it), POST a rumble for the phone (or the answer to its
 * WebRTC offer), PUT lets its code be typed (the game is showing it), DELETE closes it.
 * Closing the stream closes the pad too.
 */

import { z } from "zod";
import * as pads from "@/lib/arcade/phone-pads";
import { padError, padReader, padStream } from "@/lib/arcade/pad-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

const bodySchema = z.union([
    pads.rumbleSchema.strict(),
    z.object({ answer: pads.sdpSchema }).strict()
]);

export async function GET(request: Request, { params }: Params): Promise<Response> {
    const user = await padReader();
    if (user instanceof Response) return user;
    const { id } = await params;
    return padStream<pads.HostEvent>(request, (send, end) =>
        pads.listenAsHost(id, user.id, send, end)
    );
}

export async function POST(request: Request, { params }: Params): Promise<Response> {
    const user = await padReader();
    if (user instanceof Response) return user;
    const { id } = await params;
    const body = bodySchema.safeParse(await request.json().catch(() => null));
    if (!body.success) return padError("invalidRequest", 400);
    const sent =
        "answer" in body.data
            ? pads.sendAnswer(id, user.id, body.data.answer)
            : pads.sendRumble(id, user.id, body.data);
    if (!sent) return padError("notFound", 404);
    return new Response(null, { status: 204 });
}

export async function PUT(_request: Request, { params }: Params): Promise<Response> {
    const user = await padReader();
    if (user instanceof Response) return user;
    const { id } = await params;
    const pad = pads.offerCode(id, user.id);
    if (!pad) return padError("notFound", 404);
    return Response.json(pad, { headers: { "Cache-Control": "no-store" } });
}

export async function DELETE(_request: Request, { params }: Params): Promise<Response> {
    const user = await padReader();
    if (user instanceof Response) return user;
    const { id } = await params;
    if (!pads.closeOwnedPad(id, user.id)) return padError("notFound", 404);
    return new Response(null, { status: 204 });
}
