/**
 * Host API compatibility: `host.automations.announceGameServer` and
 * `announceGameServerEvent`, which Game servers bundles built against host API
 * 1.0 call. The events themselves are the app's: its manifest declares them
 * (`game-server.*`, under the namespace it claims) and `emitInstallEvent` sends
 * them, so nothing here decides who receives one or what it carries.
 *
 * Core never calls this: the install power switch tells the app through
 * `AppExtension.afterPowerSwitched`, and the app announces from there.
 */

import { isUuid } from "@/lib/uuid";
import { getInstalledApp } from "@/lib/apps/install-service";
import { emitInstallEvent } from "./app-events";
import * as core from "@polaris/core";

/** The name the 1.0 contract fixed for each power state. */
const POWER_EVENTS = { started: "game-server.started", stopped: "game-server.stopped" } as const;

export async function announceGameServerEvent(
    ownerId: string,
    installId: string,
    name: string,
    extra: Record<string, unknown>,
    /** What makes it once-only, beside the server. */
    key: string
): Promise<boolean> {
    if (!isUuid(installId)) return false;
    const app = core.appEventOwner(name);
    if (!app) return false;
    const install = await getInstalledApp(ownerId, installId).catch(() => null);
    if (!install) return false;
    return emitInstallEvent({
        app,
        name,
        installId,
        payload: { ...extra, installId, name: install.name.slice(0, 200), game: install.catalogId.slice(0, 64) },
        key,
        permission: "deploy.read"
    });
}

export async function announceGameServer(ownerId: string, installId: string, running: boolean): Promise<void> {
    // One event per switch: a minute bucket keeps a retried request from doubling it.
    await announceGameServerEvent(
        ownerId,
        installId,
        running ? POWER_EVENTS.started : POWER_EVENTS.stopped,
        {},
        String(Math.floor(Date.now() / 60_000))
    );
}
