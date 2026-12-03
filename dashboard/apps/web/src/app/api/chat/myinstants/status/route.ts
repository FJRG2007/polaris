// Whether the add-sound dialog offers the MyInstants tab: this server reaches the internet.
import { z } from "zod";
import { pollRoute } from "@/lib/poll-route";
import { myInstantsStatusAction } from "@/app/(app)/chat/myinstants-actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(z.object({}), () => myInstantsStatusAction());
