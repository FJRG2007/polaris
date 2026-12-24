/**
 * Control of a screen shared in a chat call, as Chat asks for it: the same
 * remote support sessions, codes, permissions, limits, switch and audit as the
 * Remote desktops app (`lib/support.ts`), reached from a call instead of a
 * code read out loud.
 *
 * - GET: whether this person may be offered control here - support switched
 *   on, `remote-desktops.use` to let somebody control their computer,
 *   `remote-desktops.help` to control somebody else's.
 * - POST `{ op: "grant" }`: the sharer allowed control; a session for them to
 *   host, audited with origin `call`. Its rendezvous goes to the person who
 *   asked, end to end encrypted in the call, with the secret digits only the
 *   two browsers ever hold.
 * - POST `{ op: "redeem", rendezvous }`: the person who asked takes the other end.
 * - POST `{ op: "end", id }`: either end stops.
 *
 * Every refusal is a sentence from the app's own messages.
 */

import { z } from "zod";
import { host } from "@polaris/app-host";
import * as support from "../../../../../lib/support";
import { own } from "../../../../../lib/own-permission";
import { remoteDesktopsT } from "../../../../../lib/i18n";
import { RemoteRefusal } from "../../../../../lib/outcome";
import { supportRendezvousSchema } from "@polaris/core/support-protocol";

const requestSchema = z.discriminatedUnion("op", [
    z.object({ op: z.literal("grant") }).strict(),
    z.object({ op: z.literal("redeem"), rendezvous: supportRendezvousSchema }).strict(),
    z.object({ op: z.literal("end"), id: z.string().uuid() }).strict()
]);

const BODY_MAX = 4 * 1024;

type Caller = Exclude<Awaited<ReturnType<typeof host.apiSession.apiUser>>, Response>;

async function refusal(caught: unknown): Promise<Response> {
    const t = await remoteDesktopsT();
    if (caught instanceof RemoteRefusal)
        return Response.json(
            { ok: false, error: caught.sentence ?? t(caught.key) },
            { status: 200 }
        );
    console.error("polaris: call control failed:", caught);
    return Response.json({ ok: false, error: t("errors.generic") }, { status: 200 });
}

async function may(
    user: Caller,
    permission: "remote-desktops.use" | "remote-desktops.help"
): Promise<boolean> {
    return host.session.sessionCan(user, own(permission)).catch(() => false);
}

export async function GET(): Promise<Response> {
    const user = await host.apiSession.apiUser();
    if (user instanceof Response) return user;
    const [enabled, use, help] = await Promise.all([
        support.supportEnabled(),
        may(user, "remote-desktops.use"),
        may(user, "remote-desktops.help")
    ]);
    const asSelf = !(user as { viewingAs?: unknown }).viewingAs;
    return Response.json(
        { enabled, host: enabled && asSelf && use, help: enabled && asSelf && use && help },
        { headers: { "cache-control": "no-store" } }
    );
}

export async function POST(request: Request): Promise<Response> {
    const user = await host.apiSession.apiUser();
    if (user instanceof Response) return user;
    if (!(await may(user, "remote-desktops.use")))
        return refusal(new RemoteRefusal("support.errors.notUser"));
    if (Number(request.headers.get("content-length") ?? 0) > BODY_MAX)
        return refusal(new RemoteRefusal("errors.checkInput"));
    const parsed = requestSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return refusal(new RemoteRefusal("errors.checkInput"));
    try {
        const input = parsed.data;
        if (input.op === "grant") {
            const code = await support.createSupportCode(user, {
                role: "host",
                mode: "control",
                origin: "call"
            });
            return Response.json({ ok: true, code });
        }
        if (input.op === "redeem") {
            const session = await support.redeemSupportCode(user, { rendezvous: input.rendezvous });
            return Response.json({ ok: true, session });
        }
        await support.endSupportSession(user, input.id);
        return Response.json({ ok: true });
    } catch (caught) {
        return refusal(caught);
    }
}
