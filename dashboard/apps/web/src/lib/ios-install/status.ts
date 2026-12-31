/** What one member's card on Downloads shows, and what it starts on the way. */

import { signLink } from "./tokens";
import { prisma } from "@polaris/db";
import { installLink } from "./apple-files";
import { provision, readAccount } from "./account";
import { iosRelease, signedBuild } from "./signer";
import type { InstallState, InstallView } from "./shared";

/** Long enough to tap Install and finish a download on a slow phone line. */
const INSTALL_TTL_MS = 60 * 60_000;
/** Apple is asked again about a device still processing this often. */
const RECHECK_MS = 5 * 60_000;
const RENEW_MS = 30 * 24 * 60 * 60 * 1000;

/** The address iOS will fetch from, when it is one iOS accepts: HTTPS on a name. */
export function secureOrigin(origin: string): string | null {
    try {
        const url = new URL(origin);
        const host = url.hostname;
        const local = /^[\d.]+$/.test(host) || host.startsWith("[") || !host.includes(".");
        return url.protocol === "https:" && !local ? url.origin : null;
    } catch {
        return null;
    }
}

export async function installView(userId: string, admin: boolean, origin: string | null): Promise<InstallView> {
    const [row, devices] = await Promise.all([
        readAccount(),
        prisma.appleDevice.findMany({
            where: { userId },
            select: { id: true, product: true, status: true, inProfile: true },
            orderBy: { createdAt: "asc" }
        })
    ]);
    const view = (state: InstallState, extra: Partial<InstallView> = {}): InstallView => ({
        state,
        admin,
        version: null,
        installUrl: null,
        devices: devices.map(({ id, product, status }) => ({ id, product, status })),
        iphoneCount: row?.iphoneCount ?? 0,
        ipadCount: row?.ipadCount ?? 0,
        ...extra
    });
    if (!row) return view("off");
    if (!origin) return view("insecure");
    const release = await iosRelease();
    if (!release) return view("unpublished");
    if (!devices.length) return view("enroll");

    // Apple is not asked on every poll: at once for something new, then every few minutes.
    const stale = !row.checkedAt || Date.now() - row.checkedAt.getTime() > RECHECK_MS;
    const expires = row.profileExpiresAt?.getTime() ?? 0;
    // A device Apple has not enabled cannot be listed yet; one it has, must be.
    const waiting = devices.filter((device) => !device.inProfile);
    const behind = waiting.some((device) => device.status === "PENDING" || device.status === "ENABLED");
    if (stale || (!row.lastError && (behind || expires - Date.now() < RENEW_MS))) {
        if (waiting.length || expires - Date.now() < RENEW_MS) void provision();
    }
    const covered = devices.some((device) => device.inProfile);
    if (behind || !covered || !row.profileContent || expires < Date.now()) {
        if (row.lastError) return view("failed");
        // Apple has the device disabled: nothing left to wait for.
        if (!behind && !covered && !devices.some((device) => device.status === "PROCESSING")) return view("failed");
        return view(!behind && devices.some((device) => device.status === "PROCESSING") ? "processing" : "preparing");
    }
    const built = await signedBuild(row, release);
    if (built !== "ready") return view(built, { version: release.version });
    const token = signLink(userId, "install", INSTALL_TTL_MS);
    return view("ready", {
        version: release.version,
        installUrl: installLink(`${origin}/api/mobile/ios/manifest?t=${token}`)
    });
}
