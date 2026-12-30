/**
 * A board's image: a file a session delivered, shown to whoever reads the board
 * provided the board's owner can read that session.
 */

import { z } from "zod";
import { NextResponse } from "next/server";
import { getSession } from "@/lib/agents/session-service";
import { artifactDetail } from "@/lib/agents/session-artifacts";
import { serveArtifact } from "@/lib/agents/artifacts/serve-artifact";
import { walk } from "@/lib/review-boards/document";
import { boardBlocks, requestMayRead } from "@/lib/review-boards/request-reader";
import { boardOwner } from "@/lib/review-boards/store";

export const dynamic = "force-dynamic";

const params = z.object({ id: z.string().uuid(), blockId: z.string().max(64) });
// i18n-ignore: a status body no screen shows
const missing = () => NextResponse.json({ error: "Not found" }, { status: 404 });

export async function GET(request: Request, context: { params: Promise<{ id: string; blockId: string }> }) {
    const parsed = params.safeParse(await context.params);
    if (!parsed.success || !(await requestMayRead(request, parsed.data.id))) return missing();
    const blocks = await boardBlocks(parsed.data.id);
    const block = blocks && [...walk(blocks)].find((item) => item.id === parsed.data.blockId);
    if (block?.type !== "image") return missing();
    const [owner, detail] = await Promise.all([boardOwner(parsed.data.id), artifactDetail(block.assetId)]);
    if (!owner || !detail || !(await getSession(detail.sessionId, owner))) return missing();
    // Without the link's token: the artifact reader takes only its own query.
    return serveArtifact(new Request(new URL(new URL(request.url).pathname, request.url), { headers: request.headers }), block.assetId);
}
