// a page of every request the edge answered. A route, not an action: see lib/poll-route.
import { z } from "zod";
import { pollRoute } from "@/lib/poll-route";
import { getEdgeRequestsAction } from "@/app/(app)/firewall/request-actions";
import { REQUEST_METHODS, REQUEST_OUTCOMES } from "@/lib/firewall/request-log";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(
    z.object({
        hours: z.coerce.number(),
        text: z.string().max(200).default(""),
        method: z.enum(REQUEST_METHODS).default("all"),
        outcome: z.enum(REQUEST_OUTCOMES).default("all"),
        cursor: z.string().max(80).nullable().default(null)
    }),
    (query) => getEdgeRequestsAction(query)
);
