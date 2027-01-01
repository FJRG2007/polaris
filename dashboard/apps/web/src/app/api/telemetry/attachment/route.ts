// Telemetry: one attachment, downloaded. It is a stranger's file, so it is only
// ever saved, never shown as anything a browser would run.
import { z } from "zod";
import { downloadTicketHeaders } from "@/lib/download-ticket";
import { readAttachment } from "@/lib/telemetry/attachments";
import { requireTelemetryReader } from "@/lib/telemetry/reader";
import { requireProject } from "@/lib/telemetry/project-service";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const querySchema = z.object({ projectId: z.string().uuid(), id: z.string().uuid() });

export async function GET(request: Request): Promise<Response> {
    const { actor, lent } = await requireTelemetryReader();
    const query = querySchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!query.success) return new Response(null, { status: 404 });
    const allowed = await requireProject(actor, query.data.projectId, lent).then(
        () => true,
        () => false
    );
    const file = allowed ? await readAttachment(query.data.projectId, query.data.id) : null;
    if (!file) return new Response(null, { status: 404 });
    return new Response(new Uint8Array(file.bytes), {
        headers: {
            "content-type": "application/octet-stream",
            "content-disposition": `attachment; filename*=UTF-8''${encodeURIComponent(file.name)}`,
            "x-content-type-options": "nosniff",
            "cache-control": "private, no-store",
            ...downloadTicketHeaders(request)
        }
    });
}
