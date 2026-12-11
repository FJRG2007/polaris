/**
 * The Minecraft: Java servers Polaris Cloud publishes for this instance.
 *
 * A Java client looks up `_minecraft._tcp.<address>` before it connects, so the
 * service answers that SRV record for `<label>.mc.<name>.onpolaris.app` pointing at
 * the instance's own name on the server's published port: the player types a name
 * and never a port, exactly as with a domain of the operator's own (see
 * `docs/domain-zones.md`, Game servers).
 *
 * Only servers on this machine are sent: the instance name points at this machine,
 * so a server on a connected one would get an address that lands nowhere. The list
 * is sent whole and only when it changed (`gamesHash`), and is bounded by the Free
 * plan's allowance.
 */

import { prisma } from "@polaris/db";
import { createHash } from "node:crypto";
import { normalizeZoneName } from "@polaris/deploy";
import { GAMES, routesByHostname } from "@polaris/core";
import { isAppInstalled } from "@/lib/apps/install-presence";
import { GAME_SERVERS_APP_ID } from "@/lib/apps/games-catalog";
import { CLOUD_MAX_GAMES, cloudGameSchema, type CloudGame } from "./contract";

/** Installs read at most per pass. Far past the allowance, so a fleet with stopped
 *  or broken servers still fills it from the ones that work. */
const SCAN_LIMIT = 200;

/** The catalog ids whose clients resolve SRV records (Java, not Bedrock). */
export function javaCatalogIds(): string[] {
    return GAMES.flatMap((game) => game.serverCatalogIds).filter(routesByHostname);
}

/** Whether the Game servers app is installed, so the Cloud card speaks of game
 *  servers only where there can be any. Publishing does not ask: with the app
 *  gone there is nothing to publish, and an empty list clears what was sent. */
export async function gamesAppInstalled(): Promise<boolean> {
    return isAppInstalled(GAME_SERVERS_APP_ID).catch(() => false);
}

export interface GameInstall {
    readonly name: string;
    readonly config: string;
    /** The host port the server's application pinned, when it has one. */
    readonly hostPort: number | null;
}

function readConfig(raw: string): Record<string, unknown> {
    try {
        const parsed: unknown = JSON.parse(raw);
        return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : {};
    } catch {
        return {};
    }
}

/**
 * The records to publish for these installs. Pure.
 *
 * The label is the first label of the name the server already has on the
 * operator's domain (`survival` of `survival.mc.example.com`), so it is the same
 * word on both, else one derived from the install's name. Two servers that come
 * out with the same label keep the first, and anything without a port or a label
 * is left out rather than published wrong.
 */
export function cloudGamesFrom(installs: readonly GameInstall[]): CloudGame[] {
    const games: CloudGame[] = [];
    const seen = new Set<string>();
    for (const install of installs) {
        if (install.hostPort === null) continue;
        const config = readConfig(install.config);
        const named = typeof config.hostname === "string" ? config.hostname.trim().split(".")[0] : "";
        const label = normalizeZoneName(named || install.name);
        const parsed = cloudGameSchema.safeParse({ label, port: install.hostPort });
        if (!parsed.success || seen.has(parsed.data.label)) continue;
        seen.add(parsed.data.label);
        games.push(parsed.data);
        if (games.length >= CLOUD_MAX_GAMES) break;
    }
    return games.sort((a, b) => a.label.localeCompare(b.label));
}

/** A stable fingerprint of a list, to send it only when it changed. */
export function gamesHash(games: readonly CloudGame[]): string {
    return createHash("sha256").update(JSON.stringify(games)).digest("hex").slice(0, 32);
}

/** The Java servers on this machine, read in two bounded queries. */
export async function localCloudGames(): Promise<CloudGame[]> {
    const targets = await prisma.deployTarget.findMany({
        where: { OR: [{ kind: "local" }, { hostId: null }] },
        select: { id: true }
    });
    const installs = await prisma.installedApp.findMany({
        where: {
            status: { not: "removed" },
            catalogId: { in: javaCatalogIds() },
            applicationId: { not: null },
            OR: [{ targetId: null }, { targetId: { in: targets.map((target) => target.id) } }]
        },
        select: { name: true, config: true, applicationId: true },
        orderBy: { id: "asc" },
        take: SCAN_LIMIT
    });
    const applicationIds = installs
        .map((install) => install.applicationId)
        .filter((id): id is string => id !== null);
    const apps =
        applicationIds.length === 0
            ? []
            : await prisma.application.findMany({
                  where: { id: { in: applicationIds } },
                  select: { id: true, sourceConfig: true }
              });
    const ports = new Map<string, number>();
    for (const app of apps) {
        const port = readConfig(app.sourceConfig).hostPort;
        if (typeof port === "number" && Number.isInteger(port)) ports.set(app.id, port);
    }
    return cloudGamesFrom(
        installs.map((install) => ({
            name: install.name,
            config: install.config,
            hostPort: install.applicationId ? (ports.get(install.applicationId) ?? null) : null
        }))
    );
}
