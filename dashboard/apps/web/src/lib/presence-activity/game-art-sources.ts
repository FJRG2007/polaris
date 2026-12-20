/**
 * Where a game's picture comes from: the store that sells it, asked by this
 * server by the store's own id. Pure, so the addresses and the reading of each
 * store's answer are tested without a network.
 *
 * The rule, the one Discord keeps with its own registry: a picture beside
 * somebody's name is one a store published for that game, never one a computer
 * sent. A computer says only which game it is (`gameStoreRefSchema`).
 *
 * What is taken, in this order, the way Discord draws an activity: the game's
 * own square icon, then its logo, then its box art (`ART_KINDS`) - never a
 * header, banner or screenshot, which are wide pictures cropped to a square and
 * read as a thumbnail of the game rather than the game.
 *
 * The stores asked, and the ones that are not:
 *
 * - **Steam** - the client icon first: the `.ico` Steam puts on a game's desktop
 *   shortcut (up to 256px), named by `common.clienticon` in the app's PICS info,
 *   which `api.steamcmd.net` serves without a key. Then Steam's own
 *   `IStoreBrowseService/GetItems`, also keyless: its `community_icon` (the same
 *   icon at 32px). Then the library logo the PICS info names, then the library
 *   capsule (600x900 box art). One call per game
 *   per server keeps far inside the Steam Web API terms' 100,000 calls a day,
 *   and the pictures are shown only to identify the game being played.
 * - **GOG** - `api.gog.com/products/<id>`, public and unauthenticated, whose
 *   `images.icon` is the 128px square GOG Galaxy draws.
 * - **Microsoft Store** - `displaycatalog.mp.microsoft.com/v7.0/products`, the
 *   catalog Windows' own Store client reads, answered without a key: its square
 *   `Logo` (the app icon the Store and Start draw), then its largest square
 *   `Tile`, then the box art. A desktop app never reports this id (an AUMID is
 *   not a product id): it is found by the game's name (`game-art-lookup.ts`),
 *   which is how Fortnite, Valorant, League of Legends and Roblox get theirs.
 * - **Wikidata logo** - when a store has only box art for a game, Wikidata's
 *   icon (P2910) and logo (P154) for the item carrying that store id are taken
 *   instead, as the 256px raster Commons redirects to (`wikidataLogoUrl`).
 * - **Epic, Ubisoft, packaged apps** - not asked by their own id. Epic's catalog
 *   has no public, documented endpoint (its store's GraphQL is undocumented and
 *   needs a session), Ubisoft publishes none, and a packaged app's AUMID is not a
 *   Microsoft Store product id. Their games are looked up by name instead.
 *
 * Research and sources: docs/game-art-sources.md.
 */

import * as core from "@polaris/core";

/** A store's answer is a few KB; anything past this is not one. */
export const MAX_METADATA_BYTES = 512 * 1024;

/** The longest a picture from a store may be before it is refused. */
export const MAX_ART_BYTES = 4 * 1024 * 1024;

/**
 * Programs whose Steam id is known here, so a game is drawn even when the
 * computer reporting it says no store id - an older desktop app, or the game
 * installed from a store that has no public catalog (Rocket League from Epic).
 * Every id was read from Steam's own `appdetails`/`storesearch` answer for that
 * title; a program missing here is one that Steam does not sell.
 */
export const CURATED_ART: Readonly<Record<string, string>> = {
    "among us.exe": "steam:945360",
    "r5apex.exe": "steam:1172470",
    "shootergame.exe": "steam:346110",
    "bg3.exe": "steam:1086940",
    "bg3_dx11.exe": "steam:1086940",
    "celeste.exe": "steam:504230",
    "cs2.exe": "steam:730",
    cs2: "steam:730",
    "cyberpunk2077.exe": "steam:1091500",
    "deadbydaylight-win64-shipping.exe": "steam:381210",
    "dota2.exe": "steam:570",
    dota2: "steam:570",
    "eldenring.exe": "steam:1245620",
    "factorio.exe": "steam:427520",
    factorio: "steam:427520",
    "gta5.exe": "steam:271590",
    "gta5_enhanced.exe": "steam:3240220",
    "helldivers2.exe": "steam:553850",
    "hollow_knight.exe": "steam:367520",
    "lethal company.exe": "steam:1966720",
    "overwatch.exe": "steam:2357570",
    "palworld-win64-shipping.exe": "steam:1623730",
    "tslgame.exe": "steam:578080",
    "rainbowsix.exe": "steam:359550",
    "rocketleague.exe": "steam:252950",
    "rustclient.exe": "steam:252490",
    "sotgame.exe": "steam:1172620",
    "terraria.exe": "steam:105600",
    "ts4_x64.exe": "steam:1222670",
    "valheim.exe": "steam:892970"
};

