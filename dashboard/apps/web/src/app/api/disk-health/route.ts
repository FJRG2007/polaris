// the disks that are failing, asked again on a timer. A route, not an action: see lib/poll-route.
import { z } from "zod";
import { pollRoute } from "@/lib/poll-route";
import { diskHealthAction } from "@/app/(app)/disk-alert-actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(z.object({}), () => diskHealthAction(), { signedIn: false });
