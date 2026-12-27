/**
 * Point a camera somewhere else, and stop it again.
 *
 *   POST { action: "move", pan, tilt, zoom, held, client, seq }  ->  204 | { error }
 *   POST { action: "stop", client, seq }                         ->  204 | { error }
 *
 * A route rather than a server action: actions run one after another in the
 * browser, so a stop would wait for the move in front of it to be answered.
 * `client` and `seq` let a move that arrives after its own stop be dropped.
 *
 * `home.control`: moving a camera is an everyday thing for whoever is watching.
 * The press is audited; the repeats of a held one are not.
 */

import { mayAt } from "../../../../../../lib/limit";
import { z } from "zod";
import { host } from "@polaris/app-host";
import * as ptz from "../../../../../../lib/ptz";
import { placesT } from "../../../../../../lib/i18n";
import { isStill } from "../../../../../../lib/ptz-vector";
import { HomeError } from "../../../../../../lib/home-error";
import { requireHomeInstall } from "../../../../../../lib/access";
import { placesRefusalText } from "../../../../../../lib/refusal-text";

const { apiUser } = host.apiSession;
const { sessionCan } = host.session;
const { recordAudit } = host.auditService;

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const axis = z.union([z.literal(-1), z.literal(0), z.literal(1)]);
const order = { client: z.string().uuid(), seq: z.number().int().positive() };
const bodySchema = z.discriminatedUnion("action", [
    z.object({
        action: z.literal("move"),
        pan: axis,
        tilt: axis,
        zoom: axis,
        held: z.boolean(),
        ...order
    }),
    z.object({ action: z.literal("stop"), ...order })
]);

/** Per minute, per person and camera: presses, and the repeats of held ones. */
const LIMITS = { press: 120, held: 600 } as const;

export async function POST(
    request: Request,
    context: { params: Promise<{ id: string }> }
): Promise<Response> {
    const user = await apiUser();
    if (user instanceof Response) return user;
    if (!(await sessionCan(user, "home.control")))
        return new Response("Forbidden", { status: 403 });
    // A JSON content type cannot be sent from another site without a preflight.
    if (!request.headers.get("content-type")?.startsWith("application/json"))
        return new Response("Bad request", { status: 415 });

    const t = await placesT();
    const camera = z.string().uuid().safeParse((await context.params).id);
    const body = bodySchema.safeParse(await request.json().catch(() => null));
    if (!camera.success || !body.success || (body.data.action === "move" && isStill(body.data)))
        return Response.json({ error: t("actions.someWrong") }, { status: 400 });
    if (!(await mayAt(user.id, "control", { camera: camera.data })))
        return new Response("Forbidden", { status: 403 });
    const command = body.data;
    const from = { client: `${user.id}:${command.client}`, seq: command.seq };

    try {
        const install = await requireHomeInstall();
        if (command.action === "stop") {
            await ptz.stop(install.id, camera.data, from);
            return new Response(null, { status: 204 });
        }
        const { pan, tilt, zoom, held } = command;
        const kind = held ? "held" : "press";
        const limited = await host.rateLimitService.rateLimit(
            `places-camera-ptz-${kind}:${user.id}:${camera.data}`,
            LIMITS[kind],
            60_000
        );
        if (!limited.ok)
            return Response.json({ error: t("refusals.linkTooMany") }, { status: 429 });
        await ptz.move(install.id, camera.data, { pan, tilt, zoom }, { ...from, held });
        if (!held)
            await recordAudit({
                actorId: user.id,
                action: "places.camera.move",
                targetType: "camera",
                targetId: camera.data,
                metadata: { pan, tilt, zoom }
            });
        return new Response(null, { status: 204 });
    } catch (caught) {
        if (caught instanceof HomeError)
            return Response.json({ error: placesRefusalText(t, caught.message) }, { status: 409 });
        console.error("places: a camera move failed", caught);
        return Response.json({ error: t("ptz.failed") }, { status: 500 });
    }
}
