/**
 * GET /api/v1/sessions/{id}/ports - the web servers listening on a session's
 * machine: `open` ones a preview reaches, `inside` ones listen on the machine's
 * loopback only.
 */

import { answer } from "@/lib/agents/session-api-http";
import { sessionPreviewPorts } from "@/lib/agents/session-preview";
import { SessionMachineError } from "@/lib/agents/session-machine";
import { sessionMachineRoute } from "@/lib/agents/session-machine-http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = sessionMachineRoute(async (_context, session) => {
    const ports = await sessionPreviewPorts(session.id);
    if (ports.kind !== "ports") throw new SessionMachineError("unavailable");
    return answer({ open: ports.open, inside: ports.inside });
});
