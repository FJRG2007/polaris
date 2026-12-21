/**
 * Protected sites, read and written. Every function takes the caller's id and touches
 * only that caller's rows: a site is one person's, like the project a rule is written
 * against.
 */

import { reachable } from "@/lib/safe-fetch";
import { prisma, type Prisma } from "@polaris/db";
import { recordAudit } from "@/lib/audit-service";
import { parseAppEdgeConfig } from "@polaris/core";
import { edgeHostnameTaken } from "@/lib/app-edge";
import { syncAppRoutes } from "@/lib/deploy-service";
import { probeCertificate, probeDns, probeOrigin } from "./site-probes";
import * as shape from "./protected-site";

export type SiteRow = Prisma.ProtectedSiteGetPayload<Record<string, never>>;

/** Why a site could not be added or changed, as a code the screen words. */
export class SiteRefusal extends Error {
    public constructor(
        public readonly code: "invalid" | "taken" | "private" | "notFound" | "order"
    ) {
        super(code);
    }
}

export async function getSite(userId: string, id: string): Promise<SiteRow> {
    const site = await prisma.protectedSite.findFirst({ where: { id, ownerId: userId } });
    if (!site) throw new SiteRefusal("notFound");
    return site;
}

/** A page of the caller's sites by name, searched and cut in the database. */
export async function listSites(
    userId: string,
    options: { query?: string; cursor?: string | null; limit?: number } = {}
): Promise<{ items: SiteRow[]; next: string | null }> {
    const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
    const rows = await prisma.protectedSite.findMany({
        where: {
            ownerId: userId,
            ...(options.query
                ? { hostname: { contains: options.query.trim().toLowerCase(), mode: "insensitive" } }
                : {})
        },
        orderBy: [{ hostname: "asc" }, { id: "asc" }],
        take: limit + 1,
        ...(options.cursor ? { cursor: { id: options.cursor }, skip: 1 } : {})
    });
    const items = rows.slice(0, limit);
    return { items, next: rows.length > limit ? (items[items.length - 1]?.id ?? null) : null };
}

async function deleteRows(id: string): Promise<void> {
    await prisma.$transaction([
        prisma.wafRule.deleteMany({ where: { scopeType: "site", scopeId: id } }),
        prisma.protectedSite.deleteMany({ where: { id } })
    ]);
}

/**
 * Add a site. A name nobody has proven yet can be claimed again by someone else: a
 * claim only starts to count once the name resolves here (the route is not published
 * before), and holding a name by adding it first would otherwise lock its real owner
 * out. A name already proven, or any other router's, is refused.
 */
export async function createSite(userId: string, input: shape.ProtectedSiteInput): Promise<SiteRow> {
    const parsed = shape.protectedSiteInputSchema.safeParse(input);
    if (!parsed.success) throw new SiteRefusal("invalid");
    const { hostname, origin, mode, tlsMode, minTls } = parsed.data;
    if (await edgeHostnameTaken(hostname)) throw new SiteRefusal("taken");
    // A public origin only: Polaris dials it from inside the network, so an address on
    // a private range would make the edge a way in. A tunnel origin is reached from the
    // other end and has no such address to check.
    if (mode === "dns" && !(await reachable(origin.host))) throw new SiteRefusal("private");
    const held = await prisma.protectedSite.findUnique({ where: { hostname } });
    if (held && (held.dnsOkAt !== null || held.ownerId === userId)) throw new SiteRefusal("taken");
    if (held) await deleteRows(held.id);
    const site = await prisma.protectedSite.create({
        data: { ownerId: userId, hostname, originUrl: origin.url, mode, tlsMode, minTls }
    });
    await recordAudit({
        actorId: userId,
        action: "firewall.site.create",
        targetType: "protected-site",
        targetId: site.id
    });
    return site;
}

export async function deleteSite(userId: string, id: string): Promise<void> {
    await getSite(userId, id);
    await deleteRows(id);
    await recordAudit({
        actorId: userId,
        action: "firewall.site.delete",
        targetType: "protected-site",
        targetId: id
    });
    await syncAppRoutes().catch(() => undefined);
}

