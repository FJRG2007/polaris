"use client";

/**
 * The soundboard in a call: the button on the control bar, the picker it opens,
 * and the cue drawn over the face of whoever played something.
 *
 * Laid out the way Discord's is, because that is the one people know: a search
 * field on top, a column of sections down the side - favorites, recently
 * played, Polaris's own sounds, then this space's and every other space the
 * reader brought sounds from - and a grid of sounds, each its emoji and its
 * name. Pressing one plays it to the room. Hovering one offers its preview on
 * the left, which plays it only here, and its star on the right. While
 * anything plays, the stop at the bottom ends it: for everybody when it is the
 * reader's own sound, and here alone for anybody else's.
 *
 * After the spaces, the online library, one more section in the same column
 * and the same grid, read the way the GIF picker reads its service: what is
 * popular before anything is typed, results once something is, more as it
 * scrolls, stars and previews like any tile, and no name of where it comes
 * from (`useSoundLibrary`). Pressing one plays it to the room at once, with
 * nothing saved to any space; the server fetches the file and the room reads
 * it from there.
 *
 * The button is drawn for every seat and disabled, with the reason, for one
 * that may not play - from the same answer the server gives a press
 * (`soundboardRefusal`), with this browser's own microphone and headphones
 * checked first, since those change faster than the server hears about them.
 * The server checks everything again on the press.
 */

import Link from "next/link";
import { createPortal } from "react-dom";
import { keepOwnScroll } from "@/lib/keep-own-scroll";
import { Slider, Button, cn, Skeleton } from "@polaris/ui";
import { runAction } from "@/lib/run-action";
import type { CallState } from "./call-state";
import * as rules from "@/lib/chat/soundboard";
import {
    clipsPlaying,
    onClipsChanged,
    playOwnClip,
    previewSound,
    stopClips,
    warmClips
} from "./soundboard-player";
import type { SoundView } from "@/lib/chat/soundboard-service";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { CallSoundboard } from "@/lib/chat/soundboard-service";
import { shownGlyph, SOUND_GLYPH, type ShownReaction } from "./call-signals";
import * as mi from "@/lib/chat/myinstants";
import { SpaceFace } from "./space-face";
import { nameFromSlug, useSoundLibrary } from "./sound-library";
import {
    Clock,
    Globe,
    Loader2,
    Music2,
    RotateCw,
    Search,
    Sparkles,
    Square,
    Star,
    Volume2,
    VolumeX
} from "lucide-react";
import {
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore
} from "react";
import { useMyInstantsStatus } from "./myinstants-panel";
import {
    rememberName,
    rememberPlayed,
    setSoundboardEnabled,
    useSoundboardPrefs,
    useSoundboardVolume
} from "./soundboard-prefs";
import { favoriteSoundAction, playSoundAction, stopSoundAction } from "./soundboard-actions";

/** One sound as the grid draws it, whatever it came from. */
interface Tile {
    readonly ref: string;
    readonly name: string;
    readonly emoji: string;
    /** The space it belongs to, or null for a default. */
    readonly spaceId: string | null;
    /** Its own volume, which the room plays it at times each listener's. */
    readonly volume: number;
    /** Where the presser's own copy is fetched from, for a sound with no
     *  address of its own here (one from the online library). */
    readonly url?: string;
}

/** The label a default sound is shown under, in the reader's language. */
function useSoundName(): (ref: string, name: string) => string {
    const t = useTranslations("chat");
    return useCallback(
        (ref: string, name: string) => {
            const parsed = rules.parseSoundRef(ref);
            if (parsed?.kind === "default") return t(`soundboard.defaults.${parsed.id}`);
            return name;
        },
        [t]
    );
}

/** What a play or a reaction is drawn as over somebody's face. */
export function Cue({ shown }: { shown: ShownReaction }) {
    const t = useTranslations("chat");
    const nameOf = useSoundName();
    const label = shown.sound
        ? t("soundboard.cue", { name: nameOf(shown.sound.ref, shown.sound.name) })
        : t(`callRoom.reactions.${shown.reaction}`);
    return (
        <span
            aria-label={label}
            title={label}
            className={cn(shown.sound && "motion-safe:animate-bounce")}
        >
            {shownGlyph(shown)}
        </span>
    );
}

