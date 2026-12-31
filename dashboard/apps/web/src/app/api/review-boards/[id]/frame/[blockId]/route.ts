/** One animation or clip of a board, as the sandboxed page that plays it. */

import { z } from "zod";
import { NextResponse } from "next/server";
import { walk } from "@/lib/review-boards/document";
import { stageDocument, STAGE_CSP } from "@/lib/review-boards/stage";
import { boardBlocks, requestMayRead } from "@/lib/review-boards/request-reader";

export const dynamic = "force-dynamic";

const params = z.object({ id: z.string().uuid(), blockId: z.string().max(64) });
// i18n-ignore: a status body no screen shows; the frame's host says it itself
const missing = () => NextResponse.json({ error: "Not found" }, { status: 404 });

export async function GET(request: Request, context: { params: Promise<{ id: string; blockId: string }> }) {
    const parsed = params.safeParse(await context.params);
    if (!parsed.success || !(await requestMayRead(request, parsed.data.id))) return missing();
    const blocks = await boardBlocks(parsed.data.id);
    const block = blocks && [...walk(blocks)].find((item) => item.id === parsed.data.blockId);
    if (!block || (block.type !== "animation" && block.type !== "clip")) return missing();
    return new Response(stageDocument(block), {
        headers: {
            "content-type": "text/html; charset=utf-8",
            "content-security-policy": STAGE_CSP,
            "x-content-type-options": "nosniff",
            "referrer-policy": "no-referrer",
            "cache-control": "private, no-cache"
        }
    });
}
