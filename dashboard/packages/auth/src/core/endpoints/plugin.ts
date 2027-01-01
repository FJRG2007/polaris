/**
 * One group of endpoints with the hooks it needs, and the hook that keeps a
 * path Polaris-internal.
 */

import { AuthError } from "../errors.js";
import type { Hook } from "../router.js";
import type { Endpoint } from "../endpoint.js";

export interface EndpointPlugin {
    readonly endpoints: readonly Endpoint[];
    readonly before?: readonly Hook[];
    readonly after?: readonly Hook[];
}

export function notFound(): AuthError {
    return new AuthError("NOT_FOUND", { message: "Not found" });
}

/**
 * Refuse a request that arrived over HTTP on these paths, before its body is
 * looked at, so a caller off the wire is answered the same whatever it sends.
 * Only a server-side dispatch, which has no request, gets through.
 */
export function sealedFromHttp(paths: ReadonlySet<string>): Hook {
    return {
        matcher: (ctx) => paths.has(ctx.path),
        handler: (ctx) => {
            if (ctx.request) throw notFound();
        }
    };
}