/** Each call's last answer, so the picker opens on it while it asks again. */
const boards = new Map<string, CallSoundboard>();
/** The last answer from any call: a call this tab has not asked about yet opens
 *  on it rather than on a spinner, since a space's sounds rarely change between
 *  two calls. Replaced the moment this call's own answer arrives. */
let lastBoard: CallSoundboard | null = null;

/** What a call this tab has not asked about yet opens on: another call's sounds,
 *  but none of what that call's space decided - its refusal, its own section,
 *  its manage link - since this call may be in a different space. */
function borrowedBoard(): CallSoundboard | null {
    if (!lastBoard) return null;
    return {
        ...lastBoard,
        refusal: null,
        manageSpaceId: null,
        groups: lastBoard.groups.map((group) => ({ ...group, here: false }))
    };
}

/** Ask what this call's picker offers. A route, not an action - see
 *  `api/chat/meetings/[meetingId]/soundboard`. Nothing at all on a failure:
 *  the picker keeps this call's last answer, never one borrowed from another. */
async function fetchBoard(meetingId: string): Promise<CallSoundboard | null> {
    try {
        const response = await fetch(
            `/api/chat/meetings/${encodeURIComponent(meetingId)}/soundboard`,
            { cache: "no-store" }
        );
        if (!response.ok) return null;
        const body = (await response.json()) as { board?: CallSoundboard };
        return body.board ?? null;
    } catch {
        return null;
    }
}

/** The panel's size. Wide enough for four tiles beside the section column. */
const PANEL_WIDTH = 440;
const PANEL_HEIGHT = 420;
const EDGE_GAP = 8;

/** The least room below the button that still holds a usable grid: under it,
 *  and with more room above, the panel flips up. */
const MIN_BELOW = 240;

/**
 * Where the panel goes: under its button, as Discord's opens, sliding sideways
 * to stay in the window and capped to the room there (the grid scrolls inside).
 * It flips above only when the room below cannot hold a usable grid and there
 * is more room above.
 */
export function placeSoundboard(
    button: Pick<DOMRect, "left" | "width" | "top" | "bottom">,
    viewport: { width: number; height: number }
): { left: number; width: number; top?: number; bottom?: number; maxHeight: number } {
    const width = Math.min(PANEL_WIDTH, viewport.width - EDGE_GAP * 2);
    const left = Math.max(
        EDGE_GAP,
        Math.min(button.left + button.width / 2 - width / 2, viewport.width - width - EDGE_GAP)
    );
    const above = button.top - EDGE_GAP * 2;
    const below = viewport.height - button.bottom - EDGE_GAP * 2;
    if (below < Math.min(MIN_BELOW, PANEL_HEIGHT) && above > below) {
        return {
            left,
            width,
            bottom: viewport.height - button.top + EDGE_GAP,
            maxHeight: Math.min(above, PANEL_HEIGHT)
        };
    }
    return { left, width, top: button.bottom + EDGE_GAP, maxHeight: Math.max(0, Math.min(below, PANEL_HEIGHT)) };
}

/** Why this seat may not play, from this browser's own controls first. */
function localRefusal(call: CallState): rules.SoundboardRefusal | null {
    if (call.moderation.serverMuted || call.moderation.serverDeafened) return "moderated";
    if (call.deafened) return "deafened";
    if (!call.micOn) return "muted";
    return null;
}

/**
 * The refusals that follow this seat's own microphone, headphones and a
 * moderator's mute. The browser knows those now; the server's answer only knew
 * them when it was asked. The board is asked as the call opens - when the
 * microphone is usually still off - so taking its "muted" kept the button
 * disabled after the reader unmuted, and a disabled button never opens the
 * picker that would have asked again (BUG-0262). The server still refuses a
 * play from a seat that really is muted.
 */
const VOICE_REFUSALS: ReadonlySet<rules.SoundboardRefusal> = new Set(["muted", "deafened", "moderated"]);

