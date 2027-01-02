// What an update carries, asked while Settings is open. A route, not an action: see lib/poll-route.
import { z } from "zod";
import { apiAdmin } from "@/lib/api-session";
import { pollRoute } from "@/lib/poll-route";
import { installedChangelogAction, updateChangelogAction } from "@/app/(app)/admin/updates/actions";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const query = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("available"), offered: z.string().regex(/^[0-9a-f]{7,40}$/) }),
    z.object({ kind: z.literal("installed") })
]);

const read = pollRoute(query, (input): Promise<unknown> =>
    input.kind === "installed" ? installedChangelogAction() : updateChangelogAction(input.offered)
);

// Operator only, said here as every admin route says it; the action checks again.
export async function GET(request: Request): Promise<Response> {
    const refused = await apiAdmin();
    if (refused instanceof Response) return refused;
    return read(request);
}
