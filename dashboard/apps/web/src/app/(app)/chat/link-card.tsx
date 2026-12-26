"use client";

/**
 * What a link in a message turned out to be: a card that describes it, or - for
 * the sites in `lib/chat/embeds.ts` - a card with a player in it.
 *
 * Its own file so the choice between the two can be rendered and asserted on
 * without the whole message list around it.
 */

import { cn } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { Play } from "lucide-react";
import { usableAccent } from "@/lib/chat/accent";
import { useDisplayFormat } from "@/components/display-format";
import type { ChatMessageView } from "@/lib/chat/messages";
import type { SteamDetails } from "@/lib/chat/steam";
import { ReservedImage } from "@/components/reserved-image";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { SOUND_START, embedMuted, setEmbedMuted, soundStep } from "./embed-sound";
import {
    embedFor,
    playerAddress,
    playerFailed,
    playerMuted,
    playerPlaying,
    soundMessage,
    type EmbedShape
} from "@/lib/chat/embeds";

/**
 * The room each kind of player takes, the same before and after play is
 * pressed so the conversation does not jump when the frame arrives.
 *
 * An upright video fills a card that is itself only as wide as the video - see
 * `CARD_WIDTHS`. A post
 * has no natural ratio - its height is the post's - so it gets a fixed panel the
 * frame scrolls inside, like the site's own embed would at that size.
 */
const SHAPES: Readonly<Record<EmbedShape, string>> = {
    video: "aspect-video w-full",
    stream: "aspect-video min-h-[300px] w-full",
    portrait: "aspect-[9/16] w-full",
    post: "h-[32rem] max-h-[70vh] w-full",
    audio: "h-[166px] w-full"
};

/**
 * How wide the card is around each kind of player.
 *
 * An upright video takes the width of the video and no more, the way Discord's
 * does: 325px - TikTok's own embed width - or less when the window is short,
 * so the whole video fits in 70% of its height. The card adds its padding (1rem)
 * and borders (3px) around that, and never gets wider than the message. A card
 * as wide as a landscape one around an upright video is a frame of empty card
 * beside it.
 */
const CARD_WIDTHS: Readonly<Record<EmbedShape, string>> = {
    video: "max-w-lg",
    stream: "max-w-lg",
    portrait: "w-[calc(min(325px,70dvh*9/16)_+_1rem_+_3px)] max-w-full",
    post: "max-w-lg",
    audio: "max-w-lg"
};

/** Whether the page is a secure context, for `useSyncExternalStore`: it cannot
 *  change without a reload, so there is nothing to subscribe to. */
const neverChanges = () => () => {};
const isSecure = () => window.isSecureContext ?? true;
const assumeSecure = () => true;

/** A card's picture, opened full size in the conversation's own viewer. */
export interface OpenedLinkImage {
    readonly url: string;
    readonly name: string;
}

type Preview = NonNullable<ChatMessageView["preview"]>;

/** Where Polaris serves a card's picture from. */
function imageOf(preview: Preview): string {
    return preview.image ?? `/api/chat/links/${preview.id}/image`;
}

/** What the viewer calls the picture: the page's own name for itself. */
function imageName(preview: Preview): string {
    return preview.title || preview.siteName || preview.url;
}

/**
 * What a link in a message turned out to be.
 *
 * Under the message rather than replacing it: the sentence somebody wrote about
 * the link is usually the point, and a card that swallowed it would lose that.
 *
 * The picture comes from Polaris rather than from the site, so scrolling past a
 * card does not announce the reader to whoever runs the page.
 */
export function LinkCard({
    preview,
    onOpenImage
}: {
    preview: Preview;
    /** Opens the card's picture full size. Without it the picture is part of
     *  the link, as it is on a surface with no viewer. */
    onOpenImage?: (image: OpenedLinkImage) => void;
}) {
    if (preview.steam)
        return <SteamCard preview={preview} steam={preview.steam} onOpenImage={onOpenImage} />;
    return <PageCard preview={preview} onOpenImage={onOpenImage} />;
}

