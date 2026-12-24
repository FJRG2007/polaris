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
import { probeCertificate, probeDns, probeOrigin, probeTunnelOrigin, ownAddresses } from "./site-probes";
import * as shape from "./protected-site";
import * as connector from "./site-connector";
import { openShare, readShareStatuses, siteConnectorKeys, stopShare } from "@/lib/deploy/wireguard/share-service";

export type SiteRow = Prisma.ProtectedSiteGetPayload<Record<string, never>>;

/** Why a site could not be added or changed, as a code the screen words. */
export class SiteRefusal extends Error {
    public constructor(
        public readonly code:
            | "invalid"
            | "taken"
            | "private"
            | "notFound"
            | "order"
            | "own"
            | "strict"
            | "tunnel"
            | "leftover"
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

/** Stop a site's tunnel, if it has one. A tunnel that cannot be stopped now (its server
 *  is unreachable) keeps the site, so nothing is left running with no owner. */
async function stopTunnel(userId: string, shareId: string | null): Promise<void> {
    if (!shareId) return;
    try {
        await stopShare(userId, shareId);
    } catch (caught) {
        console.error("polaris: a site tunnel could not be stopped:", caught);
        throw new SiteRefusal("leftover");
    }
}

async function deleteRows(userId: string, id: string): Promise<void> {
    const row = await prisma.protectedSite.findUnique({ where: { id }, select: { shareId: true } });
    await stopTunnel(userId, row?.shareId ?? null);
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
    if (mode === "tunnel" && shape.isOwnAddress(origin.host, await ownAddresses()))
        throw new SiteRefusal("own");
    const held = await prisma.protectedSite.findUnique({ where: { hostname } });
    if (held && (held.dnsOkAt !== null || held.ownerId === userId)) throw new SiteRefusal("taken");
    if (held) await deleteRows(held.ownerId, held.id);
    let site = await prisma.protectedSite.create({
        data: { ownerId: userId, hostname, originUrl: origin.url, mode, tlsMode, minTls }
    });
    if (mode === "tunnel") site = await openTunnel(userId, site, origin.port);
    await recordAudit({
        actorId: userId,
        action: "firewall.site.create",
        targetType: "protected-site",
        targetId: site.id
    });
    return site;
}

/**
 * Open the tunnel a site's connector dials: a port share, owned by the site, whose
 * public end runs on this Polaris. Half a site is worse than none, so a tunnel that
 * cannot be opened takes the row with it.
 */
async function openTunnel(userId: string, site: SiteRow, port: number): Promise<SiteRow> {
    try {
        const opened = await openShare(userId, {
            port,
            protocol: "http",
            access: "public",
            keep: true,
            origin: "cli",
            originLabel: site.hostname,
            siteId: site.id
        });
        return await prisma.protectedSite.update({ where: { id: site.id }, data: { shareId: opened.id } });
    } catch (caught) {
        console.error("polaris: a site tunnel could not be opened:", caught);
        await prisma.protectedSite.deleteMany({ where: { id: site.id } });
        throw new SiteRefusal("tunnel");
    }
}

export async function deleteSite(userId: string, id: string): Promise<void> {
    await getSite(userId, id);
    await deleteRows(userId, id);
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
    // How traffic arrives is chosen when the site is added: a tunnel owns a share and a
    // connector installed on the origin, and a record owns neither.
    if (patch.mode !== undefined && patch.mode !== site.mode) throw new SiteRefusal("invalid");
    const mode = site.mode as shape.SiteMode;
    const settled = shape.reconcileOrigin(site.originUrl, site.tlsMode as shape.TlsMode, patch);
    if (!settled || settled.origin.host === site.hostname) throw new SiteRefusal("invalid");
    if (mode === "tunnel") {
        if (settled.tlsMode === "strict") throw new SiteRefusal("strict");
        if (!shape.isTunnelTarget(settled.origin.host)) throw new SiteRefusal("invalid");
        if (shape.isOwnAddress(settled.origin.host, await ownAddresses())) throw new SiteRefusal("own");
    }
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
        // The connector's config names the origin it forwards to, so a changed origin
        // needs its command run again: it is not "connected" to the new one until seen.
        if (mode === "tunnel" && settled.origin.url !== site.originUrl) {
            data.connectorOkAt = null;
            if (site.shareId)
                await prisma.portShare.updateMany({
                    where: { id: site.shareId },
                    data: { localPort: settled.origin.port, originLabel: site.hostname }
                });
        }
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
    if (step === "connector") return (await checkConnector(userId, site)).site;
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
        // A tunnel's origin is not reachable from here at all - the proof is a request
        // that travels the whole path a visitor's does, through the edge and the tunnel.
        const probe =
            site.mode === "tunnel"
                ? await probeTunnelOrigin(site.hostname)
                : await probeOrigin(site.hostname, origin, site.tlsMode as shape.TlsMode);
        return prisma.protectedSite.update({
            where: { id },
            data: { originOkAt: probe.ok ? now : null, originDetail: probe.detail }
        });
    }
    // live: the owner's confirmation, once everything before it holds.
    return prisma.protectedSite.update({ where: { id }, data: { liveAt: now } });
}

/**
 * Read the connector's state from the tunnel's public end and record the first time it
 * is seen connected: that is what publishes the route (a visitor is never sent to a
 * tunnel nothing is dialing). Once seen, the step stays done; whether the connector is
 * up right now is the live status, which the screen reads each time.
 */
export async function checkConnector(
    userId: string,
    site: SiteRow
): Promise<{ site: SiteRow; status: connector.ConnectorStatus }> {
    if (site.mode !== "tunnel" || !site.shareId) throw new SiteRefusal("order");
    const readings = await readShareStatuses(userId, [site.shareId]).catch(() => null);
    const reading = readings?.[site.shareId] ?? null;
    const status = connector.judgeConnector(
        reading && reading.health !== "unknown" && reading.health !== "paused" ? reading : null,
        Date.now()
    );
    if (status.state !== "connected" || site.connectorOkAt) return { site, status };
    const updated = await prisma.protectedSite.update({
        where: { id: site.id },
        data: { connectorOkAt: new Date() }
    });
    await syncAppRoutes().catch(() => undefined);
    return { site: updated, status };
}

/** What a tunnel site's page shows: the install commands and the connector's state. */
export interface ConnectorView {
    readonly status: connector.ConnectorStatus;
    /** One command per platform, or null when Polaris cannot tell its own address yet. */
    readonly commands: Readonly<Record<connector.ConnectorPlatform, string>> | null;
    readonly remove: string;
}

export async function connectorView(userId: string, site: SiteRow): Promise<ConnectorView | null> {
    if (site.mode !== "tunnel" || !site.shareId) return null;
    const { status } = await checkConnector(userId, site);
    const origin = shape.normalizeOrigin(site.originUrl);
    const keys = await siteConnectorKeys(userId, site.shareId).catch(() => null);
    const commands =
        origin && keys
            ? Object.fromEntries(
                  connector.CONNECTOR_PLATFORMS.map((platform) => [
                      platform,
                      connector.installCommand(
                          {
                              shareId: site.shareId!,
                              privateKey: keys.privateKey,
                              serverPublicKey: keys.serverPublicKey,
                              endpoint: keys.endpoint,
                              origin
                          },
                          platform
                      )
                  ])
              )
            : null;
    return {
        status,
        commands: commands as ConnectorView["commands"],
        remove: connector.removeCommand(site.shareId)
    };
}
