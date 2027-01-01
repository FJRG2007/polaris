/**
 * Following an image by version rather than by one moving tag: a service on
 * `postgres:17.2` that follows `17.*` is moved to `17.3` when it comes out.
 *
 * The registry is asked as anybody first, which is all a public image needs, and
 * with the login a deploy would pull with only when it refuses.
 */

import * as registry from "@/lib/registry";
import { newestTag, compareTags, tagMatches } from "./tags";
import { resolveRegistryLogin } from "@/lib/registry-credential-service";

/** The highest tag the patterns ask for, or null when the image has none. */
export function newestImageTag(tags: readonly string[], patterns: string): string | null {
    return newestTag(tags.map((name) => ({ name, sha: "" })), patterns)?.name ?? null;
}

/**
 * The tag to move to, or null to stay. A tag the patterns do not ask for is left
 * for one they do; a version already running is never swapped for an older one.
 */
export function tagToMoveTo(
    current: string,
    tags: readonly string[],
    patterns: string
): string | null {
    const newest = newestImageTag(tags, patterns);
    if (newest === null || newest === current) return null;
    if (tagMatches(patterns, current) && compareTags(newest, current) <= 0) return null;
    return newest;
}

/** The login a deploy of this service pulls this image with, when it has one for it. */
export async function imageLogin(
    app: { readonly id: string; readonly ownerId: string },
    image: string
): Promise<registry.RegistryAuth | null> {
    const login = await resolveRegistryLogin(app.ownerId, image, app.id);
    return login?.matchesImage ? { username: login.username, password: login.password } : null;
}

/** Ask a registry as anybody, and again with the service's login if it refuses. */
export async function askRegistry<T>(
    app: { readonly id: string; readonly ownerId: string },
    image: string,
    ask: (login?: registry.RegistryAuth) => Promise<T>
): Promise<T> {
    try {
        return await ask();
    } catch (refused) {
        const login = await imageLogin(app, image).catch(() => null);
        if (!login) throw refused;
        return ask(login);
    }
}

/** The newest version of an image a service may follow. Throws when its registry
 *  cannot be read. */
export async function newestVersionOf(
    app: { readonly id: string; readonly ownerId: string },
    image: string,
    patterns: string
): Promise<string | null> {
    return newestImageTag(
        await askRegistry(app, image, (login) => registry.readImageTags(image, login)),
        patterns
    );
}
