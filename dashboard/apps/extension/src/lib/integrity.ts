/**
 * The worker's half of the page check (docs/integrity.md): on a page of a
 * Polaris server somebody added, the page script hashes the files of code the
 * page loaded and the shared checker (`@polaris/core/integrity`) decides what
 * they mean - the build stamp asked of the server, the manifest fetched from
 * GitHub, never from the server.
 */

import { createIntegrityChecker, readStamp, type BuildMemory } from "@polaris/core/integrity";

export { MAX_FILES, readFiles } from "@polaris/core/integrity";

const BUILDS_KEY = "integrity-builds";
/** As many servers as the shared checker keeps manifests for. */
const BUILDS_SERVERS = 8;

/**
 * The builds each server answered lately, in session storage: the worker is
 * stopped between pages, and the build an update is replacing has to outlive it
 * for a page that mixes the two to be recognized (docs/bugs/accounts-and-security/BUG-0282).
 */
export const sessionBuilds: BuildMemory = {
    async read(origin) {
        const list = (await heldBuilds())[origin];
        return Array.isArray(list) ? list.filter((build): build is string => readStamp(build) !== null) : [];
    },
    async write(origin, builds) {
        const held = await heldBuilds();
        const others = Object.entries(held).filter(([key]) => key !== origin).slice(-(BUILDS_SERVERS - 1));
        await browser.storage.session.set({ [BUILDS_KEY]: Object.fromEntries([...others, [origin, [...builds]]]) });
    }
};

async function heldBuilds(): Promise<Record<string, unknown>> {
    const held: unknown = (await browser.storage.session.get(BUILDS_KEY))[BUILDS_KEY];
    return held && typeof held === "object" && !Array.isArray(held) ? (held as Record<string, unknown>) : {};
}

const checker = createIntegrityChecker(undefined, sessionBuilds);

/** The verdict for a page of `origin`, judged against the build the page names. */
export const checkPage = (origin: string, files: Parameters<typeof checker.check>[1], build?: unknown) =>
    checker.check(origin, files, build);

/** The match pattern a page script is registered on for a server's origin.
 *  Without the port, which match patterns do not take; the worker checks the
 *  exact origin of every page that asks. */
export function originPattern(origin: string): string | null {
    try {
        const url = new URL(origin);
        if (url.protocol !== "https:" && url.protocol !== "http:") return null;
        return `${url.protocol}//${url.hostname}/*`;
    } catch {
        return null;
    }
}
