/**
 * POST /api/apps/remote-desktops/support - what Polaris desktop asks while
 * somebody is being helped on that computer (docs/remote-support-plan.md,
 * phase 2), with the sign-in of its own window.
 *
 * The desktop app is always the helped end here: it shows a code, types the
 * helper's one, asks who the helper is, and ends the session. Everything runs
 * through the same service as the screens' actions, so the same permissions,
 * limits, switch and audit apply.
 *
 * A request from a web page is refused unless it is this Polaris's own: the
 * custom header cannot be set across origins without a preflight nothing here
 * answers.
 */

import { z } from "zod";
import { host } from "@polaris/app-host";
import * as support from "../../../../../lib/support";
import { own } from "../../../../../lib/own-permission";
import { remoteDesktopsT } from "../../../../../lib/i18n";
import { RemoteRefusal } from "../../../../../lib/outcome";
import { redeemSupportCodeSchema, supportSessionIdSchema } from "../../../../../model/support";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const bodySchema = z.discriminatedUnion("op", [
    z.object({ op: z.literal("code") }).strict(),
    redeemSupportCodeSchema.extend({ op: z.literal("redeem") }).strict(),
    supportSessionIdSchema.extend({ op: z.literal("helper") }).strict(),
    supportSessionIdSchema.extend({ op: z.literal("end") }).strict()
]);

function answer(status: number, body: object): Response {
    return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

function foreignPage(request: Request): boolean {
    // "1" is a build from before the handshake was bound to the instance; it is told to update.
    const version = request.headers.get("x-polaris-support");
    if (version !== "1" && version !== "2") return true;
    const site = request.headers.get("sec-fetch-site");
    return site !== null && site !== "same-origin" && site !== "none";
}

export async function POST(request: Request): Promise<Response> {
    // i18n-ignore read by a machine, not shown to a person
    if (foreignPage(request)) return answer(403, { error: "forbidden" });
    const user = await host.apiSession.apiUser();
    if (user instanceof Response) return user;
    const t = await remoteDesktopsT();
    if (!(await host.session.sessionCan(user, own("remote-desktops.use"))))
        return answer(403, { error: t("support.errors.notAllowed") });
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return answer(400, { error: t("errors.checkInput") });
    const body = parsed.data;
    // An older app binds its own address, which a helper's screen no longer does.
    if (
        request.headers.get("x-polaris-support") === "1" &&
        (body.op === "code" || body.op === "redeem")
    )
        return answer(409, { error: t("support.errors.updateDesktop") });
    try {
        switch (body.op) {
            case "code":
                return answer(200, {
                    code: await support.createSupportCode(user, { role: "host", mode: "view" })
                });
            case "redeem": {
                const session = await support.redeemSupportCode(user, {
                    rendezvous: body.rendezvous,
                    as: "host"
                });
                return answer(200, { session });
            }
            case "helper":
                return answer(200, { helper: await support.supportHelper(user, body.id) });
            case "end":
                await support.endSupportSession(user, body.id);
                return answer(200, { ended: true });
        }
    } catch (caught) {
        if (caught instanceof RemoteRefusal)
            return answer(409, { error: caught.sentence ?? t(caught.key) });
        console.error("polaris: a remote support request failed:", caught);
        return answer(500, { error: t("errors.generic") });
    }
}
