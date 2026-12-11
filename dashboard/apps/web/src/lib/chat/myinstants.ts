/**
 * MyInstants (https://www.myinstants.com) as a source for a soundboard sound:
 * what a link to it looks like, what a search asks, and what one result is.
 *
 * Pure, so the browser can tell a pasted link from a search as it is typed and
 * the server can check the very same thing again before it fetches anything.
 *
 * Only two shapes of address are ever accepted, both https on MyInstants' own
 * host: an instant's page (`/en/instant/<slug>/`) and a sound file
 * (`/media/sounds/<name>.mp3`). Everything the server fetches is rebuilt from
 * those, never taken from the browser as an address.
 */

import { z } from "zod";

/** Where every address is rebuilt on. */
export const MYINSTANTS_ORIGIN = "https://www.myinstants.com";

/** The hosts a link may name. Both serve the same site; the bare one redirects. */
const HOSTS = new Set(["www.myinstants.com", "myinstants.com"]);

/** The shortest search worth asking, and the longest kept. */
export const MYINSTANTS_QUERY_MIN = 2;
export const MYINSTANTS_QUERY_MAX = 64;
/** The last page asked: past it nobody is still looking. */
export const MYINSTANTS_PAGE_MAX = 20;
/** The longest title kept with an imported sound. */
export const MYINSTANTS_TITLE_MAX = 120;

/** An instant's slug: the name and, on newer ones, a number (`faaah-63455`). */
const SLUG = /^[a-z0-9][a-z0-9_-]{0,119}$/i;
/** `/instant/<slug>/`, with or without the language in front. */
const INSTANT_PATH = /^\/(?:[a-z]{2}(?:-[a-z]{2,4})?\/)?instant\/([^/]+)\/?$/i;
/** `/media/sounds/<name>.mp3`. */
const MEDIA_PATH = /^\/media\/sounds\/([A-Za-z0-9._~%()+-]{1,200}\.mp3)$/i;

export type MyInstantsLink =
    | { readonly kind: "instant"; readonly slug: string }
    | { readonly kind: "media"; readonly url: string };

export function isMyInstantsSlug(value: string): boolean {
    return SLUG.test(value);
}

/** The page of one instant, in the form every link to it is kept as. */
export function instantPageUrl(slug: string): string {
    return `${MYINSTANTS_ORIGIN}/en/instant/${slug.toLowerCase()}/`;
}

/** An address on MyInstants' own host, or null. `http` is read as `https`, and
 *  a port, a password or another host is refused. */