/** The store id a game's picture is looked up by: the curated one first, then
 *  what the reporting computer said, then what an earlier report taught. */
export function artRefFor(
    key: string,
    reported: string | null | undefined,
    learned: string | null | undefined
): string | null {
    for (const ref of [CURATED_ART[key], reported, learned]) {
        if (ref && resolvable(ref)) return ref;
    }
    return null;
}

/** A Microsoft Store product id, which only this server ever writes (found by name). */
const MSSTORE_REF = /^msstore:[0-9A-Z]{12}$/;

/** Whether this is a store id a picture is kept under: one a computer may
 *  report (`core.GAME_STORE_REF`), or a Microsoft Store product this server found. */
export function isArtRef(ref: string): boolean {
    return core.GAME_STORE_REF.test(ref) || MSSTORE_REF.test(ref);
}

/** Whether a store is one this server asks for pictures. */
export function resolvable(ref: string): boolean {
    if (!isArtRef(ref)) return false;
    const store = core.gameStoreOf(ref);
    return store === "steam" || store === "gog" || store === "msstore";
}

/** What a picture of a game is, best first: what `rankCandidates` sorts by. */
export const ART_KINDS = ["icon", "logo", "boxart"] as const;

export type ArtKind = (typeof ART_KINDS)[number];

/** A picture a store published for a game, and what kind of picture it is. */
export interface ArtCandidate {
    readonly url: string;
    readonly kind: ArtKind;
}

function idOf(ref: string): string {
    return ref.slice(ref.indexOf(":") + 1);
}

/** The address of the store's metadata for this game, or null for a store not asked. */
export function metadataUrl(ref: string): string | null {
    if (!resolvable(ref)) return null;
    const id = idOf(ref);
    if (core.gameStoreOf(ref) === "steam") {
        const input = {
            ids: [{ appid: Number(id) }],
            context: { language: "english", country_code: "US" },
            data_request: { include_assets: true }
        };
        return `https://api.steampowered.com/IStoreBrowseService/GetItems/v1/?input_json=${encodeURIComponent(JSON.stringify(input))}`;
    }
    if (core.gameStoreOf(ref) === "gog") return `https://api.gog.com/products/${id}`;
    if (core.gameStoreOf(ref) === "msstore") return `https://displaycatalog.mp.microsoft.com/v7.0/products?bigIds=${id}&market=US&languages=en-US`;
    return null;
}

/**
 * The address of a Steam app's PICS info - where its client icon and library
 * logo are named, which the store's own answer leaves out - or null for any
 * other store. Asked beside `metadataUrl`, never instead of it: a game whose
 * PICS info does not answer still gets Steam's own icon.
 */
export function steamInfoUrl(ref: string): string | null {
    if (!resolvable(ref) || core.gameStoreOf(ref) !== "steam") return null;
    return `https://api.steamcmd.net/v1/info/${idOf(ref)}`;
}

/** Only these hosts are fetched a picture from, whatever a store's answer names. */
const ART_HOSTS = [/^shared\.(?:akamai|cloudflare)\.steamstatic\.com$/, /^cdn\.(?:akamai|cloudflare)\.steamstatic\.com$/, /^images-\d\.gog-statics\.com$/, /^store-images\.s-microsoft\.com$/];

function artAddress(raw: string): string | null {
    let url: URL;
    try {
        url = new URL(raw.startsWith("//") ? `https:${raw}` : raw);
    } catch {
        return null;
    }
    if (url.protocol !== "https:" || url.username || url.password) return null;
    return ART_HOSTS.some((host) => host.test(url.hostname)) ? url.href : null;
}

const FILE = /^[A-Za-z0-9_./-]{1,200}\.(?:jpg|png)$/;

/** A Steam icon's name: the SHA-1 of the file, as PICS and the store write it. */
const STEAM_ICON_HASH = /^[0-9a-f]{40}$/;

