// Whether a service or database keeps going down, and why. A route, not an action: it is
// re-read while the panel is open (see lib/poll-route).
import { z } from "zod";
import { pollRoute } from "@/lib/poll-route";
import { crashAction } from "@/app/(app)/apps/deploy/glance-actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(
    z.object({
        kind: z.enum(["application", "database"]),
        id: z.string().trim().min(1).max(100)
    }),
    ({ kind, id }) => crashAction(kind, id)
);
