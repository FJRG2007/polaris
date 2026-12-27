/**
 * The wordmark each TV app's key wears instead of its name, by the slug a TV's
 * profile carries (`appSlug`), drawn straight on the key: no tile behind it.
 *
 * Files under `public/logos/tv-apps`, trademarks of their owners. Sources, each
 * unedited (PNGs only trimmed, resized and saved as WebP):
 *
 * svgl (https://svgl.app/library/<file>):
 * - youtube: youtube-wordmark-light.svg, youtube-wordmark-dark.svg
 * - netflix: netflix-wordmark.svg
 * - spotify: spotify_wordmark.svg
 * - applemusic: apple-music-wordmark-light.svg, apple-music-wordmark-dark.svg
 * - tidal: tidal_wordmark_light.svg, tidal_wordmark_dark.svg
 * - tiktok: tiktok-wordmark-light.svg, tiktok-wordmark-dark.svg
 * - youtubemusic: youtube_music_wordmark_light.svg, youtube_music_wordmark_dark.svg
 *
 * Wikimedia Commons (https://commons.wikimedia.org/wiki/File:<name>), public
 * domain as below the threshold of originality:
 * - primevideo: Prime_Video_logo_(2024).svg
 * - disneyplus: Disney+_2024.svg
 * - appletv: Apple_TV_logo.svg
 * - crunchyroll: Crunchyroll_2024.svg
 * - dazn: DAZN_logo.svg (the official mark is its own black box)
 * - deezer: Deezer_logo,_2023.svg
 * - hbomax: HBO_Max_May_2025_(Horizontal).svg
 * - hulu: Hulu_logo_(2018).svg
 * - mubi: Mubi_logo.svg
 * - pandora: Pandora_wordmark.svg
 * - paramountplus: Paramount+_logo.svg
 * - plex: Plex_logo_2022.svg, Plex_logo_2022_full-color-on-black.svg
 * - steam: Steam_2016_logo_black.svg
 * - tubi: Tubi_logo_2024.svg
 * - twitch: Twitch_logo_2019.svg
 * - vimeo: Vimeo_Logo.svg
 * - youtubekids: YouTube_Kids_2024.svg
 * - youtubetv: YouTube_TV_logo.svg
 *
 * Vendors' own repositories:
 * - jellyfin: jellyfin/jellyfin-ux branding/SVG/banner-light.svg and
 *   banner-dark.svg (CC BY-SA 4.0)
 * - emby: MediaBrowser/Emby.Resources images/Logos/logo.png and logowhite.png
 * - kodi: xbmc/xbmc media/vendor_logo.png
 *
 * Simple Icons 16.40.0 (CC0), whose Roku icon is the wordmark itself: roku.
 *
 * Settings is the system's own screen, not a brand, and takes the icon set's
 * gear.
 */

export interface TvAppLogo {
    /** The brand's own spelling, never translated. */
    readonly name: string;
    readonly src: string;
    /** The brand's variant for the dark themes, where `src` would not read on them. */
    readonly darkSrc?: string;
    /** Where the brand ships no file for a theme, its one-color version there. */
    readonly mono?: TvLogoMono;
    /** A square file with the wordmark across its middle: scaled to the key's width. */
    readonly square?: boolean;
}

export interface TvLogoMono {
    /** `light` turns the logo black on the light theme, `dark` white on the dark ones. */
    readonly theme: "light" | "dark";
    /** A leading mark that keeps its own colors, so only the letters turn. */
    readonly keep?: {
        /** How much of the width it takes, 0 to 1. */
        readonly part: number;
        /** The file's width over its height. */
        readonly ratio: number;
    };
}

function logo(file: string, name: string, extra?: Pick<TvAppLogo, "mono" | "square">): TvAppLogo {
    return { name, src: `/logos/tv-apps/${file}`, ...extra };
}

function themed(file: string, name: string, type = "svg"): TvAppLogo {
    return {
        name,
        src: `/logos/tv-apps/${file}.${type}`,
        darkSrc: `/logos/tv-apps/${file}-dark.${type}`
    };
}

const WHITE_ON_DARK = { mono: { theme: "dark" } } as const;
const BLACK_ON_LIGHT = { mono: { theme: "light" } } as const;

/** White letters on the dark themes, beside a mark that keeps its colors. */
function lettersOnDark(part: number, ratio: number): Pick<TvAppLogo, "mono"> {
    return { mono: { theme: "dark", keep: { part, ratio } } };
}

const DISNEY = logo("disneyplus.svg", "Disney+", WHITE_ON_DARK);
const HBO_MAX = logo("hbomax.svg", "HBO Max", WHITE_ON_DARK);
const PARAMOUNT = logo("paramountplus.svg", "Paramount+");
const TUBI = logo("tubi.svg", "Tubi", BLACK_ON_LIGHT);
const PLEX = themed("plex", "Plex");
const SPOTIFY = logo("spotify.svg", "Spotify", BLACK_ON_LIGHT);

/** Android TV's list, then what Roku calls its channels. */
const LOGOS: Readonly<Record<string, TvAppLogo>> = {
    youtube: themed("youtube", "YouTube"),
    netflix: logo("netflix.svg", "Netflix"),
    prime_video: logo("primevideo.svg", "Prime Video"),
    disney_plus: DISNEY,
    disney: DISNEY,
    spotify: SPOTIFY,
    spotify_music: SPOTIFY,
    plex: PLEX,
    plex_free_movies_tv: PLEX,
    apple_music: themed("applemusic", "Apple Music"),
    apple_tv: logo("appletv.svg", "Apple TV", WHITE_ON_DARK),
    crunchyroll: logo("crunchyroll.svg", "Crunchyroll", BLACK_ON_LIGHT),
    dazn: logo("dazn.svg", "DAZN"),
    deezer: logo("deezer.svg", "Deezer", lettersOnDark(0.32, 173 / 48)),
    emby: themed("emby", "Emby", "webp"),
    hbo_max: HBO_MAX,
    max: HBO_MAX,
    hulu: logo("hulu.svg", "Hulu", BLACK_ON_LIGHT),
    jellyfin: themed("jellyfin", "Jellyfin"),
    // Its one official file has white letters: it is the light theme that needs help.
    kodi: logo("kodi.webp", "Kodi", BLACK_ON_LIGHT),
    mubi: logo("mubi.svg", "MUBI", WHITE_ON_DARK),
    pandora: logo("pandora.svg", "Pandora", BLACK_ON_LIGHT),
    paramount_plus: PARAMOUNT,
    paramount: PARAMOUNT,
    steam_link: logo("steam.svg", "Steam Link", WHITE_ON_DARK),
    the_roku_channel: logo("roku.svg", "The Roku Channel", { ...WHITE_ON_DARK, square: true }),
    tidal: themed("tidal", "TIDAL"),
    tiktok: themed("tiktok", "TikTok"),
    tubi: TUBI,
    tubi_free_movies_tv: TUBI,
    twitch: logo("twitch.svg", "Twitch"),
    vimeo: logo("vimeo.svg", "Vimeo", BLACK_ON_LIGHT),
    youtube_kids: logo("youtubekids.svg", "YouTube Kids", lettersOnDark(0.227, 400 / 71)),
    youtube_music: themed("youtubemusic", "YouTube Music"),
    youtube_tv: logo("youtubetv.svg", "YouTube TV", lettersOnDark(0.277, 464.4 / 87))
};

export function tvAppLogo(slug: string): TvAppLogo | null {
    return Object.hasOwn(LOGOS, slug) ? LOGOS[slug]! : null;
}
