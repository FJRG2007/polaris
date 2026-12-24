/**
 * A game's picture, as this server keeps it: fetched once from the store that
 * sells the game (`game-art-sources.ts`) - its icon when it has one, never a
 * banner - through the guarded fetch, decoded and redrawn as a 128px WebP,
 * stored, and served to every reader from here - so a store never learns who
 * looked, and nothing a computer sent is ever drawn.
 *
 * One fetch per game per server: a stored answer (a picture, or "the store has
 * none") is kept, and readers asking at once share the one fetch in flight.
 */

import { prisma } from "@polaris/db";
import { rateLimit } from "@/lib/rate-limit-service";
import { fetchImage, follow, readCapped } from "@/lib/safe-fetch";
import * as sources from "./game-art-sources";
import { isIco, largestIconPicture } from "./ico";
import { lookupByName, nameOfRef } from "./game-art-lookup";

/** The side of the square every picture is redrawn at. */
export const ART_SIDE = 128;

/** Anything this many pixels or more is not a game's box art. */
const MAX_ART_PIXELS = 40 * 1024 * 1024;

/** A picture is asked for again after this, in case the store changed it. */
const ART_FRESH_MS = 30 * 24 * 60 * 60_000;

/** A store that had nothing, or did not answer, is asked again after this. */
const MISSING_RETRY_MS = 24 * 60 * 60_000;

/**
 * Pictures this server fetches from the stores in a window, every reader and
 * game together - each up to two metadata requests and a few pictures. It
 * bounds the burst when kept pictures go stale at once (`ART_SINCE`): a game
 * past the limit keeps drawing its old picture until a later window.
 */
const FETCH_LIMIT = 30;
const FETCH_WINDOW_MS = 60_000;

/** The fetches in flight, so readers asking at once share one. */
const inFlight = new Map<string, Promise<Uint8Array | null | undefined>>();

/** A store's picture redrawn as the square every card draws, or null when it is not a picture.
 *  An icon or logo is fitted whole on a clear square; box art fills it. */
export async function redraw(
    bytes: Uint8Array,
    kind: sources.ArtKind = "boxart"
): Promise<Uint8Array | null> {
    try {
        const { default: sharp } = await import("sharp");
        let input: ReturnType<typeof sharp>;
        if (isIco(bytes)) {
            const icon = largestIconPicture(bytes);
            if (!icon) return null;
            input =
                icon.format === "png"
                    ? sharp(icon.bytes, { limitInputPixels: MAX_ART_PIXELS })
                    : sharp(icon.pixels, {
                          raw: { width: icon.width, height: icon.height, channels: 4 }
                      });
        } else {
            input = sharp(bytes, { limitInputPixels: MAX_ART_PIXELS }).rotate();
        }
        const fit =
            kind === "boxart"
                ? ({ fit: "cover", position: "attention" } as const)
                : ({ fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } } as const);
        return new Uint8Array(
            await input.resize(ART_SIDE, ART_SIDE, fit).webp({ quality: 85 }).toBuffer()
        );
    } catch {
        return null;
    }
}

/** A store's JSON answer through the guarded fetch, or undefined when it gave none. */
async function storeJson(address: string): Promise<unknown | undefined> {
    const response = await follow(
        new URL(address),
        "application/json, application/sparql-results+json",
        undefined,
        10_000
    );
    if (!response?.ok) {
        await response?.body?.cancel().catch(() => undefined);
        return undefined;
    }
    const raw = await readCapped(response, sources.MAX_METADATA_BYTES);
    if (!raw) return undefined;
    try {
        return JSON.parse(new TextDecoder().decode(raw)) as unknown;
    } catch {
        return undefined;
    }
}

/** What a store answered about a game: its best picture, and for Steam whether it is a game at all. */
interface StoreAnswer {
    readonly image: Uint8Array | null;
    readonly kind: sources.SteamAppKind | null;
}

/**
 * The best picture the store has for this game: every candidate its answers
 * name, the best kind first, the first that is a picture taken - and, from
 * Steam's PICS info, whether the app is a game or software (`steamAppKind`).
 * The image is null when the store answered and had none; the whole answer is
 * undefined when no answer came at all, so a kept picture is not replaced by
 * "none" because a store was briefly down.
 */
