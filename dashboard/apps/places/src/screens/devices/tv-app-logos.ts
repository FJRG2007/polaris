/**
 * The logo each TV app's key wears instead of its name, by the slug a TV's
 * profile carries (`appSlug`), each on a tile it reads on in every theme.
 *
 * Files under `public/logos/tv-apps`, trademarks of their owners: Simple Icons
 * 16.40.0 (CC0), filled with the brand color it lists, for all but Prime Video,
 * Disney+ and Hulu, which are the svgl wordmarks. Settings is the system's own
 * screen, not a brand, and takes the icon set's gear.
 */

export interface TvAppLogo {
    /** The brand's own spelling, never translated. */
    readonly name: string;
    readonly src: string;
    readonly tile: "bg-white" | "bg-black";
}

function logo(file: string, name: string, tile: TvAppLogo["tile"] = "bg-white"): TvAppLogo {
    return { name, src: `/logos/tv-apps/${file}.svg`, tile };
}

const DISNEY = logo("disneyplus", "Disney+");
const HBO_MAX = logo("hbomax", "HBO Max");
const PARAMOUNT = logo("paramountplus", "Paramount+");
const TUBI = logo("tubi", "Tubi");
const PLEX = logo("plex", "Plex", "bg-black");
const SPOTIFY = logo("spotify", "Spotify", "bg-black");

/** Android TV's list, then what Roku calls its channels. */
const LOGOS: Readonly<Record<string, TvAppLogo>> = {
    youtube: logo("youtube", "YouTube"),
    netflix: logo("netflix", "Netflix", "bg-black"),
    prime_video: logo("primevideo", "Prime Video"),
    disney_plus: DISNEY,
    disney: DISNEY,
    spotify: SPOTIFY,
    spotify_music: SPOTIFY,
    plex: PLEX,
    plex_free_movies_tv: PLEX,
    apple_music: logo("applemusic", "Apple Music"),
    apple_tv: logo("appletv", "Apple TV"),
    crunchyroll: logo("crunchyroll", "Crunchyroll", "bg-black"),
    dazn: logo("dazn", "DAZN", "bg-black"),
    deezer: logo("deezer", "Deezer", "bg-black"),
    emby: logo("emby", "Emby", "bg-black"),
    hbo_max: HBO_MAX,
    max: HBO_MAX,
    hulu: logo("hulu", "Hulu", "bg-black"),
    jellyfin: logo("jellyfin", "Jellyfin", "bg-black"),
    kodi: logo("kodi", "Kodi", "bg-black"),
    mubi: logo("mubi", "MUBI"),
    pandora: logo("pandora", "Pandora"),
    paramount_plus: PARAMOUNT,
    paramount: PARAMOUNT,
    steam_link: logo("steam", "Steam Link"),
    the_roku_channel: logo("roku", "The Roku Channel"),
    tidal: logo("tidal", "TIDAL"),
    tiktok: logo("tiktok", "TikTok"),
    tubi: TUBI,
    tubi_free_movies_tv: TUBI,
    twitch: logo("twitch", "Twitch"),
    vimeo: logo("vimeo", "Vimeo", "bg-black"),
    youtube_kids: logo("youtubekids", "YouTube Kids"),
    youtube_music: logo("youtubemusic", "YouTube Music"),
    youtube_tv: logo("youtubetv", "YouTube TV")
};

export function tvAppLogo(slug: string): TvAppLogo | null {
    return Object.hasOwn(LOGOS, slug) ? LOGOS[slug]! : null;
}