/**
 * A game on Steam, laid out the way Discord's Steam card is: the same card chrome
 * as every other link here, the store's name, the game as a link, its short
 * description, then two fields side by side - what it costs (with the sale, when
 * there is one) and how many people recommend it - and the store's header
 * picture across the whole card underneath.
 *
 * The title and the picture open the store page; the rest is text you can select.
 */
function SteamCard({
    preview,
    steam,
    onOpenImage
}: {
    preview: Preview;
    steam: SteamDetails;
    onOpenImage?: (image: OpenedLinkImage) => void;
}) {
    const t = useTranslations("chat");
    const format = useDisplayFormat();
    const accent = usableAccent(preview.accent);
    const edge = accent ? { borderLeftColor: accent } : undefined;

    const price = steam.free ? (
        <span>{t("linkCard.free")}</span>
    ) : steam.price ? (
        <span className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5">
            {steam.price.discount > 0 && steam.price.initial && (
                <span
                    className="text-foreground-subtle line-through"
                    aria-label={t("linkCard.wasPrice", { price: steam.price.initial })}
                >
                    {steam.price.initial}
                </span>
            )}
            <span>{steam.price.final}</span>
            {steam.price.discount > 0 && (
                <span className="rounded bg-success-soft px-1 text-[0.6875rem] font-semibold text-success-ink">
                    -{steam.price.discount}%
                </span>
            )}
        </span>
    ) : null;
    const release = steam.comingSoon ? steam.releaseDate || t("linkCard.comingSoon") : null;
    const recommended =
        typeof steam.recommendations === "number" && steam.recommendations > 0
            ? format.number(steam.recommendations, { maximumFractionDigits: 0 })
            : null;

    return (
        <div
            data-card="steam"
            style={edge}
            className="mt-1 flex max-w-lg flex-col gap-2 rounded-md border border-border border-s-2 border-s-primary bg-card p-3"
        >
            <span className="flex min-w-0 flex-col gap-1">
                <span className="truncate text-[0.6875rem] text-muted-foreground">
                    {/* i18n-ignore: the store's name */}
                    {preview.siteName || "Steam"}
                </span>
                <a
                    href={preview.url}
                    target="_blank"
                    rel="noreferrer noopener"
                    title={preview.title}
                    className="line-clamp-2 break-words text-sm font-semibold text-primary hover:underline"
                >
                    {preview.title || preview.url}
                </a>
                {preview.description && (
                    <span className="line-clamp-4 break-words text-xs text-muted-foreground">
                        {preview.description}
                    </span>
                )}
            </span>
            {(price || release || recommended) && (
                <dl className="grid grid-cols-2 gap-3 text-xs">
                    {price && (
                        <div className="min-w-0">
                            <dt className="font-semibold text-foreground">{t("linkCard.price")}</dt>
                            <dd className="mt-0.5 text-foreground">{price}</dd>
                        </div>
                    )}
                    {release && (
                        <div className="min-w-0">
                            <dt className="truncate font-semibold text-foreground">
                                {t("linkCard.release")}
                            </dt>
                            <dd className="mt-0.5 break-words text-foreground">{release}</dd>
                        </div>
                    )}
                    {recommended && (
                        <div className="min-w-0">
                            <dt className="truncate font-semibold text-foreground">
                                {t("linkCard.recommendations")}
                            </dt>
                            <dd className="mt-0.5 text-foreground">{recommended}</dd>
                        </div>
                    )}
                </dl>
            )}
            {preview.hasImage &&
                // The store's header picture is 460x215; the box is reserved at
                // that ratio so the conversation does not jump when it lands.
                (onOpenImage ? (
                    <button
                        type="button"
                        onClick={() =>
                            onOpenImage({ url: imageOf(preview), name: imageName(preview) })
                        }
                        aria-label={t("messageList.openNamed", { name: imageName(preview) })}
                        className="block w-full cursor-zoom-in rounded-md"
                    >
                        <ReservedImage
                            src={imageOf(preview)}
                            alt={imageName(preview)}
                            box="aspect-[460/215] w-full"
                            className="rounded-md"
                        />
                    </button>
                ) : (
                    <a
                        href={preview.url}
                        target="_blank"
                        rel="noreferrer noopener"
                        tabIndex={-1}
                        aria-hidden
                        className="block"
                    >
                        <ReservedImage
                            src={imageOf(preview)}
                            alt=""
                            box="aspect-[460/215] w-full"
                            className="rounded-md"
                        />
                    </a>
                ))}
        </div>
    );
}

