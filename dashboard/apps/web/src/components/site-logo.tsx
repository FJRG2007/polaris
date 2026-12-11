"use client";

/**
 * A website's mark, drawn wherever a screen names a site: a sender in Mail, a
 * saved login in the Vault, and anything after them that holds an address.
 *
 * One component so every list draws a site the same way, in three steps:
 *
 * - **A mark Polaris ships.** The vendor's own artwork, already in the bundle,
 *   right in both themes and needing no request at all.
 * - **The site's own icon, fetched by Polaris** (`/api/site-logo`). Never by the
 *   browser and never by an icon service: the site learns that a server asked,
 *   and nothing about the reader.
 * - **Letters**, on a color derived from the site, so the same site is the same
 *   square every time and two rows are told apart before either name is read.
 *   They are drawn first and the picture is laid over them once one has actually
 *   arrived, so a slow or missing logo is never a hole.
 *
 * A mark that cannot be seen is the quieter failure. Most sites publish a
 * near-black logo on transparency, drawn for their own white page: in the dark
 * theme that is a hole where a logo should be. So the mark is measured once it
 * has loaded and given a plate when it needs one (`mark-plate`). The
 * measurement costs one 16-pixel draw and is remembered for the session, so a
 * list full of one shop measures it once.
 *
 * Caching is the browser's: the route answers with a max-age and a
 * stale-while-revalidate window, so a list opened again draws the logo it had at
 * once and the browser checks for a new one behind it.
 */

import { cn } from "@polaris/ui";
import { useEffect, useState } from "react";
import { Avatar } from "@/components/avatar";
import { siteHost } from "@polaris/core/site-host";
import { coversWhole, markColor, plateFor } from "@/lib/site-logo/mark-plate";
import {
    CloudflareMark,
    DockerMark,
    GitHubMark,
    GoogleMark,
    NgrokMark
} from "@/components/brand-icons";

/** How big the mark is sampled at. A logo's color does not need more. */
const SAMPLE = 16;

/** What a picture turned out to be, by the address it came from. Held for the
 *  session: the answer cannot change while the picture behind it does not. */
interface Measured {
    /** The plate behind a mark that needs one, else null. */
    readonly plate: string | null;
    /** Whether it fills its square - a photograph rather than a logo. */
    readonly whole: boolean;
}

const NOTHING_MEASURED: Measured = { plate: null, whole: false };

const measured = new Map<string, Measured>();

/**
 * What is behind a mark, measured from the pixels the browser has already
 * decoded.
 *
 * Same-origin, because Polaris served it - so the canvas is readable rather than
 * tainted. Anything that goes wrong answers "no plate". A picture that fills its
 * square is never plated: a plate behind it only shows as a ring round its edge.
 */
function measure(image: HTMLImageElement): Measured {
    try {
        const canvas = document.createElement("canvas");
        canvas.width = SAMPLE;
        canvas.height = SAMPLE;
        const context = canvas.getContext("2d", { willReadFrequently: true });
        if (!context) return NOTHING_MEASURED;
        context.drawImage(image, 0, 0, SAMPLE, SAMPLE);
        const pixels = context.getImageData(0, 0, SAMPLE, SAMPLE).data;
        if (coversWhole(pixels)) return { plate: null, whole: true };
        return { plate: plateFor(markColor(pixels)), whole: false };
    } catch {
        return NOTHING_MEASURED;
    }
}

/**
 * A mark over letters: the letters at once, the picture over them once it has
 * loaded, measured so a logo that would vanish on this theme gets a plate.
 *
 * For a caller that already knows the picture's address - Mail asks its own
 * route, which tries the sender's own face before the site's.
 */
