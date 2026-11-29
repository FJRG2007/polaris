/**
 * `/api/drive/e2ee`: the signed-in account's encrypted Drive - its Drive key,
 * its own switch, and the agents' grants it approves. 404 while the feature is
 * not served here, so nothing changes for anybody until it is.
 *
 * An administrator looking at Polaris as somebody else is refused every
 * write: turning another person's encryption on or off, or approving an agent
 * to read their files, is theirs alone.
 *
 * Server-only.
 */

import * as service from "./service";
import { driveE2eeBody } from "./schemas";
import { NextResponse } from "next/server";
import { backgroundUser } from "@/lib/session";

const NOT_FOUND = { error: "Not found" } as const;

function json(body: unknown, status = 200): NextResponse {
    return NextResponse.json(body, { status, headers: { "cache-control": "no-store" } });
}

/** The body, only when sent as JSON: a cross-site form cannot drive this route with the visitor's cookies. */
async function readBody(request: Request): Promise<unknown> {
    const type = request.headers.get("content-type") ?? "";
    if (!/^application\/json(;|$)/i.test(type.trim())) return null;
    try {
        return await request.json();
    } catch {
        return null;
    }
}

const bytes = (value: string): Uint8Array => new Uint8Array(Buffer.from(value, "base64url"));
const text = (value: Uint8Array): string => Buffer.from(value).toString("base64url");

export async function handleDriveE2ee(request: Request): Promise<Response> {
    if ((await service.driveE2eeServed()) === "off") return json(NOT_FOUND, 404);
    const user = await backgroundUser();
    if (!user) return json({ error: "unauthorized" }, 401);
    const parsed = driveE2eeBody.safeParse(await readBody(request));
    if (!parsed.success) return json({ error: "invalid" }, 400);
    const body = parsed.data;
    if (body.op !== "state" && body.op !== "grants" && user.viewingAs) return json({ error: "refused" }, 403);
    try {
        switch (body.op) {
            case "state": {
                const state = await service.accountState(user.id);
                return json({
                    userId: user.id,
                    served: state.served,
                    state: state.state,
                    padding: state.padding,
                    hasRecoveryKit: state.hasRecoveryKit,
                    akVersion: state.akVersion,
                    items: state.items,
                    key: state.key && {
                        dkVersion: state.key.dkVersion,
                        akVersion: state.key.akVersion,
                        signPublicKey: text(state.key.signPublicKey),
                        hpkePublicKey: text(state.key.hpkePublicKey),
                        envelope: text(state.key.envelope),
                        rootEnvelope: text(state.key.rootEnvelope)
                    }
                });
            }
            case "create-drive-key": {
                const result = await service.createDriveKey(user.id, {
                    dkVersion: body.dkVersion,
                    akVersion: body.akVersion,
                    signPublicKey: bytes(body.signPublicKey),
                    hpkePublicKey: bytes(body.hpkePublicKey),
                    envelope: bytes(body.envelope),
                    rootEnvelope: bytes(body.rootEnvelope)
                });
                return result === "created" ? json({ created: true }) : json({ error: result }, 409);
            }
            case "turn-on": {
                const refusal = await service.turnOn(user.id);
                return refusal ? json({ error: refusal }, 409) : json({ state: "migrating" });
            }
            case "turn-off": {
                const refusal = await service.turnOff(user.id);
                return refusal ? json({ error: refusal }, 409) : json({ state: "reverting" });
            }
            case "set-padding":
                return (await service.setPadding(user.id, body.padding)) ? json({ padding: body.padding }) : json({ error: "no-drive-key" }, 409);
            case "grants": {
                const grants = await service.pendingGrants(user.id);
                return json({
                    deviceId: user.sessionId,
                    grants: grants.map((grant) => ({
                        id: grant.id,
                        nodeId: grant.nodeId,
                        agent: grant.agent,
                        // Approval has to come from another device than the one that asked.
                        fromThisDevice: grant.requestedFrom === user.sessionId,
                        publicKey: text(grant.publicKey),
                        ttlSeconds: grant.ttlSeconds,
                        expiresAt: grant.expiresAt.toISOString()
                    }))
                });
            }
            case "approve-grant": {
                const refusal = await service.approveGrant({ userId: user.id, deviceId: user.sessionId }, body.grantId, bytes(body.sealedKey));
                if (refusal === "not-found") return json(NOT_FOUND, 404);
                return refusal ? json({ error: refusal }, 409) : json({ approved: true });
            }
            case "refuse-grant":
            case "revoke-grant": {
                const ended = await service.endGrant(user.id, body.grantId, body.op === "refuse-grant" ? "refused" : "revoked");
                return ended ? json({ ended: true }) : json(NOT_FOUND, 404);
            }
        }
    } catch (error) {
        console.error("drive e2ee: request failed:", error);
        return json({ error: "failed" }, 500);
    }
}
