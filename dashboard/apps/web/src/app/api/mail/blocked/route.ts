/**
 * A mailbox's blocked senders as a CSV file: `value,name,action` per row, the
 * same columns the Blocked screen imports, so a list exported from one mailbox
 * can be read into another.
 *
 * Streamed a page at a time rather than built in memory: a block list can run
 * to a million rows. Authorized before the stream starts, so a refusal is a
 * status rather than a file holding an error message.
 */

import { isUuid } from "@/lib/uuid";
import { csvCell } from "@/lib/access/grant-use-csv";
import { apiPermission } from "@/lib/api-session";
import { allBlockedSenders } from "@/lib/mailbox/blocking";
import { downloadTicketHeaders } from "@/lib/download-ticket";
import { ownedAccount, MailAccessError } from "@/lib/mailbox/access";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const csvLine = (cells: readonly string[]) => `${cells.map(csvCell).join(",")}\n`;

export async function GET(request: Request): Promise<Response> {
    const user = await apiPermission("mail.use");
    if (user instanceof Response) return user;
    const accountId = new URL(request.url).searchParams.get("accountId") ?? "";
    if (!isUuid(accountId)) return new Response("Nothing was asked for", { status: 400 });
    try {
        await ownedAccount(user.id, accountId);
    } catch (caught) {
        if (caught instanceof MailAccessError) return new Response("Not found", { status: 404 });
        throw caught;
    }

    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
        async start(controller) {
            try {
                controller.enqueue(encoder.encode(csvLine(["value", "name", "action"])));
                for await (const one of allBlockedSenders(user.id, accountId))
                    controller.enqueue(encoder.encode(csvLine([one.value, one.name, one.as])));
                controller.close();
            } catch (caught) {
                console.error("polaris: a blocked senders export stopped:", caught);
                controller.error(caught);
            }
        }
    });
    return new Response(stream, {
        headers: {
            "content-type": "text/csv; charset=utf-8",
            ...downloadTicketHeaders(request),
            "content-disposition": 'attachment; filename="blocked-senders.csv"',
            "x-content-type-options": "nosniff",
            "cache-control": "private, no-store"
        }
    });
}