export function MarkFace({
    image,
    label,
    tint,
    size,
    square = false,
    lazy = false,
    className
}: {
    /** Where the picture is, or null for letters only. */
    image: string | null;
    /** What the letters are drawn from. */
    label: string;
    /** What the letters' color is derived from, so one site is one color. */
    tint: string;
    size: number;
    square?: boolean;
    /** Ask only once it scrolls near the screen, for long lists. */
    lazy?: boolean;
    className?: string;
}) {
    const key = image ?? "";
    const [seen, setSeen] = useState<Measured>(() => measured.get(key) ?? NOTHING_MEASURED);

    useEffect(() => {
        setSeen(measured.get(key) ?? NOTHING_MEASURED);
    }, [key]);

    const settle = (picture: HTMLImageElement): void => {
        const known = measured.get(key);
        if (known) {
            setSeen(known);
            return;
        }
        const found = measure(picture);
        measured.set(key, found);
        setSeen(found);
    };

    return (
        // Hidden from a screen reader: the name is beside it, and two letters
        // read out before every row are noise.
        <span aria-hidden className={cn("inline-flex shrink-0", className)}>
            <Avatar
                // Keyed by the picture so a row reused for another site does not
                // carry the last one's loaded state across.
                key={key}
                person={{ id: null, name: label, image }}
                size={size}
                square={square}
                status={false}
                tint={tint}
                // A logo is drawn whole; a photograph fills the shape.
                fit={seen.whole ? "cover" : "contain"}
                // A plate only under a mark that needs one.
                backdrop={seen.plate}
                onPicture={settle}
                lazy={lazy}
            />
        </span>
    );
}

/**
 * Brands Polaris already ships a mark for, recognized by host or by name.
 *
 * Deliberately short: these are the marks the dashboard ships for its own
 * screens, reused rather than starting a logo collection that would need a
 * license audit and a size budget. Everything else is fetched or lettered.
 */
const SHIPPED: readonly {
    readonly test: RegExp;
    readonly Mark: (props: { className?: string }) => React.ReactElement;
}[] = [
    { test: /(^|\.)github\.com$|^github$/i, Mark: GitHubMark },
    { test: /(^|\.)google\.com$|^google$/i, Mark: GoogleMark },
    { test: /(^|\.)cloudflare\.com$|^cloudflare$/i, Mark: CloudflareMark },
    { test: /(^|\.)docker\.com$|^docker$/i, Mark: DockerMark },
    { test: /(^|\.)ngrok\.com$|^ngrok$/i, Mark: NgrokMark }
];

/** Where Polaris serves a site's logo from, or null when what was given names
 *  no public site - a LAN host, an address, an app id - and nothing should be
 *  asked for at all. */
export function siteLogoUrl(site: string): string | null {
    const host = siteHost(site);
    return host ? `/api/site-logo/${encodeURIComponent(host)}` : null;
}

/** Two letters for a site: from its name when it has one, else its host. */
function siteLetters(label: string, host: string | null): string {
    return label.trim() || host || "?";
}

/**
 * A site's logo, by whatever names it: a URL, a host or an email address.
 *
 * `fetch` off draws the shipped mark or the letters and asks for nothing - for a
 * reader who has said this list should not reach the server for logos.
 */
export function SiteLogo({
    site,
    label,
    size,
    square = true,
    fetch = true,
    lazy = true,
    className
}: {
    site: string;
    /** The name shown beside it, which the letters come from. */
    label: string;
    size: number;
    square?: boolean;
    fetch?: boolean;
    lazy?: boolean;
    className?: string;
}) {
    const host = siteHost(site);
    const shipped = SHIPPED.find((entry) => entry.test.test(host ?? label.trim()));
    if (shipped) {
        return (
            <span
                aria-hidden="true"
                data-site-logo="shipped"
                className={cn(
                    "grid shrink-0 place-items-center bg-muted",
                    square ? "rounded-md" : "rounded-full",
                    className
                )}
                style={{ width: size, height: size }}
            >
                <shipped.Mark className="size-[57%]" />
            </span>
        );
    }
    return (
        <MarkFace
            image={fetch && host ? siteLogoUrl(host) : null}
            label={siteLetters(label, host)}
            tint={host ?? label}
            size={size}
            square={square}
            lazy={lazy}
            className={className}
        />
    );
}
