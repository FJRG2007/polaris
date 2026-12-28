/**
 * The TV's end of a pad it opened, as `/api/arcade/pad/[id]`: GET the phone's
 * controls, POST a rumble or a WebRTC answer, PUT let its code be typed, DELETE
 * close it. A pad this show did not open is not found, the sender's own others
 * included.
 */

import { z } from "zod";
import { tvPadShow } from "@/lib/tv/show/pad";
import * as pads from "@/lib/arcade/phone-pads";
import { padError, padStream } from "@/lib/arcade/pad-route";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

const bodySchema = z.union([
    pads.rumbleSchema.strict(),
    z.object({ answer: pads.sdpSchema }).strict()
]);

async function ownPad(
    request: Request,
    { params }: Params
): Promise<{ id: string; owner: string } | Response> {
    const held = await tvPadShow(request);
    if (!held) return padError("unauthorized", 401);
    const { id } = await params;
    if (!held.show.pads.includes(id)) return padError("notFound", 404);
    return { id, owner: held.show.userId };
}

export async function GET(request: Request, context: Params): Promise<Response> {
    const pad = await ownPad(request, context);
    if (pad instanceof Response) return pad;
    return padStream<pads.HostEvent>(request, (send, end) =>
        pads.listenAsHost(pad.id, pad.owner, send, end)
    );
}

export async function POST(request: Request, context: Params): Promise<Response> {
    const pad = await ownPad(request, context);
    if (pad instanceof Response) return pad;
    const body = bodySchema.safeParse(await request.json().catch(() => null));
    if (!body.success) return padError("invalidRequest", 400);
    const sent =
        "answer" in body.data
            ? pads.sendAnswer(pad.id, pad.owner, body.data.answer)
            : pads.sendRumble(pad.id, pad.owner, body.data);
    if (!sent) return padError("notFound", 404);
    return new Response(null, { status: 204 });
}

export async function PUT(request: Request, context: Params): Promise<Response> {
    const pad = await ownPad(request, context);
    if (pad instanceof Response) return pad;
    const offered = pads.offerCode(pad.id, pad.owner);
    if (!offered) return padError("notFound", 404);
    return Response.json(offered, { headers: { "cache-control": "no-store" } });
}

export async function DELETE(request: Request, context: Params): Promise<Response> {
    const pad = await ownPad(request, context);
    if (pad instanceof Response) return pad;
    if (!pads.closeOwnedPad(pad.id, pad.owner)) return padError("notFound", 404);
    return new Response(null, { status: 204 });
}
