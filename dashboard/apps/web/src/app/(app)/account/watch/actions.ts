"use server";

/**
 * Adding and removing the watches of the signed-in account. A watch is a device
 * sign-in, so removing one here is the same write as removing it under Sessions.
 */

import { z } from "zod";
import { requireUser } from "@/lib/session";
import { newDeviceRefusal } from "@/lib/device-grace";
import { recordAudit } from "@/lib/audit-service";
import { approvedWatchSignIn } from "@/lib/cli/sign-in";
import { getTranslations } from "@/lib/i18n/request";
import { rateLimit } from "@/lib/rate-limit-service";
import { revokeDeviceSession } from "@/lib/device-sessions/sessions";
import { watchesOf, type WatchRow } from "@/lib/polar/wrist/devices";
import { clientHost, clientIp, clientUserAgent } from "@/lib/request-context";

export async function removeWatchAction(id: unknown): Promise<{ watches?: WatchRow[]; error?: string }> {
    const user = await requireUser();
    const t = await getTranslations("account");
    const parsed = z.string().uuid().safeParse(id);
    if (user.viewingAs || !parsed.success) return { error: t("watch.errors.cannotAnswer") };
    const mine = await watchesOf(user.id);
    if (mine.some((watch) => watch.id === parsed.data)) {
        await revokeDeviceSession(user.id, parsed.data);
        await recordAudit({ actorId: user.id, action: "account.watch.removed", targetType: "apiKey", targetId: parsed.data });
    }
    return { watches: await watchesOf(user.id) };
}

/** A one-use code the phone app hands to the watch paired with it. */
export async function addPairedWatchAction(name: unknown): Promise<{ code?: string; error?: string }> {
    const user = await requireUser();
    const t = await getTranslations("account");
    const parsed = z.enum(["Apple Watch", "Wear OS watch"]).safeParse(name);
    if (user.viewingAs || !parsed.success) return { error: t("watch.errors.cannotAnswer") };
    // The same gate as approving any device: not from a browser that only just signed in.
    const blocked = await newDeviceRefusal(user);
    if (blocked) return { error: t("watch.errors.newDevice") };
    if (!(await rateLimit(`watch-add:${user.id}`, 5, 10 * 60_000)).ok) return { error: t("watch.errors.tooMany") };
    const code = await approvedWatchSignIn(
        user.id,
        parsed.data,
        {
            ip: (await clientIp()) ?? null,
            host: (await clientHost()) ?? null,
            userAgent: (await clientUserAgent()) ?? null
        },
        (size) => crypto.getRandomValues(new Uint8Array(size))
    );
    if (!code) return { error: t("watch.errors.cannotAnswer") };
    await recordAudit({ actorId: user.id, action: "account.watch.approved", targetType: "watch", targetId: user.id });
    return { code };
}