export interface SitePatch {
    readonly origin?: string;
    readonly tlsMode?: shape.TlsMode;
    readonly minTls?: shape.MinTls;
    readonly mode?: shape.SiteMode;
    readonly enabled?: boolean;
    readonly edgeConfig?: string | null;
}

/**
 * Change a site. What the change invalidates is cleared with it: a new origin or
 * encryption mode has not been tested, and a site that was live and is now different
 * has to be confirmed again, so "live" never describes something nobody looked at.
 */
export async function updateSite(userId: string, id: string, patch: SitePatch): Promise<SiteRow> {
    const site = await getSite(userId, id);
    const mode = patch.mode ?? (site.mode as shape.SiteMode);
    const settled = shape.reconcileOrigin(site.originUrl, site.tlsMode as shape.TlsMode, patch);
    if (!settled || settled.origin.host === site.hostname) throw new SiteRefusal("invalid");
    if (mode === "dns" && !(await reachable(settled.origin.host))) throw new SiteRefusal("private");
    const data: Prisma.ProtectedSiteUpdateInput = {};
    if (
        settled.origin.url !== site.originUrl ||
        settled.tlsMode !== site.tlsMode ||
        mode !== site.mode
    ) {
        data.originUrl = settled.origin.url;
        data.tlsMode = settled.tlsMode;
        data.mode = mode;
        data.originOkAt = null;
        data.originDetail = null;
        data.liveAt = null;
    }
    if (patch.minTls !== undefined && patch.minTls !== site.minTls) data.minTls = patch.minTls;
    if (patch.enabled !== undefined && patch.enabled !== site.enabled) data.enabled = patch.enabled;
    if (patch.edgeConfig !== undefined) {
        // Stored as the parsed shape, so a hand-built value cannot smuggle a field in.
        data.edgeConfig =
            patch.edgeConfig === null ? null : JSON.stringify(parseAppEdgeConfig(patch.edgeConfig));
    }
    if (Object.keys(data).length === 0) return site;
    const updated = await prisma.protectedSite.update({ where: { id }, data });
    await recordAudit({
        actorId: userId,
        action: "firewall.site.update",
        targetType: "protected-site",
        targetId: id
    });
    await syncAppRoutes().catch(() => undefined);
    return updated;
}

/**
 * Run one step's check and record the answer. The DNS check also publishes or
 * withdraws the route: it is the one fact the route depends on.
 */
export async function checkSite(userId: string, id: string, step: shape.SiteStep): Promise<SiteRow> {
    const site = await getSite(userId, id);
    if (step === "method") return site;
    const progress = shape.siteProgress(site);
    if (!shape.stepReachable(progress, step)) throw new SiteRefusal("order");
    const now = new Date();
    if (step === "dns") {
        const probe = await probeDns(site.hostname);
        const changed = probe.ok !== (site.dnsOkAt !== null);
        const updated = await prisma.protectedSite.update({
            where: { id },
            data: {
                dnsOkAt: probe.ok ? (site.dnsOkAt ?? now) : null,
                dnsDetail: probe.detail,
                // A name that stopped pointing here cannot be called live, nor trusted.
                ...(probe.ok ? {} : { certOkAt: null, certDetail: null, liveAt: null })
            }
        });
        if (changed) await syncAppRoutes().catch(() => undefined);
        return updated;
    }
    if (step === "certificate") {
        const probe = await probeCertificate(site.hostname);
        return prisma.protectedSite.update({
            where: { id },
            data: { certOkAt: probe.ok ? now : null, certDetail: probe.detail }
        });
    }
    if (step === "origin") {
        const origin = shape.normalizeOrigin(site.originUrl);
        if (!origin || shape.originScheme(site.tlsMode as shape.TlsMode) !== origin.scheme)
            throw new SiteRefusal("invalid");
        const probe = await probeOrigin(site.hostname, origin, site.tlsMode as shape.TlsMode);
        return prisma.protectedSite.update({
            where: { id },
            data: { originOkAt: probe.ok ? now : null, originDetail: probe.detail }
        });
    }
    // live: the owner's confirmation, once everything before it holds.
    return prisma.protectedSite.update({ where: { id }, data: { liveAt: now } });
}
