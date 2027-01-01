/**
 * Work one control from a phone.
 *
 * POST does it. Opening or unlocking additionally needs a proof: GET hands out
 * a challenge for that action on that device, and the phone signs it with a key
 * it can only use after Face ID, a fingerprint or its passcode.
 */

import { z } from "zod";
import { apiUser } from "@/lib/api-session";
import { readerWords } from "@/lib/i18n/reader-words";
import {
    deviceChallenge,
    deviceProofSchema,
    DeviceProofRefused,
    deviceUsed,
    proveDevice
} from "@/lib/mobile/device-proof";
import {
    controlCaller,
    controlRequestSchema,
    isProtected,
    mayOperate,
    proofTarget,
    runControl
} from "@/lib/mobile/phone-controls";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" } as const;
const proofBody = z.object({ proof: deviceProofSchema.optional() });

async function forbidden(): Promise<Response> {
    const error = (await readerWords("api"))("refusals.session.noAccess");
    return Response.json({ error }, { status: 403, headers: NO_STORE });
}

export async function GET(request: Request): Promise<Response> {
    const user = await apiUser();
    if (user instanceof Response) return user;
    const caller = await controlCaller(user);
    if (!mayOperate(caller)) return forbidden();
    const asked = controlRequestSchema.safeParse(Object.fromEntries(new URL(request.url).searchParams));
    if (!asked.success || !isProtected(asked.data.action)) {
        return Response.json({ error: "Not found" }, { status: 404 });
    }
    return Response.json(
        { challenge: deviceChallenge("control-run", proofTarget(asked.data), user.id) },
        { headers: NO_STORE }
    );
}

export async function POST(request: Request): Promise<Response> {
    const user = await apiUser();
    if (user instanceof Response) return user;
    const caller = await controlCaller(user);
    if (!mayOperate(caller)) return forbidden();
    const words = await readerWords("api");
    const refuse = (message: string, status: number) =>
        Response.json({ error: message }, { status, headers: NO_STORE });
    const body: unknown = await request.json().catch(() => null);
    const asked = controlRequestSchema.safeParse(body);
    const extra = proofBody.safeParse(body);
    if (!asked.success || !extra.success) return refuse(words("mobile.controls.failed"), 400);
    let keyId: string | null = null;
    if (isProtected(asked.data.action)) {
        if (!extra.data.proof) return refuse(words("mobile.door.refused.signature"), 403);
        try {
            keyId = await proveDevice(user.id, "control-run", proofTarget(asked.data), extra.data.proof);
        } catch (error) {
            if (error instanceof DeviceProofRefused) return refuse(words(`mobile.door.refused.${error.reason}`), 403);
            throw error;
        }
    }
    const outcome = await runControl(caller, asked.data);
    if (!outcome.ok) {
        if (outcome.reason === "throttled") return refuse(words("mobile.door.throttled"), 429);
        return refuse(outcome.message ?? words("mobile.controls.failed"), 422);
    }
    if (keyId) await deviceUsed(keyId);
    return Response.json(
        {
            ok: true,
            confirmed: outcome.confirmed,
            text: words(outcome.confirmed ? "mobile.controls.done" : "mobile.door.sent")
        },
        { headers: NO_STORE }
    );
}