async function fromStore(ref: string): Promise<StoreAnswer | undefined> {
    const address = sources.metadataUrl(ref);
    if (!address) return { image: null, kind: null };
    const info = sources.steamInfoUrl(ref);
    const [body, infoBody] = await Promise.all([
        storeJson(address),
        info ? storeJson(info) : undefined
    ]);
    if (body === undefined && infoBody === undefined) return undefined;
    const kind = sources.steamAppKind(ref, infoBody);
    const own = [
        sources.steamInfoCandidates(ref, infoBody),
        sources.artCandidates(ref, body)
    ];
    // Box art alone is a thumbnail of the game, not the game: Wikidata's logo, when it has one, is taken first.
    const wikidata = sources.lacksIconOrLogo(own.flat()) ? sources.wikidataLogoUrl(ref) : null;
    const logoBody = wikidata ? await storeJson(wikidata).catch(() => undefined) : undefined;
    const candidates = sources.rankCandidates(
        ...own,
        logoBody === undefined ? [] : sources.wikidataLogoCandidates(logoBody)
    );
    for (const candidate of candidates) {
        const image = await fetchImage(candidate.url, sources.MAX_ART_BYTES).catch(() => null);
        const drawn = image ? await redraw(image.bytes, candidate.kind) : null;
        if (drawn) return { image: drawn, kind };
    }
    return { image: null, kind };
}

/** The answer to keep, or undefined when there is nothing to keep (no store answered, or the limit was reached). */
async function fetchAndKeep(ref: string): Promise<Uint8Array | null | undefined> {
    const allowed = await rateLimit("game-art-fetch", FETCH_LIMIT, FETCH_WINDOW_MS);
    if (!allowed.ok) return undefined;
    const answer = await fromStore(ref).catch(() => undefined);
    if (answer === undefined) return undefined;
    // A PICS answer that did not come keeps the kind an earlier one gave (undefined leaves the column).
    const row = {
        image: answer.image ? Buffer.from(answer.image) : null,
        kind: answer.kind ?? undefined,
        fetchedAt: new Date()
    };
    await prisma.gameArt
        .upsert({ where: { ref }, create: { ref, ...row }, update: row })
        .catch(() => undefined);
    return answer.image;
}

/**
 * The picture for this store id: the kept one, or fetched now when none is kept,
 * the kept answer is old, or it was chosen by an older rule (`ART_SINCE`). Null
 * when the store has none, or is not one asked.
 */
export async function gameArt(ref: string, now: Date = new Date()): Promise<Uint8Array | null> {
    if (!sources.resolvable(ref)) return null;
    const kept = await prisma.gameArt.findUnique({
        where: { ref },
        select: { image: true, kind: true, fetchedAt: true }
    });
    const current = kept ? kept.fetchedAt.getTime() >= sources.ART_SINCE.getTime() : false;
    const age = kept && current ? now.getTime() - kept.fetchedAt.getTime() : Infinity;
    // A Steam app kept before its kind was asked (or whose PICS info did not
    // answer) is asked again a day on, so software stops reading as "Playing".
    const unclassified = kept?.kind == null && sources.steamInfoUrl(ref) !== null;
    const freshFor = unclassified ? MISSING_RETRY_MS : ART_FRESH_MS;
    if (kept?.image && age < freshFor) return new Uint8Array(kept.image);
    if (kept && !kept.image && age < MISSING_RETRY_MS) return null;
    const running = inFlight.get(ref);
    const next = running ?? fetchAndKeep(ref).finally(() => inFlight.delete(ref));
    if (!running) inFlight.set(ref, next);
    const fresh = await next;
    // A store that did not answer, or a fetch held back by the limit, keeps the picture it last gave.
    if (fresh !== undefined) return fresh;
    return kept?.image ? new Uint8Array(kept.image) : null;
}

/**
 * The store id a reported game is drawn by, learning it for the program when
 * the computer said one, so the same game reported later by a desktop app that
 * does not know its store is drawn too. The first desktop app to say wins: a
 * later one cannot repaint a game everybody already sees.
 */
export async function artRefOfReport(
    key: string,
    reported: string | undefined
): Promise<string | null> {
    const [ref] = await artRefsOfReports([{ key, reported }]);
    return ref ?? null;
}

