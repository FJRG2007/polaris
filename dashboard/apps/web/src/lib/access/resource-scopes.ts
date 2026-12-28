/**
 * The limit an administrator put on an account inside an app, as the app host
 * hands it to apps.
 */

import * as auth from "@polaris/auth";
import type * as core from "@polaris/core";

/** The limit on `app` for this account, or null when it has none. */
export async function scopeFor(
    userId: string,
    app: core.ScopableApp
): Promise<core.ResolvedScope | null> {
    return auth.scopeFor(userId, app);
}