/** What the server decided that this browser cannot know by itself. */
function boardRefusal(board: CallSoundboard | null): rules.SoundboardRefusal | null {
    const refusal = board?.refusal ?? null;
    return refusal && !VOICE_REFUSALS.has(refusal) ? refusal : null;
}

const REFUSAL_KEY = {
    guest: "errors.soundboardGuest",
    standalone: "errors.soundboardStandalone",
    spaceOff: "errors.soundboardSpaceOff",
    channelOff: "errors.soundboardChannelOff",
    denied: "errors.soundboardDenied",
    moderated: "errors.soundboardModerated",
    deafened: "errors.soundboardDeafened",
    muted: "errors.soundboardMuted"
} as const satisfies Record<rules.SoundboardRefusal, string>;

export function SoundboardButton({ meetingId, call }: { meetingId: string; call: CallState }) {
    const t = useTranslations("chat");
    const [open, setOpen] = useState(false);
    const [board, setBoard] = useState<CallSoundboard | null>(
        () => boards.get(meetingId) ?? borrowedBoard()
    );
    const trigger = useRef<HTMLButtonElement>(null);
    const panel = useRef<HTMLDivElement>(null);
    const [at, setAt] = useState<ReturnType<typeof placeSoundboard> | null>(null);

    // Asked when the call opens, so the button already knows whether it is
    // allowed before anybody presses it, and again each time the picker opens.
    const load = useCallback(() => {
        void fetchBoard(meetingId).then((answer) => {
            if (!answer) {
                if (!boards.has(meetingId)) setBoard(null);
                return;
            }
            boards.set(meetingId, answer);
            lastBoard = answer;
            setBoard(answer);
        });
    }, [meetingId]);
    useEffect(load, [load]);
    useEffect(() => {
        if (open) load();
    }, [open, load]);

    // The sounds a press is most likely to be, fetched while nobody is waiting:
    // the defaults, this call's space, and the reader's favorites. The rest
    // follow when the picker opens.
    useEffect(() => {
        if (!board) return;
        const here = board.groups.filter((group) => group.here);
        warmClips([
            ...board.favorites,
            ...rules.DEFAULT_SOUNDS.map((sound) => rules.defaultRef(sound.id)),
            ...here.flatMap((group) => group.sounds.map((sound) => sound.id))
        ]);
        if (open) warmClips(board.groups.flatMap((group) => group.sounds.map((sound) => sound.id)));
    }, [board, open]);

    const refusal = localRefusal(call) ?? boardRefusal(board);
    const reason = refusal ? t(REFUSAL_KEY[refusal]) : null;
    // A refusal that arrives while the picker is open closes it: the reason is
    // on the button, and a grid of sounds nobody may press is a grid that lies.
    useEffect(() => {
        if (refusal) setOpen(false);
    }, [refusal]);

    const reposition = useCallback(() => {
        const button = trigger.current?.getBoundingClientRect();
        if (button) setAt(placeSoundboard(button, { width: window.innerWidth, height: window.innerHeight }));
    }, []);
    useLayoutEffect(() => {
        if (open) reposition();
    }, [open, reposition]);
    useEffect(() => {
        if (!open) return;
        const onDown = (event: MouseEvent) => {
            const target = event.target as Node;
            if (trigger.current?.contains(target) || panel.current?.contains(target)) return;
            setOpen(false);
        };
        const onKey = (event: KeyboardEvent) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            setOpen(false);
            trigger.current?.focus();
        };
        document.addEventListener("mousedown", onDown);
        document.addEventListener("keydown", onKey);
        window.addEventListener("resize", reposition);
        // The call scrolling under an open panel (a docked call in a long
        // channel) would otherwise leave it hanging away from its button.
        window.addEventListener("scroll", reposition, true);
        return () => {
            window.removeEventListener("scroll", reposition, true);
            document.removeEventListener("mousedown", onDown);
            document.removeEventListener("keydown", onKey);
            window.removeEventListener("resize", reposition);
        };
    }, [open, reposition]);

    const label = reason ?? t("soundboard.button");
    return (
        <>
            {/* Disabled with the reason rather than hidden: a soundboard that
                vanishes when somebody mutes reads as a feature that broke. The
                title is on a wrapper because a disabled button gets no hover. */}
            <span title={label} className="inline-flex">
                <Button
                    ref={trigger}
                    size="icon"
                    variant={open ? "primary" : "secondary"}
                    aria-label={label}
                    aria-haspopup="dialog"
                    aria-expanded={open}
                    disabled={Boolean(refusal)}
                    onClick={() => setOpen((current) => !current)}
                >
                    <Music2 className="size-4" />
                </Button>
            </span>
            {open &&
                at &&
                createPortal(
                    <div
                        ref={(node) => {
                            panel.current = node;
                            keepOwnScroll(node);
                        }}
                        role="dialog"
                        aria-label={t("soundboard.button")}
                        style={{
                            left: at.left,
                            top: at.top,
                            bottom: at.bottom,
                            width: at.width,
                            height: at.maxHeight
                        }}
                        className="pointer-events-auto fixed z-50 flex flex-col overflow-hidden rounded-lg border border-border-strong bg-elevated shadow-popover"
                    >
                        <SoundboardPanel
                            meetingId={meetingId}
                            selfId={call.participantId}
                            board={board}
                            onFavorites={(favorites) => {
                                setBoard((current) => {
                                    if (!current) return current;
                                    const next = { ...current, favorites };
                                    boards.set(meetingId, next);
                                    return next;
                                });
                            }}
                        />
                    </div>,
                    document.body
                )}
        </>
    );
}

