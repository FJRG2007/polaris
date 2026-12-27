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

import * as nodes from "./nodes";
import * as service from "./service";
import { driveE2eeBody } from "./schemas";
import { NextResponse } from "next/server";
import { recordAudit } from "@/lib/audit-service";
import { backgroundUser, sessionCan } from "@/lib/session";

// i18n-ignore: a status body no screen shows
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

/** A node as the browser receives it: ids, sizes and envelopes, nothing in clear. */
function nodeView(node: nodes.NodeRow) {
    return {
        id: node.id,
        parentId: node.parentId,
        kind: node.kind,
        keyVersion: node.keyVersion,
        wrappedKey: text(node.wrappedKey),
        metadata: text(node.metadata),
        signature: text(node.signature),
        versionId: node.versionId,
        sealedSize: node.sealedSize === null ? null : Number(node.sealedSize),
        updatedAt: node.updatedAt.toISOString()
    };
}

export type NodeView = ReturnType<typeof nodeView>;

export async function handleDriveE2ee(request: Request): Promise<Response> {
    if ((await service.driveE2eeServed()) === "off") return json(NOT_FOUND, 404);
    const user = await backgroundUser();
    if (!user) return json({ error: "unauthorized" }, 401);
    // Nothing of somebody else's encrypted Drive is read or written from a view as them (VULN-0067).
    if (user.viewingAs) return json({ error: "refused" }, 403);
    const parsed = driveE2eeBody.safeParse(await readBody(request));
    if (!parsed.success) return json({ error: "invalid" }, 400);
    const body = parsed.data;
    const reads =
        body.op === "state" ||
        body.op === "grants" ||
        body.op === "nodes" ||
        body.op === "node" ||
        body.op === "thumbnails";
    const treeOp =
        body.op === "nodes" ||
        body.op === "node" ||
        body.op.endsWith("-node") ||
        body.op.startsWith("create-f") ||
        body.op === "set-thumbnail" ||
        body.op === "thumbnails";
    if (treeOp && !(await sessionCan(user, reads ? "drive.read" : "drive.write")))
        return json({ error: "refused" }, 403);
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
                        rootEnvelope: text(state.key.rootEnvelope),
                        rootSignature: state.key.rootSignature
                            ? text(state.key.rootSignature)
                            : null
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
                    rootEnvelope: bytes(body.rootEnvelope),
                    ...(body.rootSignature ? { rootSignature: bytes(body.rootSignature) } : {})
                });
                return result === "created"
                    ? json({ created: true })
                    : json({ error: result }, 409);
            }
            case "sign-root": {
                const result = await service.signRoot(
                    user.id,
                    body.dkVersion,
                    bytes(body.rootSignature)
                );
                return result === "signed" ? json({ signed: true }) : json({ error: result }, 409);
            }
            case "replace-root": {
                const result = await service.replaceRoot(
                    user.id,
                    body.dkVersion,
                    bytes(body.rootEnvelope),
                    bytes(body.rootSignature)
                );
                return result === "replaced"
                    ? json({ replaced: true })
                    : json({ error: result }, 409);
            }
            case "turn-on": {
                const refusal = await service.turnOn(user.id);
                return refusal ? json({ error: refusal }, 409) : json({ state: "on" });
            }
            case "turn-off": {
                const result = await service.turnOff(user.id);
                return "refusal" in result
                    ? json({ error: result.refusal }, 409)
                    : json({ state: result.state });
            }
            case "set-padding":
                return (await service.setPadding(user.id, body.padding))
                    ? json({ padding: body.padding })
                    : json({ error: "no-drive-key" }, 409);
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
                const refusal = await service.approveGrant(
                    { userId: user.id, deviceId: user.sessionId },
                    body.grantId,
                    bytes(body.sealedKey)
                );
                if (refusal === "not-found") return json(NOT_FOUND, 404);
                return refusal ? json({ error: refusal }, 409) : json({ approved: true });
            }
            case "nodes": {
                const page = await nodes.listNodes(user.id, body.parentId, body.after);
                return json({ nodes: page.nodes.map(nodeView), next: page.next });
            }
            case "node": {
                const node = await nodes.getNode(user.id, body.id);
                return node ? json({ node: nodeView(node) }) : json(NOT_FOUND, 404);
            }
            case "create-folder":
            case "create-file": {
                const refusal = await nodes.writeRefusal(user.id, true);
                if (refusal) return json({ error: refusal }, 409);
                const input = {
                    id: body.id,
                    parentId: body.parentId,
                    keyVersion: body.keyVersion,
                    wrappedKey: bytes(body.wrappedKey),
                    metadata: bytes(body.metadata),
                    nameTag: bytes(body.nameTag),
                    signature: bytes(body.signature)
                };
                const result =
                    body.op === "create-folder"
                        ? await nodes.createFolder(user.id, input)
                        : await nodes.createFile(user.id, {
                              ...input,
                              versionId: body.versionId,
                              blobId: body.blobId,
                              sealedSize: body.sealedSize
                          });
                return result === "created" || result === "exists"
                    ? json({ id: body.id })
                    : json({ error: result }, 409);
            }
            case "update-node": {
                const refusal = await nodes.writeRefusal(user.id, false);
                if (refusal) return json({ error: refusal }, 409);
                const result = await nodes.updateNode(user.id, {
                    id: body.id,
                    parentId: body.parentId,
                    keyVersion: body.keyVersion,
                    wrappedKey: bytes(body.wrappedKey),
                    metadata: bytes(body.metadata),
                    nameTag: bytes(body.nameTag),
                    signature: bytes(body.signature)
                });
                if (result === "not-found") return json(NOT_FOUND, 404);
                return result === "updated" ? json({ id: body.id }) : json({ error: result }, 409);
            }
            case "delete-node": {
                const refusal = await nodes.writeRefusal(user.id, false);
                if (refusal) return json({ error: refusal }, 409);
                const result = await nodes.deleteNode(user.id, body.id);
                if (result === "not-found") return json(NOT_FOUND, 404);
                // The one destructive step here, recorded by id: the name is sealed.
                if (result === "deleted")
                    await recordAudit({
                        actorId: user.id,
                        action: "drive.e2ee.delete",
                        targetType: "drive-e2ee-node",
                        targetId: body.id,
                        metadata: {}
                    });
                return result === "deleted"
                    ? json({ deleted: true })
                    : json({ error: result }, 409);
            }
            case "set-thumbnail": {
                const refusal = await nodes.writeRefusal(user.id, false);
                if (refusal) return json({ error: refusal }, 409);
                return (await nodes.setThumbnail(user.id, body.id, bytes(body.thumbnail)))
                    ? json({ id: body.id })
                    : json(NOT_FOUND, 404);
            }
            case "thumbnails": {
                const found = await nodes.thumbnails(user.id, body.ids);
                return json({
                    thumbnails: Object.fromEntries(
                        [...found].map(([id, sealed]) => [id, text(sealed)])
                    )
                });
            }
            case "refuse-grant":
            case "revoke-grant": {
                const ended = await service.endGrant(
                    user.id,
                    body.grantId,
                    body.op === "refuse-grant" ? "refused" : "revoked"
                );
                return ended ? json({ ended: true }) : json(NOT_FOUND, 404);
            }
        }
    } catch (error) {
        console.error("drive e2ee: request failed:", error);
        return json({ error: "failed" }, 500);
    }
}
