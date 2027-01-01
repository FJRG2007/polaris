/** GET /api/v1/email/{id} - what became of an email this caller sent. */

import { z } from "zod";
import { readMessage } from "@/lib/mail-server/app-mail/records";
import { answer, emailRoute } from "@/lib/mail-server/app-mail/http";
import { MailAppRefusal, serversOf } from "@/lib/mail-server/app-mail/send";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const GET = emailRoute(false, async ({ caller, params }) => {
    const id = z.string().uuid().safeParse(params.id);
    const message = id.success
        ? await readMessage({
              id: id.data,
              ...(caller.kind === "project"
                  ? { senderId: caller.sender.id }
                  : { serverId: { in: (await serversOf(caller)).map((server) => server.id) } })
          })
        : null;
    if (!message) throw new MailAppRefusal(404, "No email with that id that this key can reach.");
    return answer(message);
});
