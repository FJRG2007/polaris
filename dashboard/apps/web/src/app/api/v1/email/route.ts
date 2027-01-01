/**
 * POST /api/v1/email - send an email through a mail server Polaris runs. The same
 * `Idempotency-Key` twice is one email.
 */

import { sendFromApp, MailAppRefusal } from "@/lib/mail-server/app-mail/send";
import { MAX_REQUEST, sendEmailSchema } from "@/lib/mail-server/app-mail/compose";
import { answer, emailRoute, jsonBody } from "@/lib/mail-server/app-mail/http";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = emailRoute(true, async ({ caller, request }) => {
    const key = request.headers.get("idempotency-key")?.trim() || null;
    if (key && key.length > 256) throw new MailAppRefusal(400, "Idempotency-Key: at most 256 characters.");
    const mail = sendEmailSchema.parse(await jsonBody(request, MAX_REQUEST));
    return answer(await sendFromApp(caller, mail, key), 202);
});
