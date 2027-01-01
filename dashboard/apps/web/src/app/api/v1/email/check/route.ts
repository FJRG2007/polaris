/** POST /api/v1/email/check - whether mail to an address could arrive. */

import { checkAddress, checkEmailSchema } from "@/lib/mail-server/app-mail/check";
import { answer, emailRoute, jsonBody } from "@/lib/mail-server/app-mail/http";
import { suppressedAmong } from "@/lib/mail-server/app-mail/records";
import { serversOf } from "@/lib/mail-server/app-mail/send";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const POST = emailRoute(false, async ({ caller, request }) => {
    const { email } = checkEmailSchema.parse(await jsonBody(request, 16 * 1024));
    const checked = await checkAddress(email, async (address) => {
        const servers = caller.kind === "project" ? [caller.server] : await serversOf(caller);
        const found = await Promise.all(servers.map((server) => suppressedAmong(server.id, [address])));
        return found.some((one) => one.has(address));
    });
    return answer(checked);
});
