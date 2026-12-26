/**
 * POST /api/apps/remote-desktops/support/guest - remote support for somebody
 * with no account: what an invite link's page reads, and what Polaris desktop
 * asks when nobody is signed in there. No session cookie is read or needed.
 *
 * A guest can only take the helped end of a code a helper showed, and afterwards
 * holds a key for that one session (lib/support.ts). The code's secret digits
 * never reach this server. Requests from other web pages are refused: the custom
 * header cannot be set across origins without a preflight nothing answers.
 */

import { z } from "zod";
import { host } from "@polaris/app-host";
import * as support from "../../../../../../lib/support";
import { remoteDesktopsT } from "../../../../../../lib/i18n";
import { RemoteRefusal } from "../../../../../../lib/outcome";
import {
    redeemSupportCodeAsGuestSchema,
    supportGuestKeySchema,
    supportInviteSchema,
    supportSessionIdSchema
} from "../../../../../../model/support";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const BODY_MAX = 1024;

const session = supportSessionIdSchema.extend({ key: supportGuestKeySchema });

const bodySchema = z.discriminatedUnion("op", [
    z.object({ op: z.literal("invite"), invite: supportInviteSchema }).strict(),
    redeemSupportCodeAsGuestSchema.extend({ op: z.literal("redeem") }).strict(),
    session.extend({ op: z.literal("helper") }).strict(),
    session.extend({ op: z.literal("end") }).strict()
]);

function answer(status: number, body: object): Response {
    return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

export async function POST(request: Request): Promise<Response> {
    const site = request.headers.get("sec-fetch-site");
    if (
        request.headers.get("x-polaris-support") !== "2" ||
        (site !== null && site !== "same-origin" && site !== "none")
    )
        // i18n-ignore read by a machine, not shown to a person
        return answer(403, { error: "forbidden" });
    const t = await remoteDesktopsT();
    let json: unknown = null;
    try {
        const raw = await host.requestBody.readCappedBody(request, BODY_MAX);
        if (raw) json = JSON.parse(new TextDecoder().decode(raw));
    } catch {
        json = null;
    }
    const parsed = bodySchema.safeParse(json);
    if (!parsed.success) return answer(400, { error: t("errors.checkInput") });
    const body = parsed.data;
    try {
        switch (body.op) {
            case "invite":
                return answer(200, { invite: await support.supportInvite(body.invite) });
            case "redeem":
                return answer(200, {
                    session: await support.redeemSupportCodeAsGuest(body.rendezvous, body.invite)
                });
            case "helper":
                return answer(200, {
                    helper: await support.guestSupportHelper(body.id, body.key)
                });
            case "end":
                await support.endGuestSupportSession(body.id, body.key);
                return answer(200, { ended: true });
        }
    } catch (caught) {
        if (caught instanceof RemoteRefusal)
            return answer(409, { error: caught.sentence ?? t(caught.key) });
        console.error("polaris: a guest support request failed:", caught);
        return answer(500, { error: t("errors.generic") });
    }
}
