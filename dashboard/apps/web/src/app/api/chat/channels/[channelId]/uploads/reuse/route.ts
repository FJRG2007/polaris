/**
 * "Do you already have this file?" - asked by the composer before it uploads one.
 *
 * The browser hashes the file it is about to send and asks here with the hash. If
 * the sender already sent those exact bytes, the answer is a staged upload that
 * points at the file already stored, and nothing is uploaded; otherwise the
 * composer sends the bytes as it always did. Every gate of the upload route is
 * applied first, and only the sender's own files are ever offered (see
 * `reuseUpload`), so this answers nothing the sender could not already read.
 */

import { z } from "zod";
import { apiPermission } from "@/lib/api-session";
import { refused, uploadGate } from "@/lib/chat/upload-gate";
import { reuseUpload, SHA256_HEX } from "@/lib/chat/uploads";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const Ask = z.object({
    sha256: z.string().trim().toLowerCase().regex(SHA256_HEX),
    name: z.string().trim().min(1).max(200),
    type: z.string().trim().max(200).default(""),
    spoiler: z.boolean().default(false)
});

export async function POST(
    request: Request,
    { params }: { params: Promise<{ channelId: string }> }
): Promise<Response> {
    const user = await apiPermission("chat.use");
    if (user instanceof Response) return user;
    const { channelId } = await params;

    const gate = await uploadGate(user.id, channelId);
    if (refused(gate)) return Response.json({ error: gate.error }, { status: gate.status });

    const ask = Ask.safeParse(await request.json().catch(() => null));
    if (!ask.success) return Response.json({ found: false });

    const staged = await reuseUpload({
        userId: user.id,
        channelId,
        sha256: ask.data.sha256,
        name: ask.data.name,
        contentType: ask.data.type,
        spoiler: ask.data.spoiler,
        biggest: gate.maxAttachmentMib * 1024 * 1024
    }).catch((caught: unknown) => {
        // Never a reason to refuse the send: the composer uploads the bytes.
        console.error(caught);
        return null;
    });
    return Response.json(staged ? { found: true, ...staged } : { found: false });
}
