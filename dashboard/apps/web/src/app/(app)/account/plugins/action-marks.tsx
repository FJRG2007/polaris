"use client";

/**
 * Each action category's mark: the official logo of the app it reaches
 * (Discord, OBS Studio, Streamlabs, from `brand-icons`), Polaris's own for its
 * calls and pages, and a plain icon for the rest. A brand's logo sits on a tile
 * of its own brand color, with white or black ink, whichever reads better on it
 * (the way Simple Icons shows them), so it reads on the light and the dark theme
 * alike.
 */

import type { ComponentType, SVGProps } from "react";
import { AppLogo, cn, PolarisStar } from "@polaris/ui";
import type { ActionCategoryId } from "./action-catalog";
import { CircleHelp, Monitor, Music, Puzzle, Zap } from "lucide-react";
import { DiscordMark, ObsStudioMark, StreamlabsMark } from "@/components/brand-icons";

/** The brand colors, as Simple Icons 16.39.0 lists them. */
export const BRAND_TILES = {
    discord: "#5865F2",
    obs: "#302E31",
    streamlabs: "#80F5D2"
} as const;

function luminance(hex: string): number {
    const channels = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255);
    const [r, g, b] = channels.map((value) => (value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4)) as [number, number, number];
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The WCAG contrast ratio of two colors. */
export function contrastRatio(a: string, b: string): number {
    const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x) as [number, number];
    return (light + 0.05) / (dark + 0.05);
}

/** White or black, whichever reads better on `hex`. */
export function inkOn(hex: string): "#FFFFFF" | "#000000" {
    return contrastRatio(hex, "#FFFFFF") >= contrastRatio(hex, "#000000") ? "#FFFFFF" : "#000000";
}

function BrandTile({ mark: Mark, color, className }: { mark: ComponentType<SVGProps<SVGSVGElement>>; color: string; className?: string }) {
    return (
        <span aria-hidden className={cn("flex size-4 shrink-0 items-center justify-center rounded-[4px]", className)} style={{ backgroundColor: color, color: inkOn(color) }}>
            <Mark className="size-3" />
        </span>
    );
}

/** The mark drawn beside a category's name. */
export function ActionCategoryMark({ id }: { id: ActionCategoryId }) {
    switch (id) {
        case "calls":
            return <AppLogo appId="chat" size={16} fallback={<PolarisStar className="size-4 shrink-0 text-primary" />} />;
        case "pages":
            return <PolarisStar className="size-4 shrink-0 text-primary" />;
        case "discord":
            return <BrandTile mark={DiscordMark} color={BRAND_TILES.discord} />;
        case "stream":
            return (
                <span aria-hidden className="flex shrink-0 items-center gap-0.5">
                    <BrandTile mark={ObsStudioMark} color={BRAND_TILES.obs} />
                    <BrandTile mark={StreamlabsMark} color={BRAND_TILES.streamlabs} />
                </span>
            );
        case "media":
            return <Music aria-hidden className="size-4 shrink-0 text-muted-foreground" />;
        case "device":
            return <Puzzle aria-hidden className="size-4 shrink-0 text-muted-foreground" />;
        case "custom":
            return <Zap aria-hidden className="size-4 shrink-0 text-muted-foreground" />;
        case "system":
            return <Monitor aria-hidden className="size-4 shrink-0 text-muted-foreground" />;
        case "missing":
            return <CircleHelp aria-hidden className="size-4 shrink-0 text-muted-foreground" />;
    }
}
