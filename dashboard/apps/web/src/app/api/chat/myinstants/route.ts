// The soundboard's MyInstants search. A route, not an action: a debounced
// search box would otherwise queue behind every other action the page sends.
import { z } from "zod";
import { pollRoute } from "@/lib/poll-route";
import { searchMyInstantsAction } from "@/app/(app)/chat/myinstants-actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = pollRoute(z.record(z.string(), z.string().max(2048)), (input) =>
    searchMyInstantsAction(input)
);
