/**
 * The gate every gateway secret passes, whether a URL token or a key of an app:
 * a new device waits, and a burst is refused.
 *
 * Server-only.
 */

import type { requireUser } from "@/lib/session";
import { rateLimit } from "@/lib/rate-limit-service";
import { newDeviceRefusal } from "@/lib/device-grace";

/** Secrets one account may make an hour. */
const SECRETS_PER_HOUR = 30;

export async function mayMakeSecret(
    user: Awaited<ReturnType<typeof requireUser>>,
    t: (key: "gatewayApi.errors.rateLimited") => string
): Promise<string | null> {
    const blocked = await newDeviceRefusal(user);
    if (blocked) return blocked;
    const limited = await rateLimit(
        `polar-gateway-secrets:${user.id}`,
        SECRETS_PER_HOUR,
        3_600_000
    );
    return limited.ok ? null : t("gatewayApi.errors.rateLimited");
}