function onMyInstants(raw: string, base?: string): URL | null {
    const text = raw.trim();
    if (!text || text.length > 2048) return null;
    let url: URL;
    try {
        url = new URL(/^[a-z][a-z0-9+.-]*:/i.test(text) || base ? text : `https://${text}`, base);
    } catch {
        return null;
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    if (url.username || url.password || url.port) return null;
    if (!HOSTS.has(url.hostname.toLowerCase())) return null;
    return url;
}

/** A sound file's address, rebuilt on the canonical host, or null for anything
 *  that is not one. `base` resolves a path found in one of MyInstants' pages. */
export function myInstantsMediaUrl(raw: string, base?: string): string | null {
    const url = onMyInstants(raw, base);
    const name = url ? MEDIA_PATH.exec(url.pathname)?.[1] : undefined;
    return name ? `${MYINSTANTS_ORIGIN}/media/sounds/${name}` : null;
}

/**
 * What a pasted link points at: an instant's page or a sound file. Null for
 * anything else - another site, another page of this one, plain text.
 */
export function parseMyInstantsLink(raw: string): MyInstantsLink | null {
    const url = onMyInstants(raw);
    if (!url) return null;
    const media = myInstantsMediaUrl(url.href);
    if (media) return { kind: "media", url: media };
    const slug = INSTANT_PATH.exec(url.pathname)?.[1];
    if (slug && SLUG.test(slug)) return { kind: "instant", slug: slug.toLowerCase() };
    return null;
}

/** A link in the one form an imported sound keeps it in, or null. */
export function canonicalSourceUrl(raw: string): string | null {
    const link = parseMyInstantsLink(raw);
    if (!link) return null;
    return link.kind === "media" ? link.url : instantPageUrl(link.slug);
}

/** A title the way it is shown: one line, trimmed, cut to fit. */
export function cleanTitle(raw: string): string {
    return [...raw.replace(/\s+/g, " ").trim()].slice(0, MYINSTANTS_TITLE_MAX).join("");
}

/** A sound file's own name, for a link that came without a title. */
export function titleFromMediaUrl(url: string): string {
    const file = url.split("/").pop() ?? "";
    let bare = file.replace(/\.mp3$/i, "");
    try {
        bare = decodeURIComponent(bare);
    } catch {
        // A stray % is shown as it is.
    }
    return cleanTitle(bare.replace(/[_-]+/g, " "));
}

/** The search box's text, as it is asked: trimmed, one space between words. */
export function normalizeQuery(raw: string): string {
    return raw.trim().replace(/\s+/g, " ");
}

/**
 * Where a search or a file is asked from: a space's settings, to add a sound
 * to it, or a call's soundboard, to play one there. Exactly one of the two.
 */
const scopeFields = {
    spaceId: z.string().uuid().optional(),
    meetingId: z.string().uuid().optional()
};
const oneScope = (scope: { spaceId?: string; meetingId?: string }): boolean =>
    (scope.spaceId === undefined) !== (scope.meetingId === undefined);

export const myInstantsSearchSchema = z
    .object({
        ...scopeFields,
        // Empty is the popular list, which the picker shows before anything is
        // typed; otherwise at least two letters.
        q: z
            .string()
            .max(MYINSTANTS_QUERY_MAX * 4)
            .default("")
            .transform(normalizeQuery)
            .pipe(z.union([z.literal(""), z.string().min(MYINSTANTS_QUERY_MIN).max(MYINSTANTS_QUERY_MAX)])),
        page: z.coerce.number().int().min(1).max(MYINSTANTS_PAGE_MAX).default(1)
    })
    .refine(oneScope, { message: "scope" });

/** One result to preview or to pick: a search's, by its slug, or a pasted link. */
export const myInstantsPickSchema = z
    .object({
        ...scopeFields,
        slug: z.string().regex(SLUG).optional(),
        link: z.string().max(2048).optional()
    })
    .refine((pick) => (pick.slug === undefined) !== (pick.link === undefined), {
        message: "one"
    })
    .refine(oneScope, { message: "scope" })
    .refine((pick) => pick.link === undefined || parseMyInstantsLink(pick.link) !== null, {
        message: "link",
        path: ["link"]
    });

/** Where an imported sound came from, as the upload carries it. Absent for a
 *  file somebody chose themselves. */
export const soundSourceSchema = z.object({
    sourceUrl: z
        .string()
        .max(2048)
        .transform((value, context) => {
            const canonical = canonicalSourceUrl(value);
            if (!canonical) {
                context.addIssue({ code: "custom", message: "source" });
                return z.NEVER;
            }
            return canonical;
        }),
    sourceTitle: z
        .string()
        .max(MYINSTANTS_TITLE_MAX * 4)
        .transform(cleanTitle)
        .pipe(z.string().min(1))
});

export type SoundSource = z.infer<typeof soundSourceSchema>;

/** One result, as the panel draws it. The sound file's address stays on the
 *  server; the browser names a result by its slug. */
export interface MyInstantsResult {
    readonly slug: string;
    readonly name: string;
    readonly sourceUrl: string;
}

export interface MyInstantsPage {
    readonly results: readonly MyInstantsResult[];
    readonly hasMore: boolean;
}

/** Why a search or an import could not be had, as the panel says it. */
export type MyInstantsFailure =
    /** The API's allowance is used up. A pasted link still works. */
    | "quota"
    /** This server cannot reach the internet. */
    | "offline"
    /** MyInstants did not answer, or answered something unreadable. */
    | "unavailable"
    /** No such instant. */
    | "notFound"
    /** The file is larger than anything worth cutting a clip from. */
    | "tooLarge"
    /** The address answered with something that is not a sound. */
    | "notAudio"
    /** Too many searches from this account in a short time. */
    | "busy";

/** One row of the API's list or its detail answer. */
const apiInstantSchema = z.object({
    name: z.string(),
    slug: z.string(),
    sound: z.string()
});

/** A row of the API's answer as a result and the file behind it, or null for
 *  one that is not usable. */
export function instantFromApi(
    raw: unknown
): { readonly result: MyInstantsResult; readonly mediaUrl: string } | null {
    const parsed = apiInstantSchema.safeParse(raw);
    if (!parsed.success || !SLUG.test(parsed.data.slug)) return null;
    const mediaUrl = myInstantsMediaUrl(parsed.data.sound);
    const name = cleanTitle(parsed.data.name);
    if (!mediaUrl || !name) return null;
    const slug = parsed.data.slug.toLowerCase();
    return { result: { slug, name, sourceUrl: instantPageUrl(slug) }, mediaUrl };
}

export const apiListSchema = z.object({
    next: z.string().nullable().optional(),
    results: z.array(z.unknown()).max(200)
});
