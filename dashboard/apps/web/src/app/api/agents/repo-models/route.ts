// every model source a repository can be given, and which ones a run can use. A route, not an action: see lib/poll-route.
import { z } from "zod";
import { pollRoute } from "@/lib/poll-route";
import { repoModelChoicesAction } from "@/app/(app)/automations/code-review/actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(z.object({}), () => repoModelChoicesAction());