/** Any other link: a description, or a player for the sites in `embeds.ts`. */
function PageCard({
    preview,
    onOpenImage
}: {
    preview: Preview;
    onOpenImage?: (image: OpenedLinkImage) => void;
}) {
    const t = useTranslations("chat");
    const [playing, setPlaying] = useState(false);
    /** Which load of the player this is. A player that reports it could not
     *  play is loaded once more - see `playerFailed` - and only once, so one
     *  that keeps failing shows its own error instead of reloading forever. */
    const [attempt, setAttempt] = useState(0);
    const frame = useRef<HTMLIFrameElement>(null);

    // Twitch plays only in a page served over HTTPS (or on localhost), which is
    // exactly what the browser calls a secure context. Polaris reached by a LAN
    // address over plain HTTP gets the card for a Twitch link rather than a
    // play button whose player could only refuse. The server cannot know how
    // the page was reached and assumes it is secure; the browser's answer is
    // read before anything is painted, so the card does not arrive as a player
    // and then shrink.
    const secure = useSyncExternalStore(neverChanges, isSecure, assumeSecure);
    // A share link is played from where it led, which the server followed for
    // it; the card itself still opens what was posted.
    // Kept between renders: the players' listeners below are tied to it, and a
    // new message arriving must not start them over mid-video.
    const address = preview.target ?? preview.url;
    const embed = useMemo(() => {
        const playable = embedFor(address);
        return playable && (!playable.needsParent || secure) ? playable : null;
    }, [address, secure]);

    // The edge takes the site's own color when it has published a usable one,
    // so a video reads as YouTube at a glance. Everything else keeps Polaris'
    // accent.
    const accent = usableAccent(preview.accent);
    const edge = accent ? { borderLeftColor: accent } : undefined;

    useEffect(() => {
        if (!playing || !embed || attempt > 0) return;
        const listen = (event: MessageEvent) => {
            // Only the frame this card built: every player on the page posts
            // to the same window.
            if (event.source !== frame.current?.contentWindow) return;
            if (playerFailed(embed, event.origin, event.data)) setAttempt(1);
        };
        window.addEventListener("message", listen);
        return () => window.removeEventListener("message", listen);
    }, [attempt, embed, playing]);

    // The sound, for a player that can be told about it: on, unless the reader
    // muted this site before - and whatever they do with the player's own
    // volume button from here is remembered for the next one. See
    // `embed-sound.ts`. Each load of the frame starts over.
    const soundOf = embed && soundMessage(embed, false) ? new URL(embed.url).host : null;
    useEffect(() => {
        if (!playing || !embed || !soundOf) return;
        const wanted = embedMuted(soundOf);
        let state = SOUND_START;
        const listen = (event: MessageEvent) => {
            const player = frame.current?.contentWindow;
            if (!player || event.source !== player) return;
            const muted = playerMuted(embed, event.origin, event.data);
            const heard =
                muted !== null
                    ? { muted }
                    : playerPlaying(embed, event.origin, event.data)
                      ? ("playing" as const)
                      : null;
            if (!heard) return;
            const step = soundStep(state, wanted, heard);
            state = step.state;
            if (step.ask)
                player.postMessage(soundMessage(embed, wanted), new URL(embed.url).origin);
            if (step.remember !== null) setEmbedMuted(soundOf, step.remember);
        };
        window.addEventListener("message", listen);
        return () => window.removeEventListener("message", listen);
    }, [attempt, embed, playing, soundOf]);

    const details = (
        <span className="flex min-w-0 flex-col gap-0.5">
            {(preview.siteName || preview.author) && (
                <span className="truncate text-[0.6875rem] text-muted-foreground">
                    {[preview.siteName, preview.author].filter(Boolean).join(" - ")}
                </span>
            )}
            <span className="truncate text-xs font-medium text-foreground">
                {preview.title || preview.url}
            </span>
            {/* A video's own description is a wall of links and sponsorships,
                and the card already says the three things somebody wants: the
                site, who made it, and what it is called. */}
            {preview.description && !embed && (
                <span className="line-clamp-2 text-xs text-muted-foreground">
                    {preview.description}
                </span>
            )}
        </span>
    );

    // Something Polaris can play. The frame is built only once somebody presses
    // play: until then nothing has been requested from the site, which is the
    // same promise the picture already keeps.
    if (embed) {
        return (
            <div
                style={edge}
                className={cn(
                    "mt-1 flex flex-col gap-2 rounded-md border border-border border-s-2 border-s-primary bg-card p-2",
                    CARD_WIDTHS[embed.shape]
                )}
            >
                <a
                    href={preview.url}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="min-w-0 no-underline"
                >
                    {details}
                </a>
                {playing ? (
                    <iframe
                        // A new element for a second load: the same one given
                        // the same address again would not load anything.
                        key={attempt}
                        ref={frame}
                        // Starts on its own. Pressing play in Polaris and then
                        // having to press play again in somebody else's player
                        // is one press too many, and the press that has already
                        // happened is what the site needs to allow the sound.
                        // The hostname is for Twitch, which will not play in a
                        // page that has not named itself.
                        src={playerAddress(embed, window.location.hostname)}
                        title={preview.title || embed.provider}
                        // What a player needs and nothing more: its own script
                        // and storage (which is its own origin, not Polaris'),
                        // a new tab when somebody clicks through to the site,
                        // and casting. No forms, no navigating Polaris' tab, no
                        // downloads.
                        sandbox="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-presentation"
                        // What the players' own embed codes ask for, less the
                        // sensors: clipboard-write is their "copy link" button.
                        allow="autoplay; clipboard-write; encrypted-media; fullscreen; picture-in-picture"
                        allowFullScreen
                        referrerPolicy="strict-origin-when-cross-origin"
                        className={cn("rounded border-0 bg-black", SHAPES[embed.shape])}
                    />
                ) : (
                    <button
                        type="button"
                        onClick={() => setPlaying(true)}
                        aria-label={t("linkCard.play", { provider: embed.provider })}
                        title={t("linkCard.playHint", { provider: embed.provider })}
                        className={cn(
                            "group/play relative overflow-hidden rounded bg-muted transition-colors hover:bg-card-hover",
                            SHAPES[embed.shape]
                        )}
                    >
                        {preview.hasImage && (
                            <ReservedImage
                                src={imageOf(preview)}
                                alt=""
                                box="size-full"
                                className="absolute inset-0"
                            />
                        )}
                        <span className="absolute inset-0 flex items-center justify-center">
                            <span className="flex size-11 items-center justify-center rounded-full bg-background/80 text-foreground transition-transform group-hover/play:scale-110">
                                <Play className="size-5 fill-current" />
                            </span>
                        </span>
                    </button>
                )}
            </div>
        );
    }

    // A thumbnail that opens full size cannot sit inside the link, so the card
    // becomes the picture beside the link rather than one link around both.
    if (preview.hasImage && onOpenImage) {
        return (
            <div
                style={edge}
                className="mt-1 flex max-w-lg gap-3 rounded-md border border-border border-s-2 border-s-primary bg-card p-2"
            >
                <button
                    type="button"
                    onClick={() => onOpenImage({ url: imageOf(preview), name: imageName(preview) })}
                    aria-label={t("messageList.openNamed", { name: imageName(preview) })}
                    className="shrink-0 cursor-zoom-in rounded"
                >
                    <ReservedImage
                        src={imageOf(preview)}
                        alt={imageName(preview)}
                        box="size-16"
                        className="rounded"
                    />
                </button>
                <a
                    href={preview.url}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="min-w-0 flex-1 rounded no-underline transition-colors hover:text-primary"
                >
                    {details}
                </a>
            </div>
        );
    }

    return (
        <a
            href={preview.url}
            style={edge}
            target="_blank"
            rel="noreferrer noopener"
            className="mt-1 flex max-w-lg gap-3 rounded-md border border-border border-s-2 border-s-primary bg-card p-2 transition-colors hover:bg-card-hover"
        >
            {preview.hasImage && (
                <ReservedImage
                    src={imageOf(preview)}
                    alt=""
                    box="size-16"
                    className="shrink-0 rounded"
                />
            )}
            {details}
        </a>
    );
}
