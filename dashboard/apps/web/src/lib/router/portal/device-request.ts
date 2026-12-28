/**
 * Letting a guest device on from another device (the device authorization grant,
 * RFC 8628, narrowed to a network): the device shows a QR and a short code bound
 * to its own MAC on one network, an account signed in elsewhere opens it, reads
 * which device and which network, and approves. The router is told there and
 * then, so the device's sign-in sheet may be long closed.
 *
 * Nothing here opens a session, on either side: the only thing granted is the
 * network, to the MAC the router reported when the code was made. A code is
 * random, stored only as its hash, good for a few minutes and answered once.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import type { PortalTicket } from "./tokens";
import { recordAudit } from "@/lib/audit-service";
import { createHash, randomBytes } from "node:crypto";
import { admitApproved, portalView } from "./service";
import { portalRules } from "./network-rules";
import { newUserCode, readUserCode } from "@/lib/device-code";

export const DEVICE_REQUEST_MS = 5 * 60_000;

const hashCode = (code: string) => createHash("sha256").update(code).digest("hex");

/** A new code for this device; any it was still showing stops counting. */
export async function createDeviceRequest(
    ticket: PortalTicket,
    seen: { device: string | null; ip: string | null; userAgent?: string | null }
): Promise<{ id: string; code: string }> {
    const now = new Date();
    await prisma.portalDeviceRequest.deleteMany({
        where: {
            OR: [
                { expiresAt: { lt: now } },
                { routerId: ticket.r, networkId: ticket.n, mac: ticket.mac, status: "pending" }
            ]
        }
    });
    const code = newUserCode((size) => randomBytes(size));
    const row = await prisma.portalDeviceRequest.create({
        data: {
            codeHash: hashCode(code),
            routerId: ticket.r,
            networkId: ticket.n,
            mac: ticket.mac,
            dst: ticket.dst.slice(0, 2000),
            device: seen.device?.slice(0, 200) ?? null,
            ip: seen.ip?.slice(0, 64) ?? null,
            userAgent: seen.userAgent?.slice(0, 500) ?? null,
            expiresAt: new Date(now.getTime() + DEVICE_REQUEST_MS)
        },
        select: { id: true }
    });
    return { id: row.id, code };
}

/** What the approving screen shows. */
export interface DeviceRequestView {
    readonly code: string;
    readonly network: string;
    readonly terms: string;
    readonly device: string | null;
    readonly ip: string | null;
    readonly mac: string;
}

async function waiting(typed: string) {
    const code = readUserCode(typed);
    if (!code) return null;
    // Looked up by the hash of the code: nothing to compare character by
    // character, so timing says nothing about how close a guess came.
    const row = await prisma.portalDeviceRequest.findUnique({ where: { codeHash: hashCode(code) } });
    if (!row || row.status !== "pending" || row.expiresAt <= new Date()) return null;
    return { code, row };
}

/** The request a code names, while it can still be answered. */
export async function describeDeviceRequest(typed: string): Promise<DeviceRequestView | null> {
    const found = await waiting(typed);
    if (!found) return null;
    const view = await portalView(found.row.routerId, found.row.networkId);
    if (!view) return null;
    return {
        code: found.code,
        network: view.name,
        terms: view.config.terms,
        device: found.row.device,
        ip: found.row.ip,
        mac: found.row.mac
    };
}

export type DeviceRequestDecision =
    | { ok: true; outcome: "connected" | "granted" | "denied" }
    | { ok: false; reason: "gone" | "terms" | "account" | "invite" | "rules" | "router" };

/** The answer of the account `userId`, whose session the caller has cleared. */
export async function decideDeviceRequest(
    userId: string,
    sessionId: string,
    answer: { code: string; approve: boolean; accept: boolean }
): Promise<DeviceRequestDecision> {
    const found = await waiting(answer.code);
    if (!found) return { ok: false, reason: "gone" };
    const view = await portalView(found.row.routerId, found.row.networkId);
    if (!view) return { ok: false, reason: "gone" };
    if (answer.approve && view.config.terms !== "" && !answer.accept)
        return { ok: false, reason: "terms" };
    // The account's country and address rules, judged on the device being let on.
    // A check they ask for is already answered: a signed-in session and its PIN.
    if (answer.approve) {
        const client = { ip: found.row.ip, userAgent: found.row.userAgent, brands: null, platform: null };
        if ((await portalRules(userId, client, found.row.routerId)) === "block")
            return { ok: false, reason: "rules" };
    }
    // Claimed before anything is granted: two answers racing spend it once.
    const claim = await prisma.portalDeviceRequest.updateMany({
        where: { id: found.row.id, status: "pending", expiresAt: { gt: new Date() } },
        data: { status: answer.approve ? "approved" : "denied", userId }
    });
    if (claim.count !== 1) return { ok: false, reason: "gone" };
    const audit = (action: string) =>
        recordAudit({
            actorId: userId,
            action,
            targetType: "portal-device-request",
            targetId: found.row.id,
            sessionId,
            metadata: { network: view.name, mac: found.row.mac, ip: found.row.ip }
        });
    if (!answer.approve) {
        await audit("portal.device.denied");
        return { ok: true, outcome: "denied" };
    }
    let online: boolean;
    try {
        ({ online } = await admitApproved(
            { r: found.row.routerId, n: found.row.networkId, mac: found.row.mac, dst: found.row.dst },
            userId
        ));
    } catch (error) {
        const code = (error as { code?: string }).code;
        await prisma.portalDeviceRequest.update({ where: { id: found.row.id }, data: { status: "denied" } });
        await audit("portal.device.failed");
        return { ok: false, reason: code === "account" || code === "invite" ? code : "router" };
    }
    const outcome = online ? "connected" : "granted";
    await prisma.portalDeviceRequest.update({ where: { id: found.row.id }, data: { status: outcome } });
    await audit("portal.device.approved");
    return { ok: true, outcome };
}

export type DeviceRequestState =
    | { state: "pending" | "connected" | "denied" | "expired" }
    /** Approved, but the router could not be told: the device goes back itself. */
    | { state: "granted"; userId: string };

/** Where the request stands, for the device that made it. `granted` is read once. */
export async function deviceRequestState(
    id: string,
    ticket: Pick<PortalTicket, "r" | "n" | "mac">
): Promise<DeviceRequestState> {
    const row = await prisma.portalDeviceRequest.findUnique({ where: { id } });
    if (!row || row.routerId !== ticket.r || row.networkId !== ticket.n || row.mac !== ticket.mac)
        return { state: "expired" };
    if (row.status === "connected") return { state: "connected" };
    if (row.status === "denied") return { state: "denied" };
    if (row.status === "granted" && row.userId) {
        const { count } = await prisma.portalDeviceRequest.updateMany({
            where: { id, status: "granted" },
            data: { status: "used" }
        });
        return count === 1 ? { state: "granted", userId: row.userId } : { state: "expired" };
    }
    if (row.expiresAt <= new Date() || row.status === "used") return { state: "expired" };
    return { state: "pending" };
}
