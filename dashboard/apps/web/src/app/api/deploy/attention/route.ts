// What needs a look across the open shelf, asked again while Deploy is open. A route, not an action: see lib/poll-route.
import { z } from "zod";
import { pollRoute } from "@/lib/poll-route";
import { attentionOverviewAction } from "@/app/(app)/apps/deploy/glance-actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(z.object({}), () => attentionOverviewAction());
