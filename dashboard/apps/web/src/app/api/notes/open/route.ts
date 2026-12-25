// One note, opened from the notes screen without fetching the whole page again
// (every shelf, every note). A route, not an action: see lib/poll-route.
import { z } from "zod";
import { pollRoute } from "@/lib/poll-route";
import { requirePermission } from "@/lib/session";
import { openable } from "@/lib/notes/open-note";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(z.object({ id: z.string().uuid() }), async ({ id }) => {
    const user = await requirePermission("notes.use");
    return openable({ id: user.id, isAdmin: user.isAdmin }, id);
});