function steamFile(file: unknown): file is string {
    return typeof file === "string" && FILE.test(file) && !file.includes("..");
}

/** A Steam app's community icon (`jpg`) or client icon (`ico`), by its hash. */
function steamIcon(id: string, hash: unknown, extension: "jpg" | "ico"): string | null {
    if (typeof hash !== "string" || !STEAM_ICON_HASH.test(hash)) return null;
    return artAddress(`https://shared.akamai.steamstatic.com/community_assets/images/apps/${id}/${hash}.${extension}`);
}

function steamCandidates(id: string, body: unknown): ArtCandidate[] {
    const item = (body as { response?: { store_items?: unknown[]; }; }).response?.store_items?.[0];
    const assets = (item as { assets?: Record<string, unknown>; } | undefined)?.assets;
    if (!assets) return [];
    const found: ArtCandidate[] = [];
    const icon = steamIcon(id, assets.community_icon, "jpg");
    if (icon) found.push({ url: icon, kind: "icon" });
    const format = assets.asset_url_format;
    if (typeof format !== "string" || !format.includes("${FILENAME}")) return found;
    // The header is a banner: never taken, however little else there is.
    for (const name of ["library_capsule", "library_capsule_2x"]) {
        const file = assets[name];
        if (!steamFile(file)) continue;
        const path = format.replace("${FILENAME}", file);
        if (!path.startsWith(`steam/apps/${id}/`)) break;
        const url = artAddress(`https://shared.akamai.steamstatic.com/store_item_assets/${path}`);
        if (url) found.push({ url, kind: "boxart" });
        break;
    }
    return found;
}

/** The client icon and library logo a Steam app's PICS info names. */
export function steamInfoCandidates(ref: string, body: unknown): ArtCandidate[] {
    if (!body || typeof body !== "object" || core.gameStoreOf(ref) !== "steam") return [];
    const id = idOf(ref);
    const common = (body as { data?: Record<string, { common?: Record<string, unknown>; } | undefined>; }).data?.[id]?.common;
    if (!common || typeof common !== "object") return [];
    const found: ArtCandidate[] = [];
    const icon = steamIcon(id, common.clienticon, "ico");
    if (icon) found.push({ url: icon, kind: "icon" });
    const logo = (common.library_assets_full as { library_logo?: { image?: { english?: unknown; }; }; } | undefined)?.library_logo?.image?.english;
    const logoUrl = steamFile(logo) ? artAddress(`https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/${id}/${logo}`) : null;
    if (logoUrl) found.push({ url: logoUrl, kind: "logo" });
    return found;
}

type MsImage = { ImagePurpose: string; Width?: number; Height?: number; Uri: string; };

/** Which of the catalog's pictures are taken, best first. A logo or tile under
 *  150px is too small to redraw at 128px; anything else (hero art, screenshots,
 *  wide tiles) is a wide picture. */
const MS_WANTED: readonly { purpose: string; kind: ArtKind; squareOnly: boolean; }[] = [
    // The app icon the Store and Start draw - Roblox's mark, not its key art.
    { purpose: "Logo", kind: "icon", squareOnly: true },
    { purpose: "Tile", kind: "icon", squareOnly: true },
    { purpose: "BoxArt", kind: "boxart", squareOnly: false },
    { purpose: "Poster", kind: "boxart", squareOnly: false }
];

function msCandidates(body: unknown): ArtCandidate[] {
    const product = (body as { Products?: { LocalizedProperties?: { Images?: unknown[]; }[]; }[]; }).Products?.[0];
    const images = (product?.LocalizedProperties?.[0]?.Images ?? []).filter(
        (image): image is MsImage =>
            !!image && typeof image === "object" && typeof (image as { Uri?: unknown; }).Uri === "string"
    );
    const found: ArtCandidate[] = [];
    for (const { purpose, kind, squareOnly } of MS_WANTED) {
        const best = images
            .filter((image) => image.ImagePurpose === purpose)
            .filter((image) => !squareOnly || ((image.Width ?? 0) >= 150 && (image.Height === undefined || image.Height === image.Width)))
            .sort((a, b) => (b.Width ?? 0) - (a.Width ?? 0))[0];
        const address = best ? artAddress(best.Uri) : null;
        if (!address) continue;
        // The catalog's image host scales on request: the 2160px box art
        // would be a megabyte to redraw at 128px.
        const scaled = new URL(address);
        scaled.searchParams.set("w", "256");
        scaled.searchParams.set("h", "256");
        found.push({ url: scaled.href, kind });
    }
    return found;
}

