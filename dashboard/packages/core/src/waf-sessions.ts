/**
 * How a visitor goes on behaving after they got in: whether they move around the site the
 * way a browser with somebody in front of it does.
 *
 * A check at the door is passed once, and what follows can still be a program going
 * through every page. Two things give one away without reading anything it sends: pages
 * asked for one after another with none of the files, images or calls a page brings with
 * it, and pages asked for to the beat of a clock.
 *
 * Neither is proof - a browser with everything cached can look like the first - so all it
 * costs is another browser check, which a browser passes by itself. Kept in memory, a few
 * numbers per visitor, and forgotten.
 */

/** Pages in a row it takes to say anything. */
const PAGES = 15;
/** How close together they have to be, in seconds. */
const WITHIN = 5 * 60;
/** How long a judged visitor needs a check passed since, and is not judged again. */
const HOLDS = 30 * 60;
/** Seconds between two pages from which a beat can be told, times being whole seconds. */
const BEAT_FROM = 3;
/** How much gaps may vary, over their average, and still be a clock's. */
const BEAT_VARIES = 0.1;

export interface SessionWatch {
    /**
     * Note one request. For a page from a visitor judged a program, the moment (unix
     * seconds) since which a passed check counts; null for everything else.
     */
    look(who: string, page: boolean, now: number): number | null;
}

interface Visit {
    /** When the last pages were asked for, oldest first. */
    pages: number[];
    /** Whether anything but a page came since the oldest of them. */
    lived: boolean;
    judged: number | null;
}

/** Whether a request is for a page to show, rather than for something a page uses. */
export function isPageRequest(request: {
    readonly method?: string | null;
    readonly accept?: string | null;
    /** `Sec-Fetch-Dest`, which every current browser sends. */
    readonly destination?: string | null;
}): boolean {
    if ((request.method ?? "GET").toUpperCase() !== "GET") return false;
    if (request.destination) return request.destination === "document";
    return (request.accept ?? "").includes("text/html");
}

function keepsTime(pages: readonly number[]): boolean {
    const gaps = pages.slice(1).map((at, index) => at - pages[index]!);
    const mean = gaps.reduce((sum, gap) => sum + gap, 0) / gaps.length;
    if (mean < BEAT_FROM) return false;
    const spread = Math.sqrt(gaps.reduce((sum, gap) => sum + (gap - mean) ** 2, 0) / gaps.length);
    return spread / mean < BEAT_VARIES;
}

/** Bounded like the rate counter: past `max` visitors the one unseen for longest goes. */
export function createSessionWatch(max = 50_000): SessionWatch {
    const seen = new Map<string, Visit>();
    return {
        look(who, page, now) {
            const visit = seen.get(who) ?? { pages: [], lived: false, judged: null };
            seen.delete(who);
            if (seen.size >= max) {
                const oldest = seen.keys().next();
                if (!oldest.done) seen.delete(oldest.value);
            }
            seen.set(who, visit);

            if (visit.judged !== null) {
                if (now - visit.judged < HOLDS) return page ? visit.judged : null;
                visit.judged = null;
                visit.pages = [];
                visit.lived = false;
            }
            if (!page) {
                visit.lived = true;
                return null;
            }
            if (visit.pages.length > 0 && now - visit.pages.at(-1)! > WITHIN) {
                visit.pages = [];
                visit.lived = false;
            }
            visit.pages.push(now);
            if (visit.pages.length < PAGES) return null;
            const close = now - visit.pages[0]! <= WITHIN;
            if (close && (!visit.lived || keepsTime(visit.pages))) {
                visit.judged = now;
                visit.pages = [];
                return now;
            }
            // Start over halfway, so one image early in a long visit does not vouch for it all.
            if (visit.lived) {
                visit.pages = visit.pages.slice(-Math.floor(PAGES / 2));
                visit.lived = false;
            } else visit.pages.shift();
            return null;
        }
    };
}
