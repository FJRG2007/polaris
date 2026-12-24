import { cn } from "@polaris/ui";
import { Globe } from "lucide-react";
import { OpenAiMark } from "@/components/model-marks";
import type { ComponentType, SVGProps } from "react";
import * as brand from "@/components/brand-icons";
import * as marks from "@/components/service-marks";

/**
 * Each blockable service's own mark, beside its name wherever the Network filter
 * offers it. ChatGPT is OpenAI's and draws OpenAI's. A service whose official mark
 * could not be sourced (LinkedIn, Disney+, Prime Video, Xbox, Nintendo) draws the
 * plain globe rather than a look-alike.
 */
const MARKS: Readonly<Record<string, ComponentType<SVGProps<SVGSVGElement>>>> = {
    facebook: marks.FacebookMark,
    instagram: marks.InstagramMark,
    tiktok: marks.TikTokMark,
    snapchat: marks.SnapchatMark,
    twitter: marks.XMark,
    reddit: marks.RedditMark,
    pinterest: marks.PinterestMark,
    tumblr: marks.TumblrMark,
    bluesky: marks.BlueskyMark,
    whatsapp: marks.WhatsAppMark,
    telegram: marks.TelegramMark,
    discord: brand.DiscordMark,
    signal: marks.SignalMark,
    youtube: marks.YouTubeMark,
    netflix: marks.NetflixMark,
    twitch: marks.TwitchMark,
    hbomax: marks.HboMaxMark,
    spotify: brand.SpotifyMark,
    roblox: marks.RobloxMark,
    epic_games: brand.EpicGamesMark,
    steam: brand.SteamMark,
    playstation: marks.PlayStationMark,
    leagueoflegends: marks.LeagueOfLegendsMark,
    chatgpt: OpenAiMark,
    tinder: marks.TinderMark,
    onlyfans: marks.OnlyFansMark,
    cloudflare: brand.CloudflareMark
};

export function DnsServiceMark({ id, className = "size-4" }: { id: string; className?: string }) {
    // Minecraft's mark is the vendor's raster file, as everywhere else it is drawn.
    if (id === "minecraft")
        return (
            <img
                src="/logos/minecraft.webp"
                alt=""
                className={cn("shrink-0 object-contain", className)}
            />
        );
    const Mark = MARKS[id];
    return Mark ? (
        <Mark className={className} />
    ) : (
        <Globe className={cn(className, "text-muted-foreground")} />
    );
}