/** `artRefOfReport` for several programs at once, in one read and at most one write. */
export async function artRefsOfReports(
    reports: readonly { key: string; reported: string | undefined }[]
): Promise<(string | null)[]> {
    if (reports.length === 0) return [];
    const keys = [...new Set(reports.map((one) => one.key))];
    const rows = await prisma.gameArtKey
        .findMany({ where: { key: { in: keys } }, select: { key: true, ref: true } })
        .catch(() => []);
    const learned = new Map(rows.map((row) => [row.key, row.ref]));
    const toLearn = new Map<string, string>();
    for (const { key, reported } of reports) {
        if (reported && !learned.has(key) && !toLearn.has(key) && sources.resolvable(reported)) {
            toLearn.set(key, reported);
        }
    }
    if (toLearn.size > 0) {
        await prisma.gameArtKey
            .createMany({
                data: [...toLearn].map(([key, ref]) => ({ key, ref })),
                skipDuplicates: true
            })
            .catch(() => undefined);
    }
    return reports.map(({ key, reported }) => sources.artRefFor(key, reported, learned.get(key)));
}

/** A name found is asked again after this, in case the store renamed or delisted it. */
const NAME_FRESH_MS = 90 * 24 * 60 * 60_000;

/** A name no source had is asked again after this; one asked longer ago is forgotten. */
const NAME_MISSING_RETRY_MS = 7 * 24 * 60 * 60_000;
const NAME_MISSING_KEEP_MS = 30 * 24 * 60 * 60_000;

/**
 * Lookups this server makes in a window, every reader and game together. Each
 * is up to three requests; Wikidata allows a client a minute of query time a
 * minute and Steam's store search is unmetered but not unlimited, so a burst of
 * new names waits for the next window instead of being remembered as missing.
 */
const LOOKUP_LIMIT = 20;
const LOOKUP_WINDOW_MS = 60_000;

/** The lookups in flight, so readers of the same new game share one. */
const namesInFlight = new Map<string, Promise<string | null>>();

let lastSweep = 0;

/** Forget names nobody has had a store id for in a long time, at most once an hour. */
function sweepMissingNames(now: Date): void {
    if (now.getTime() - lastSweep < 60 * 60_000) return;
    lastSweep = now.getTime();
    void prisma.gameArtName
        .deleteMany({
            where: { ref: null, checkedAt: { lt: new Date(now.getTime() - NAME_MISSING_KEEP_MS) } }
        })
        .catch(() => undefined);
}

async function lookUpAndKeep(name: string, now: Date): Promise<string | null> {
    const allowed = await rateLimit("game-art-lookup", LOOKUP_LIMIT, LOOKUP_WINDOW_MS);
    if (!allowed.ok) return null;
    const found = await lookupByName(name, (url) => storeJson(url)).catch(() => undefined);
    // A source that did not answer is not a source that had nothing: nothing is kept.
    if (!found) return null;
    const row = { ref: found.ref, source: found.source, checkedAt: now };
    await prisma.gameArtName
        .upsert({ where: { name }, create: { name, ...row }, update: row })
        .catch(() => undefined);
    if (!found.ref) sweepMissingNames(now);
    return found.ref;
}

/**
 * The store id of the game this normalized name is, found once per server by
 * the keyless chain (`game-art-lookup.ts`) and kept - a miss too, so a game no
 * store sells is not looked up on every report. Null when none is known.
 */
export async function refForName(name: string, now: Date = new Date()): Promise<string | null> {
    const kept = await prisma.gameArtName
        .findUnique({ where: { name }, select: { ref: true, checkedAt: true } })
        .catch(() => null);
    const age = kept ? now.getTime() - kept.checkedAt.getTime() : Infinity;
    if (kept?.ref && age < NAME_FRESH_MS) return kept.ref;
    if (kept && !kept.ref && age < NAME_MISSING_RETRY_MS) return null;
    const running = namesInFlight.get(name);
    if (running) return running;
    const next = lookUpAndKeep(name, now).finally(() => namesInFlight.delete(name));
    namesInFlight.set(name, next);
    const fresh = await next;
    // A lookup that could not run keeps the id found last time.
    return fresh ?? kept?.ref ?? null;
}

/** The picture for what a card names: a store id, or a game's `name:` to look up first. */
export async function pictureFor(ref: string): Promise<Uint8Array | null> {
    const name = nameOfRef(ref);
    if (name === null) return gameArt(ref);
    const found = await refForName(name);
    return found ? gameArt(found) : null;
}

/** Start fetching a picture - and for a game known only by name, its lookup -
 *  before the first reader asks, so their card is not the one that waits. */
export function warmPicture(ref: string): void {
    void pictureFor(ref).catch(() => undefined);
}