/** The pictures in a store's metadata answer, best first; empty when it has none. */
export function artCandidates(ref: string, body: unknown): ArtCandidate[] {
    if (!body || typeof body !== "object") return [];
    const store = core.gameStoreOf(ref);
    if (store === "steam") return steamCandidates(idOf(ref), body);
    if (store === "gog") {
        const icon = (body as { images?: { icon?: unknown; }; }).images?.icon;
        const url = typeof icon === "string" ? artAddress(icon) : null;
        return url ? [{ url, kind: "icon" }] : [];
    }
    if (store === "msstore") return msCandidates(body);
    return [];
}

/** The Wikidata property each store's id is kept under (`P1733` Steam, `P2725` GOG, `P5885` Microsoft Store). */
const WIKIDATA_ID_PROPERTY = { steam: "P1733", gog: "P2725", msstore: "P5885" } as const;

/**
 * The address of the Wikidata query that finds a game's own logo (P154) and
 * icon (P2910) by the store id already known, or null for a store not asked.
 * Asked only when the store's own answer has no icon or logo - box art alone
 * reads as a thumbnail of the game, not the game. The id is a store id that
 * passed `resolvable` (digits, or 12 letters and digits), so it cannot break out
 * of the string it is placed in.
 */
export function wikidataLogoUrl(ref: string): string | null {
    if (!resolvable(ref)) return null;
    const store = core.gameStoreOf(ref);
    if (store !== "steam" && store !== "gog" && store !== "msstore") return null;
    const id = idOf(ref);
    if (!/^[0-9A-Za-z]{1,12}$/.test(id)) return null;
    const query = `SELECT ?item ?logo ?icon WHERE {
?item wdt:${WIKIDATA_ID_PROPERTY[store]} "${id}" .
?item wdt:P31 wd:Q7889 .
OPTIONAL { ?item wdt:P154 ?logo } OPTIONAL { ?item wdt:P2910 ?icon }
}`;
    return `https://query.wikidata.org/sparql?format=json&query=${encodeURIComponent(query)}`;
}

/** A file on Wikimedia Commons as Wikidata writes it: `Special:FilePath/<name>`, the name percent-encoded. */
const COMMONS_FILE = /^[A-Za-z0-9%_.,()'!~-]{1,200}\.(?:svg|png|jpe?g|webp)$/i;

/** A Commons file Wikidata names, as the address of a 256px raster of it (Commons redirects to the PNG thumbnail), or null. */
function commonsRaster(value: unknown): string | null {
    if (typeof value !== "string") return null;
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        return null;
    }
    const prefix = "/wiki/Special:FilePath/";
    if (url.hostname !== "commons.wikimedia.org" || !url.pathname.startsWith(prefix)) return null;
    const file = url.pathname.slice(prefix.length);
    if (!COMMONS_FILE.test(file) || /%2f/i.test(file) || file.includes("..")) return null;
    return `https://commons.wikimedia.org${prefix}${file}?width=256`;
}

/**
 * The icon and logo Wikidata holds for the one game with this store id, as
 * candidates. Two games sharing an id is ambiguous and gives none, as in
 * `game-art-lookup.ts`; of several files on one item the first by name is taken.
 */
export function wikidataLogoCandidates(body: unknown): ArtCandidate[] {
    const rows = (body as { results?: { bindings?: unknown[]; }; } | null)?.results?.bindings;
    if (!Array.isArray(rows)) return [];
    const items = new Set<string>();
    const logos = new Set<string>();
    const icons = new Set<string>();
    for (const row of rows) {
        const value = (key: string): unknown => (row as Record<string, { value?: unknown; } | undefined> | null)?.[key]?.value;
        const item = value("item");
        if (typeof item !== "string" || !/^http:\/\/www\.wikidata\.org\/entity\/Q\d+$/.test(item)) continue;
        items.add(item);
        const logo = commonsRaster(value("logo"));
        if (logo) logos.add(logo);
        const icon = commonsRaster(value("icon"));
        if (icon) icons.add(icon);
    }
    if (items.size !== 1) return [];
    const found: ArtCandidate[] = [];
    const icon = [...icons].sort()[0];
    if (icon) found.push({ url: icon, kind: "icon" });
    const logo = [...logos].sort()[0];
    if (logo) found.push({ url: logo, kind: "logo" });
    return found;
}

