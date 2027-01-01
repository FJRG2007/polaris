/** GET /api/v1/email/received/{id} - one email that arrived, with its attachments. */

import { isUuid } from "@/lib/uuid";
import { readReceived } from "@/lib/mail-server/app-mail/inbox";
import { answer, emailRoute } from "@/lib/mail-server/app-mail/http";
import { MailAppRefusal, serversOf } from "@/lib/mail-server/app-mail/send";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = emailRoute(false, async ({ caller, params }) => {
    const id = params.id ?? "";
    const message = isUuid(id)
        ? await readReceived({
              id,
              ...(caller.kind === "project"
                  ? { senderId: caller.sender.id }
                  : { serverId: { in: (await serversOf(caller)).map((server) => server.id) } })
          })
        : null;
    if (!message) throw new MailAppRefusal(404, "No email with that id that this key can reach.");
    return answer(message);
});