/** A library sound as a tile: played through this server's copy, by its slug. */
function libraryTile(meetingId: string, slug: string, name: string): Tile {
    const params = new URLSearchParams({ meetingId, slug });
    return {
        ref: rules.myInstantsRef(slug),
        name,
        emoji: "",
        spaceId: null,
        volume: 1,
        url: `/api/chat/myinstants/sound?${params.toString()}`
    };
}

/** The online library's section id, beside the spaces' ones. */
const LIBRARY = "library";

/**
 * The inside of the picker.
 *
 * Exported for the README picture, which draws it without a call around it.
 */
export function SoundboardPanel({
    meetingId,
    selfId = null,
    board,
    onFavorites
}: {
    meetingId: string;
    /** This browser's seat, whose own sound the stop ends for everybody. */
    selfId?: string | null;
    board: CallSoundboard | null;
    onFavorites: (favorites: readonly string[]) => void;
}) {
    const t = useTranslations("chat");
    const nameOf = useSoundName();
    const prefs = useSoundboardPrefs();
    const [volume, setVolume] = useSoundboardVolume();
    const [query, setQuery] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [coolUntil, setCoolUntil] = useState(0);
    const [now, setNow] = useState(() => Date.now());
    const [busy, setBusy] = useState<string | null>(null);
    const [jump, setJump] = useState<string | null>(null);
    const online = useMyInstantsStatus(true);
    // A pasted link to one sound is that sound, not a search for its address.
    const link = mi.parseMyInstantsLink(query.trim());
    const library = useSoundLibrary(meetingId, link ? "" : query, online === "online");
    const scroller = useRef<HTMLDivElement>(null);
    const playingHere = useSyncExternalStore(
        onClipsChanged,
        () => clipsPlaying(),
        () => false
    );
    // When this seat last played, so its sound can be stopped for the room
    // even by a reader who turned their own soundboard volume to nothing.
    const [playedAt, setPlayedAt] = useState(0);
    const [playedFor, setPlayedFor] = useState(rules.SOUND_MAX_MS);
    useEffect(() => {
        if (!playedAt) return;
        const left = playedAt + playedFor - Date.now();
        if (left <= 0) return;
        const timer = window.setTimeout(() => setPlayedAt(0), left);
        return () => window.clearTimeout(timer);
    }, [playedAt, playedFor]);
    const stoppable = playingHere || playedAt > 0;

    const stop = () => {
        const mine = playedAt > 0 || (selfId !== null && clipsPlaying(selfId));
        stopClips();
        setPlayedAt(0);
        if (!mine) return;
        void runAction(() => stopSoundAction(meetingId), setError).then((answer) => {
            if (answer?.error) setError(answer.error);
        });
    };

    useLayoutEffect(() => {
        if (!jump) return;
        scroller.current
            ?.querySelector(`[data-section="${CSS.escape(jump)}"]`)
            ?.scrollIntoView({ block: "start" });
        setJump(null);
    }, [jump]);

    // A tick only while a cooldown runs, so the bar empties and the tiles come
    // back on their own.
    useEffect(() => {
        if (coolUntil <= now) return;
        const timer = window.setTimeout(() => setNow(Date.now()), 100);
        return () => window.clearTimeout(timer);
    }, [coolUntil, now]);
    const cooling = coolUntil > now;
    const cooldownMs = board?.cooldownMs ?? rules.SOUND_COOLDOWN_MS;

    const defaults: Tile[] = useMemo(
        () =>
            rules.DEFAULT_SOUNDS.map((sound) => ({
                ref: rules.defaultRef(sound.id),
                name: "",
                emoji: sound.emoji,
                spaceId: null,
                volume: 1
            })),
        []
    );
    const groups = useMemo(
        () =>
            (board?.groups ?? []).map((group) => ({
                ...group,
                tiles: group.sounds.map((sound: SoundView) => ({
                    ref: sound.id,
                    name: sound.name,
                    emoji: sound.emoji,
                    spaceId: sound.spaceId,
                    volume: sound.volume
                }))
            })),
        [board]
    );
    const everything = useMemo(() => {
        const all = new Map<string, Tile>();
        for (const tile of defaults) all.set(tile.ref, tile);
        for (const group of groups) for (const tile of group.tiles) all.set(tile.ref, tile);
        return all;
    }, [defaults, groups]);
    const favorites = useMemo(() => new Set(board?.favorites ?? []), [board]);
    const libraryTiles = useMemo(() => {
        if (link?.kind === "instant") {
            const ref = rules.myInstantsRef(link.slug);
            return [libraryTile(meetingId, link.slug, prefs.names[ref] ?? nameFromSlug(link.slug))];
        }
        return library.results.map((result) => libraryTile(meetingId, result.slug, result.name));
    }, [link, library.results, meetingId, prefs.names]);

    const sections = useMemo(() => {
        // A starred or recent library sound is kept as its reference only: it
        // is drawn from the name this browser saw, or one read off its slug.
        const pick = (refs: readonly string[]) =>
            refs.flatMap((ref) => {
                const tile = everything.get(ref);
                if (tile) return [tile];
                const parsed = rules.parseSoundRef(ref);
                if (parsed?.kind !== "myinstants") return [];
                return [libraryTile(meetingId, parsed.slug, prefs.names[ref] ?? nameFromSlug(parsed.slug))];
            });
        const list: { id: string; title: string; icon: React.ReactNode; tiles: Tile[]; }[] = [];
        const starred = pick([...favorites]);
        if (starred.length > 0) {
            list.push({
                id: "favorites",
                title: t("soundboard.favorites"),
                icon: <Star className="size-4" />,
                tiles: starred
            });
        }
        const recent = pick(prefs.recent);
        if (recent.length > 0) {
            list.push({
                id: "recent",
                title: t("soundboard.recent"),
                icon: <Clock className="size-4" />,
                tiles: recent
            });
        }
        list.push({
            id: "defaults",
            title: t("soundboard.defaults.title"),
            icon: <Sparkles className="size-4" />,
            tiles: defaults
        });
        for (const group of groups) {
            list.push({
                id: group.spaceId,
                title: group.spaceName,
                // The space's picture, or its initials in its own color - the
                // face it has in the server rail.
                icon: (
                    <SpaceFace
                        space={{ id: group.spaceId, name: group.spaceName, color: group.spaceColor }}
                        className="size-7"
                    />
                ),
                tiles: group.tiles
            });
        }
        return list;
    }, [everything, favorites, prefs.recent, prefs.names, defaults, groups, meetingId, t]);

    const term = query.trim().toLowerCase();
    const shown = term
        ? sections
              .filter((section) => section.id !== "favorites" && section.id !== "recent")
              .map((section) => ({
                  ...section,
                  tiles: section.tiles.filter((tile) =>
                      nameOf(tile.ref, tile.name).toLowerCase().includes(term)
                  )
              }))
              .filter((section) => section.tiles.length > 0)
        : sections;
    const withLibrary = online !== "offline";

    const play = async (tile: Tile) => {
        if (cooling || busy) return;
        setBusy(tile.ref);
        setError(null);
        // Heard here on the click, the way Discord does it, at the volume the
        // room's copy would have arrived at - which is then not played again.
        // Taken back if the server refuses the play.
        const own = playOwnClip(tile.ref, {
            volume: rules.playbackVolume(
                { volume: tile.volume, userId: "" },
                { volume, muted: new Set(), enabled: prefs.enabled }
            ),
            channel: selfId ?? "self",
            url: tile.url ?? null
        });
        const answer = await runAction(
            () => playSoundAction({ meetingId, sound: tile.ref }),
            setError
        );
        setBusy(null);
        if (!answer || answer.error) {
            own.undo();
            if (answer?.error) setError(answer.error);
            return;
        }
        // Nobody else is connected, so the room never carries a copy back.
        if (answer.alone) own.settle();
        const fromLibrary = rules.parseSoundRef(tile.ref)?.kind === "myinstants";
        rememberPlayed(tile.ref, fromLibrary ? tile.name : undefined);
        setPlayedFor(fromLibrary ? rules.MYINSTANTS_PLAY_MAX_MS : rules.SOUND_MAX_MS);
        setPlayedAt(Date.now());
        setCoolUntil(Date.now() + cooldownMs);
        setNow(Date.now());
    };

    // Optimistic: a star that waits for a round trip reads as a press that did
    // not land. Put back if the server disagrees.
    const star = async (tile: Tile) => {
        const ref = tile.ref;
        const on = !favorites.has(ref);
        if (on && rules.parseSoundRef(ref)?.kind === "myinstants") rememberName(ref, tile.name);
        const before = [...favorites];
        onFavorites(on ? [...before, ref] : before.filter((entry) => entry !== ref));
        const answer = await runAction(
            () => favoriteSoundAction({ sound: ref, favorite: on }),
            setError
        );
        if (!answer || answer.error) {
            onFavorites(before);
            if (answer?.error) setError(answer.error);
        }
    };

    const grid = (sectionId: string, tiles: readonly Tile[]) => (
        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
            {tiles.map((tile) => (
                <SoundTile
                    key={`${sectionId}:${tile.ref}`}
                    tile={tile}
                    name={nameOf(tile.ref, tile.name)}
                    starred={favorites.has(tile.ref)}
                    disabled={cooling || busy !== null}
                    onPlay={() => void play(tile)}
                    onPreview={() => void previewSound(tile.ref, volume, tile.url ?? null)}
                    onStar={() => void star(tile)}
                />
            ))}
        </div>
    );

    const libraryFailure =
        library.failure === "busy"
            ? t("soundboard.libraryBusy")
            : library.failure === "offline"
              ? t("soundboard.libraryOffline")
              : t("soundboard.libraryFailed");

    return (
        <>
            <div className="flex shrink-0 border-b border-border p-2">
                <label className="flex min-w-0 flex-1 items-center gap-2 rounded-md border border-border bg-background px-2">
                    <Search aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />
                    <input
                        // The first thing anybody does in a picker of forty sounds.
                        autoFocus
                        value={query}
                        maxLength={2048}
                        onChange={(event) => setQuery(event.target.value)}
                        placeholder={t("soundboard.search")}
                        aria-label={t("soundboard.search")}
                        className="h-8 min-w-0 flex-1 bg-transparent text-sm outline-none"
                    />
                </label>
            </div>

            <div className="flex min-h-0 flex-1">
                <nav
                    aria-label={t("soundboard.sections")}
                    className="flex w-11 shrink-0 flex-col items-center gap-1 overflow-y-auto overscroll-contain border-e border-border py-2 no-scrollbar"
                >
                    {[
                        ...sections,
                        ...(withLibrary
                            ? [{ id: LIBRARY, title: t("soundboard.library"), icon: <Globe className="size-4" /> }]
                            : [])
                    ].map((section) => (
                        <button
                            key={section.id}
                            type="button"
                            title={section.title}
                            aria-label={section.title}
                            onClick={() => {
                                setQuery("");
                                setJump(section.id);
                            }}
                            className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-card-hover hover:text-foreground"
                        >
                            {section.icon}
                        </button>
                    ))}
                </nav>

                <div
                    ref={scroller}
                    className="min-w-0 flex-1 overflow-y-auto overscroll-contain p-2"
                >
                    {board === null && (
                        <p className="flex items-center gap-2 px-1 pb-2 text-xs text-muted-foreground">
                            <Loader2 aria-hidden className="size-3.5 shrink-0 animate-spin" />
                            {t("soundboard.loading")}
                        </p>
                    )}
                    {shown.length === 0 && !withLibrary && (
                        <p className="px-1 py-6 text-center text-sm text-muted-foreground">
                            {t("soundboard.noMatch")}
                        </p>
                    )}
                    {shown.map((section) => (
                        <section key={section.id} data-section={section.id} className="pb-3">
                            <h3 className="truncate px-1 pb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                                {section.title}
                            </h3>
                            {grid(section.id, section.tiles)}
                        </section>
                    ))}
                    {withLibrary && (
                        <section data-section={LIBRARY} className="pb-3">
                            <h3 className="truncate px-1 pb-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
                                {t("soundboard.library")}
                            </h3>
                            {libraryTiles.length > 0 ? (
                                grid(LIBRARY, libraryTiles)
                            ) : online === "checking" || (library.loading && !library.failure) ? (
                                <div aria-busy className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                                    {Array.from({ length: 6 }, (_, index) => (
                                        <Skeleton key={index} className="h-11 rounded-lg" />
                                    ))}
                                </div>
                            ) : library.failure ? null : (
                                <p className="px-1 py-2 text-xs text-muted-foreground">
                                    {t("soundboard.libraryEmpty")}
                                </p>
                            )}
                            {library.failure && (
                                <div role="alert" className="flex min-w-0 flex-wrap items-center gap-2 px-1 pt-2">
                                    <p className="min-w-0 flex-1 basis-40 text-xs text-danger">{libraryFailure}</p>
                                    <Button size="xs" variant="ghost" onClick={library.retry}>
                                        <RotateCw className="size-3.5 shrink-0" />
                                        {t("soundboard.libraryRetry")}
                                    </Button>
                                </div>
                            )}
                            {!link && library.hasMore && !library.failure && (
                                <MoreSounds
                                    root={scroller}
                                    loading={library.loading}
                                    label={t("soundboard.libraryMore")}
                                    onMore={library.more}
                                />
                            )}
                        </section>
                    )}
                </div>
            </div>

            {cooling && (
                <div
                    role="status"
                    className="h-0.5 shrink-0 bg-primary transition-[width] duration-100 ease-linear"
                    style={{ width: `${Math.max(0, ((coolUntil - now) / cooldownMs) * 100)}%` }}
                    aria-label={t("soundboard.cooling")}
                />
            )}
            {error && (
                <p
                    role="alert"
                    className="shrink-0 border-t border-border px-3 py-1.5 text-xs text-danger"
                >
                    {error}
                </p>
            )}
            <div className="flex shrink-0 items-center gap-3 border-t border-border px-3 py-2">
                {/* Always drawn, so the footer does not jump when a sound
                    starts; pressable only while there is something to stop. */}
                <Button
                    size="xs"
                    variant="secondary"
                    disabled={!stoppable}
                    onClick={stop}
                    title={t("soundboard.stopHint")}
                    className="shrink-0"
                >
                    <Square className="fill-current" />
                    {t("soundboard.stop")}
                </Button>
                {/* Every sound here on or off, without losing the volume:
                    the soundboard switched off for this listener only. */}
                <Button
                    size="icon-xs"
                    variant="ghost"
                    aria-pressed={prefs.enabled}
                    aria-label={t("soundboard.playSounds")}
                    title={prefs.enabled ? t("soundboard.turnOff") : t("soundboard.turnOn")}
                    onClick={() => setSoundboardEnabled(!prefs.enabled)}
                    className="shrink-0 text-muted-foreground"
                >
                    {prefs.enabled ? <Volume2 /> : <VolumeX />}
                </Button>
                <Slider
                    min={0}
                    max={100}
                    step={5}
                    value={Math.round(volume * 100)}
                    onValueChange={(level) => setVolume(level / 100)}
                    format={(level) => `${level}%`}
                    aria-label={t("soundboard.volume")}
                    title={t("soundboard.volume")}
                    disabled={!prefs.enabled}
                    className="min-w-0 flex-1"
                />
                {board?.manageSpaceId && (
                    <Link
                        href={`/chat/s/${board.manageSpaceId}/soundboard`}
                        className="shrink-0 text-xs text-primary hover:underline"
                    >
                        {t("soundboard.manage")}
                    </Link>
                )}
            </div>
        </>
    );
}