/** Whether none of these is a game's own icon or logo - only box art, or nothing. */
export function lacksIconOrLogo(candidates: readonly ArtCandidate[]): boolean {
    return !candidates.some((candidate) => candidate.kind !== "boxart");
}

/** Every candidate from every answer, best kind first, the order given kept within a kind. */
export function rankCandidates(...lists: ArtCandidate[][]): ArtCandidate[] {
    const seen = new Set<string>();
    const all = lists.flat().filter((candidate) => {
        if (seen.has(candidate.url)) return false;
        seen.add(candidate.url);
        return true;
    });
    return all.sort((a, b) => ART_KINDS.indexOf(a.kind) - ART_KINDS.indexOf(b.kind));
}

/** The best picture's address in a store's metadata answer, or null when it has none. */
export function artUrlFrom(ref: string, body: unknown): string | null {
    return artCandidates(ref, body)[0]?.url ?? null;
}

/**
 * Bumped when the rule for which picture is taken changes: the address a
 * reader's browser asks carries it, so a picture it kept under the old rule is
 * not drawn again, and every picture this server kept from before `ART_SINCE`
 * is fetched again (`game-art.ts`).
 */
export const ART_VERSION = 3;

/** Pictures kept from before this were chosen by an older rule (box art and headers). */
export const ART_SINCE = new Date("2026-12-20T10:00:00.000Z");
/** Where a reader's browser asks this server for a game's picture. */
export function artRoute(ref: string): string {
    return `/api/activity/game-art/${encodeURIComponent(ref)}?v=${ART_VERSION}`;
}

const ART_ROUTE_PREFIX = "/api/activity/game-art/";

/** The store id an `artRoute` address names, or null for any other address. */
export function refOfArtRoute(url: string | null | undefined): string | null {
    if (!url?.startsWith(ART_ROUTE_PREFIX)) return null;
    const encoded = url.slice(ART_ROUTE_PREFIX.length).split("?")[0] ?? "";
    try {
        const ref = decodeURIComponent(encoded);
        return isArtRef(ref) ? ref : null;
    } catch {
        return null;
    }
}

/** Whether a running Steam app is a game, or software that only lives in the library. */
export type SteamAppKind = "game" | "app";

/**
 * Well-known Steam software, named here so it reads as "Using" even before
 * Steam has been asked, or when it cannot be. Every one of these is listed as
 * an Application or a Tool in its PICS info.
 */
export const STEAM_SOFTWARE: ReadonlySet<string> = new Set([
    "steam:431960", // Wallpaper Engine
    "steam:250820", // SteamVR
    "steam:1905180", // OBS Studio
    "steam:629520", // Soundpad
    "steam:365670", // Blender
    "steam:431730", // Aseprite
    "steam:1096900" // RPG Maker MZ
]);

/** PICS types that are not something one plays. */
const SOFTWARE_TYPES = new Set(["application", "tool"]);

/**
 * What a Steam app's PICS info says it is: `app` for an Application or a Tool
 * (Wallpaper Engine, SteamVR, a dedicated server), `game` for anything else it
 * names (Game, Demo, Mod), and null when the answer does not name a type - so
 * the caller can ask again later instead of keeping a guess.
 */
export function steamAppKind(ref: string, body: unknown): SteamAppKind | null {
    if (STEAM_SOFTWARE.has(ref)) return "app";
    if (!body || typeof body !== "object" || core.gameStoreOf(ref) !== "steam") return null;
    const info = body as { data?: Record<string, { common?: { type?: unknown } } | undefined> };
    const type = info.data?.[idOf(ref)]?.common?.type;
    if (typeof type !== "string" || !type.trim()) return null;
    return SOFTWARE_TYPES.has(type.trim().toLowerCase()) ? "app" : "game";
}

/** What a reported activity is, from the kept classification: a game unless known to be software. */
export function activityKindOf(ref: string | null, kept: string | null | undefined): SteamAppKind {
    if (ref && STEAM_SOFTWARE.has(ref)) return "app";
    return kept === "app" ? "app" : "game";
}
