import { prisma } from "@polaris/db";

/**
 * How far around a logged request the tracker's own view of the same load can land.
 * The beat leaves the page a moment after the document arrives, and is stamped when
 * it reaches the server, so it trails the logged request by seconds, not minutes.
 */
const BEFORE_MS = 5_000;
const AFTER_MS = 60_000;

/**
 * Whether a page load the edge logged is one the tracker has already counted.
 *
 * A site with the script on it is seen twice for every full page load: once in the
 * edge's access log, once by the script's beat. The log is folded in on a 30 second
 * tick, so by the time a logged load is read the beat for it is almost always
 * stored - and the beat is the better record, with the screen, the time zone and
 * the title. So the logged one stands down when the same visit already holds a view
 * of the same page within a minute of it. A site without the script never has such
 * a view, and keeps every logged load.
 */
export async function trackerCountedLoad(input: {
    readonly sessionId: string;
    readonly path: string;
    readonly at: number;
}): Promise<boolean> {
    const seen = await prisma.analyticsEvent.findFirst({
        where: {
            sessionId: input.sessionId,
            kind: "pageview",
            path: input.path,
            at: { gte: new Date(input.at - BEFORE_MS), lte: new Date(input.at + AFTER_MS) }
        },
        select: { id: true }
    });
    return seen !== null;
}
