/** GET /api/v1/email/received - the emails that arrived for this caller, oldest first. */

import { prisma } from "@polaris/db";
import { serversOf } from "@/lib/mail-server/app-mail/send";
import { receivedView } from "@/lib/mail-server/app-mail/received-view";
import { answer, emailRoute } from "@/lib/mail-server/app-mail/http";
import { receivedQuery } from "@/lib/mail-server/app-mail/received-schema";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = emailRoute(false, async ({ caller, request }) => {
    const { after, limit } = receivedQuery.parse(Object.fromEntries(new URL(request.url).searchParams));
    const rows = await prisma.mailAppReceived.findMany({
        where: {
            ...(caller.kind === "project"
                ? { senderId: caller.sender.id }
                : { serverId: { in: (await serversOf(caller)).map((server) => server.id) } }),
            ...(after ? { id: { gt: after } } : {})
        },
        orderBy: { id: "asc" },
        take: limit + 1
    });
    const emails = rows.slice(0, limit).map(receivedView);
    return answer({ emails, next: rows.length > limit ? (emails.at(-1)?.id ?? null) : null });
});
