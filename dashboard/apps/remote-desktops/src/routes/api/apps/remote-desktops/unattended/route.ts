/**
 * POST /api/apps/remote-desktops/unattended - what a computer running Polaris
 * desktop asks to be approved for unattended access, and then every few seconds
 * for who is waiting. It carries no sign-in: a pairing starts with nothing, and
 * after approval the computer's own token is the whole credential.
 *
 * The custom header cannot be set by another site's page without a preflight
 * nothing here answers.
 */

import { remoteDesktopsT } from "../../../../../lib/i18n";
import { RemoteRefusal } from "../../../../../lib/outcome";
import * as unattended from "../../../../../lib/unattended";
import { agentRequestSchema } from "../../../../../model/unattended";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

function answer(status: number, body: object): Response {
    return Response.json(body, { status, headers: { "cache-control": "no-store" } });
}

export async function POST(request: Request): Promise<Response> {
    // i18n-ignore read by a machine, not shown to a person
    if (request.headers.get("x-polaris-unattended") !== "1") return answer(403, { error: "forbidden" });
    const t = await remoteDesktopsT();
    const parsed = agentRequestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return answer(400, { error: t("errors.checkInput") });
    const body = parsed.data;
    try {
        switch (body.op) {
            case "pair":
                return answer(200, { pairing: await unattended.startPairing(body) });
            case "poll":
                return answer(200, { agent: await unattended.pollDevice(body) });
            case "end":
                await unattended.endFromDevice(body);
                return answer(200, { ended: true });
            case "revoke":
                await unattended.revokeFromDevice(body.token);
                return answer(200, { revoked: true });
        }
    } catch (caught) {
        if (caught instanceof RemoteRefusal)
            return answer(409, { error: caught.sentence ?? t(caught.key) });
        console.error("polaris: an unattended access request failed:", caught);
        return answer(500, { error: t("errors.generic") });
    }
}