/**
 * One sound: Discord's tile, the sound in the middle, its preview on the left
 * and its star on the right. The middle is padded for both from the start, so
 * showing them on hover moves nothing.
 */
function SoundTile({
    tile,
    name,
    starred,
    disabled,
    onPlay,
    onPreview,
    onStar
}: {
    tile: Tile;
    name: string;
    starred: boolean;
    disabled: boolean;
    onPlay: () => void;
    onPreview: () => void;
    onStar: () => void;
}) {
    const t = useTranslations("chat");
    const starLabel = starred ? t("soundboard.unfavorite", { name }) : t("soundboard.favorite", { name });
    return (
        <div className="group relative min-w-0">
            <button
                type="button"
                disabled={disabled}
                onClick={onPlay}
                aria-label={t("soundboard.play", { name })}
                title={name}
                className="flex h-11 w-full min-w-0 items-center justify-center gap-1.5 rounded-lg bg-muted/70 px-7 text-xs font-medium transition-colors hover:bg-card-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60 disabled:cursor-not-allowed disabled:opacity-60"
            >
                <span
                    aria-hidden
                    className="flex size-5 shrink-0 items-center justify-center text-base leading-none"
                >
                    {tile.emoji || SOUND_GLYPH}
                </span>
                <span className="min-w-0 truncate">{name}</span>
            </button>
            {/* Outside the play button, since a button inside a button is not
                one anybody can press. Shown on hover and on focus, so a
                keyboard reaches them; a star that is on stays shown. */}
            <button
                type="button"
                onClick={onPreview}
                aria-label={t("soundboard.preview", { name })}
                title={t("soundboard.preview", { name })}
                className="absolute start-1 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-background/60 hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
            >
                <Volume2 className="size-3.5" />
            </button>
            <button
                type="button"
                onClick={onStar}
                aria-pressed={starred}
                aria-label={starLabel}
                title={starLabel}
                className={cn(
                    "absolute end-1 top-1/2 flex size-6 -translate-y-1/2 items-center justify-center rounded-md transition-opacity hover:bg-background/60 hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100",
                    starred ? "text-warning opacity-100" : "text-muted-foreground opacity-0"
                )}
            >
                <Star className={cn("size-3.5", starred && "fill-current")} />
            </button>
        </div>
    );
}

/** The next page of the library, asked for as it scrolls into view - and a
 *  button for the same, for a keyboard or a window that never scrolls. */
function MoreSounds({
    root,
    loading,
    label,
    onMore
}: {
    root: React.RefObject<HTMLDivElement | null>;
    loading: boolean;
    label: string;
    onMore: () => void;
}) {
    const sentinel = useRef<HTMLDivElement>(null);
    const latest = useRef(onMore);
    useEffect(() => {
        latest.current = onMore;
    });
    useEffect(() => {
        const node = sentinel.current;
        if (!node || typeof IntersectionObserver === "undefined") return;
        const watcher = new IntersectionObserver(
            (entries) => {
                if (entries.some((entry) => entry.isIntersecting)) latest.current();
            },
            { root: root.current, rootMargin: "120px" }
        );
        watcher.observe(node);
        return () => watcher.disconnect();
    }, [root]);
    return (
        <div ref={sentinel} className="px-1 pt-2">
            <Button size="xs" variant="ghost" className="w-full" disabled={loading} onClick={onMore}>
                {loading && <Loader2 className="size-3.5 shrink-0 animate-spin" />}
                {label}
            </Button>
        </div>
    );
}
