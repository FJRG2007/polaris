"use client";

/**
 * The remote itself, drawn from what the TV says it has: a key it lacks is not
 * drawn, rather than drawn dead. The device panel and the full-screen remote
 * (`/wall/remote/<id>`) are both this.
 *
 * A held arrow, volume or seek button repeats, one press at a time: the next is
 * not sent until the last one answered, so letting go stops it.
 */

import {
    ArrowDown,
    ArrowLeft,
    ArrowRight,
    ArrowUp,
    Captions,
    ChevronDown,
    ChevronUp,
    CornerDownLeft,
    CornerUpLeft,
    Delete,
    FastForward,
    Grid3x3,
    Hand,
    History,
    House,
    Info,
    Keyboard,
    Menu,
    Mic,
    Minus,
    MonitorSmartphone,
    Play,
    Plus,
    Power,
    Radio,
    Rewind,
    RotateCcw,
    Search,
    Settings,
    SkipBack,
    Sparkles,
    SkipForward,
    Square,
    TvMinimal,
    VolumeX,
    Volume2
} from "lucide-react";
import { usePlacesT } from "../use-places-t";
import * as kinds from "../../lib/device-kinds";
import { controlReason } from "./device-switch";
import { tvAppLogo } from "./tv-app-logos";
import { TvAppWordmark } from "./tv-app-logo";
import * as voice from "./tv-voice";
import { Button, Input, Select, cn } from "@polaris/ui";
import type { DeviceAction, DeviceCommand, DeviceView } from "../../lib/device-kinds";
import {
    useEffect,
    useRef,
    useState,
    type PointerEvent as ReactPointerEvent,
    type ReactNode
} from "react";

/** Sends it to the TV. Where the caller can tell, a press that did not land
 *  rejects or answers false. */
export type RemoteAct = (
    action: DeviceAction,
    command?: DeviceCommand
) => void | Promise<void | boolean>;

/** The keys a held button repeats. */
const REPEATS: ReadonlySet<kinds.TvKey> = new Set([
    "up",
    "down",
    "left",
    "right",
    "volume_up",
    "volume_down",
    "channel_up",
    "channel_down",
    "rewind",
    "forward",
    "backspace"
]);

/** What the computer keyboard sends while a remote is on screen. */
const SHORTCUTS: Readonly<Record<string, kinds.TvKey>> = {
    ArrowUp: "up",
    ArrowDown: "down",
    ArrowLeft: "left",
    ArrowRight: "right",
    Enter: "ok",
    Backspace: "back",
    Escape: "back",
    " ": "play_pause",
    h: "home",
    m: "mute",
    "+": "volume_up",
    "-": "volume_down",
    PageUp: "channel_up",
    PageDown: "channel_down",
    ...Object.fromEntries(
        Array.from({ length: 10 }, (_, n) => [String(n), `num_${n}` as kinds.TvKey])
    )
};

/** The apps drawn as keys; the rest are picked from a list. */
const APP_KEYS = 12;

/** Where a key already means something, so the remote leaves it alone. */
const OWN_KEYS =
    "input, textarea, select, [contenteditable]:not([contenteditable=false]), " +
    "[role=listbox], [role=menu], [role=slider], [role=combobox]";

/** The mounted remotes, newest last: only that one reads the keyboard. */
const remotes: symbol[] = [];

/** A swipe this far moves once; each further step moves again. */
const SWIPE_PX = 40;

function buzz(): void {
    if (typeof navigator !== "undefined" && "vibrate" in navigator) navigator.vibrate(12);
}

export function TvRemote({
    device,
    canControl,
    onAct,
    large = false,
    escapeBack = false,
    polaris,
    className
}: {
    device: DeviceView;
    canControl: boolean;
    onAct: RemoteAct;
    /** The Polaris key, first among the app keys, which the host draws only where Polaris TV runs. */
    polaris?: ReactNode;
    /** Escape is Back too: only where the remote is the whole page, since around
     *  any other it closes the panel or dialog. */
    escapeBack?: boolean;
    /** Bigger touch targets, and two columns in landscape. */
    large?: boolean;
    className?: string;
}) {
    const t = usePlacesT();
    const reason = controlReason(device, canControl, t);
    const disabled = reason !== "";
    const remote = kinds.tvRemoteOf(device.profile);
    const has = (key: kinds.TvKey) => remote.keys.has(key);
    const [touch, setTouch] = useState(false);
    const [typingOpen, setTypingOpen] = useState(false);
    const [text, setText] = useState("");
    const [listening, setListening] = useState<"off" | "starting" | "on">("off");
    const [voiceProblem, setVoiceProblem] = useState<string | null>(null);
    const capture = useRef<voice.VoiceCapture | null>(null);

    const act = useRef(onAct);
    act.current = onAct;
    /** Whether it landed. Never rejects: the screen already shows the refusal. */
    const tell = async (action: DeviceAction, command?: DeviceCommand): Promise<boolean> => {
        try {
            return (await act.current(action, command)) !== false;
        } catch {
            return false;
        }
    };
    const press = (key: kinds.TvKey) => tell("press", { action: "press", key });

    const held = useRef<ReturnType<typeof setTimeout> | null>(null);
    const release = () => {
        if (held.current) clearTimeout(held.current);
        held.current = null;
    };
    useEffect(() => release, []);
    const hold = (key: kinds.TvKey) => {
        release();
        buzz();
        let pending = press(key);
        if (!REPEATS.has(key)) return;
        const again = (delay: number) => {
            const timer = setTimeout(() => {
                void pending.then((landed) => {
                    if (held.current !== timer) return;
                    // A press that failed ends the hold: the error is on screen.
                    if (!landed) return release();
                    pending = press(key);
                    again(130);
                });
            }, delay);
            held.current = timer;
        };
        again(400);
    };

    const available = useRef(remote.keys);
    available.current = remote.keys;
    const holding = useRef(hold);
    holding.current = hold;
    const root = useRef<HTMLDivElement>(null);
    const [token] = useState(() => Symbol("tv-remote"));
    useEffect(() => {
        remotes.push(token);
        return () => void remotes.splice(remotes.indexOf(token), 1);
    }, [token]);
    const typed = useRef<(digit: string) => boolean>(() => false);
    useEffect(() => {
        if (disabled) return;
        // By its place on the keyboard: letting Shift go first turns "+" into "=".
        let down: string | null = null;
        const letGo = () => {
            if (down === null) return;
            down = null;
            release();
        };
        const onKey = (event: KeyboardEvent) => {
            if (event.ctrlKey || event.metaKey || event.altKey) return letGo();
            if (event.defaultPrevented || remotes.at(-1) !== token) return;
            const target = event.target instanceof Element ? event.target : null;
            if (target?.closest(OWN_KEYS)) return;
            // A dialog the remote is not part of is above it.
            const dialog = target?.closest("[role=dialog], [role=alertdialog]");
            if (dialog && !dialog.contains(root.current)) return;
            // Somebody who tabbed to a button presses that button. One that only
            // kept the focus from a click (the keyboard toggle, an app, the
            // power button) does not: Enter there still means OK.
            const tabbedTo = target?.closest("button, a");
            if ((event.key === "Enter" || event.key === " ") && tabbedTo?.matches(":focus-visible"))
                return;
            const key = SHORTCUTS[event.key.length === 1 ? event.key.toLowerCase() : event.key];
            if (!key) return;
            if (!available.current.has(key)) {
                if (!event.repeat && typed.current(event.key)) event.preventDefault();
                return;
            }
            event.preventDefault();
            // The hold repeats at the TV's pace; the keyboard's own is far faster.
            if (event.repeat) return;
            down = event.code;
            holding.current(key);
        };
        const onKeyUp = (event: KeyboardEvent) => {
            if (event.code === down) letGo();
        };
        // Escape is taken on the way down, before a panel around the remote
        // reads it as "close me"; every other key after whatever is under focus.
        const onEscape = (event: KeyboardEvent) => {
            if (event.key === "Escape") onKey(event);
        };
        const onOther = (event: KeyboardEvent) => {
            if (event.key !== "Escape") onKey(event);
        };
        if (escapeBack) window.addEventListener("keydown", onEscape, true);
        window.addEventListener("keydown", onOther);
        window.addEventListener("keyup", onKeyUp);
        window.addEventListener("blur", letGo);
        return () => {
            letGo();
            window.removeEventListener("keydown", onEscape, true);
            window.removeEventListener("keydown", onOther);
            window.removeEventListener("keyup", onKeyUp);
            window.removeEventListener("blur", letGo);
        };
    }, [disabled, escapeBack, token]);

    const button = (key: kinds.TvKey, icon: ReactNode, extra?: string) => {
        if (!has(key)) return null;
        const label = t(`devicePanel.tv.keys.${key}` as never);
        return (
            <Button
                key={key}
                type="button"
                variant="secondary"
                size="icon"
                disabled={disabled}
                title={reason || label}
                aria-label={label}
                onPointerDown={(event) => {
                    if (event.button !== 0) return;
                    // Focus stays off the pad, so Enter keeps meaning OK.
                    event.preventDefault();
                    hold(key);
                }}
                onPointerUp={release}
                onPointerLeave={release}
                onPointerCancel={release}
                onContextMenu={(event) => event.preventDefault()}
                // A held Enter would click as fast as the keyboard repeats.
                onKeyDown={(event) => {
                    if (event.repeat && event.key === "Enter") event.preventDefault();
                }}
                // A click with no pointer behind it is the keyboard's.
                onClick={(event) => {
                    if (event.detail === 0) void press(key);
                }}
                className={cn(
                    "shrink-0 touch-manipulation select-none active:scale-95 active:bg-primary active:text-primary-foreground",
                    large ? "size-14" : "size-10",
                    extra
                )}
            >
                {icon}
            </Button>
        );
    };

    const swipe = useRef<{ x: number; y: number; moved: boolean } | null>(null);
    const onTouchDown = (event: ReactPointerEvent<HTMLDivElement>) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        swipe.current = { x: event.clientX, y: event.clientY, moved: false };
    };
    const onTouchMove = (event: ReactPointerEvent<HTMLDivElement>) => {
        const from = swipe.current;
        if (!from || disabled) return;
        const x = event.clientX - from.x;
        const y = event.clientY - from.y;
        if (Math.max(Math.abs(x), Math.abs(y)) < SWIPE_PX) return;
        buzz();
        void press(Math.abs(x) > Math.abs(y) ? (x > 0 ? "right" : "left") : y > 0 ? "down" : "up");
        swipe.current = { x: event.clientX, y: event.clientY, moved: true };
    };
    const onTouchUp = () => {
        if (swipe.current && !swipe.current.moved && !disabled) {
            buzz();
            void press("ok");
        }
        swipe.current = null;
    };

    const apps =
        device.profile?.properties.find((entry) => entry.id === kinds.TV_PROPERTY.app) ?? null;
    // Apps with a logo take the keys first: a Roku lists channels by the hundred.
    // The remote's own settings key already opens Settings: one control, not two.
    const appKeys = (apps?.choices ?? [])
        .map(String)
        .filter((choice) => choice !== "settings" || !has("settings"))
        .sort((a, b) => Number(tvAppLogo(b) !== null) - Number(tvAppLogo(a) !== null));
    const inputs = kinds.TV_INPUT_KEYS.filter(has);
    const muted =
        device.profile?.properties.find((entry) => entry.id === kinds.TV_PROPERTY.muted)?.value ===
        true;
    const on = device.state === "on";
    const powerLabel = t("devicePanel.tv.power");
    const numbers = [1, 2, 3, 4, 5, 6, 7, 8, 9, 0]
        .map((n) => `num_${n}` as kinds.TvKey)
        .filter(has);
    const row = "flex flex-wrap items-center justify-center gap-3";
    const rocker = "flex flex-col items-center gap-2 rounded-2xl border border-border p-2";
    const icon = large ? "size-6" : "size-4";

    // Typed as it is written: what changed since the TV was last told goes out,
    // a deletion as backspaces and the rest as text, one after the other.
    // A piece that did not land leaves what the TV holds unknown: what was
    // queued behind it is dropped and the field starts over (`round`).
    const sent = useRef("");
    const round = useRef(0);
    const typing = useRef<Promise<unknown>>(Promise.resolve());
    const startOver = () => {
        round.current += 1;
        sent.current = "";
        setText("");
    };
    const queue = (work: () => Promise<boolean>) => {
        const mine = round.current;
        typing.current = typing.current.then(async () => {
            if (round.current !== mine) return;
            if (!(await work()) && round.current === mine) startOver();
        });
    };
    const typeLive = (next: string) => {
        setText(next);
        const before = sent.current;
        sent.current = next;
        let same = 0;
        while (same < before.length && same < next.length && before[same] === next[same]) same++;
        const deletes = has("backspace") ? before.length - same : 0;
        const added = next.slice(same);
        for (let n = 0; n < deletes; n++) queue(() => press("backspace"));
        // A digit the TV has a key for is pressed, so it also tunes channels;
        // everything between goes as text.
        for (const piece of added.split(/(\d)/)) {
            const key = `num_${piece}` as kinds.TvKey;
            if (/^\d$/.test(piece) && has(key)) queue(() => press(key));
            else
                for (let at = 0; at < piece.length; at += kinds.TV_TEXT_MAX) {
                    const part = piece.slice(at, at + kinds.TV_TEXT_MAX);
                    queue(() => tell("press", { action: "press", text: part }));
                }
        }
    };
    // A digit the TV has no key for still reaches it, as text.
    typed.current = (digit) => {
        if (!remote.text || !/^\d$/.test(digit)) return false;
        void tell("press", { action: "press", text: digit });
        return true;
    };
    const openKeyboard = (open: boolean) => {
        // Each time it opens it starts empty: the TV's field is its own.
        startOver();
        setTypingOpen(open);
    };
    const submitTyped = () => {
        buzz();
        queue(() => press(has("enter") ? "enter" : "ok"));
        // Typed and sent: the next words are new ones, after what is there.
        sent.current = "";
        setText("");
    };

    const microphone = voice.microphoneIssue();
    const listenedAt = useRef(0);
    useEffect(() => () => void capture.current?.stop(), []);
    const listen = async () => {
        if (capture.current) return capture.current.stop();
        if (listening !== "off") return;
        setVoiceProblem(null);
        setListening("starting");
        listenedAt.current = Date.now();
        buzz();
        try {
            capture.current = await voice.startVoice(
                (command) => tell("press", command),
                () => {
                    capture.current = null;
                    setListening("off");
                }
            );
            setListening("on");
        } catch (caught) {
            capture.current = null;
            setListening("off");
            // A TV that did not start listening is told by the screen already.
            if (caught instanceof Error && caught.message === "denied")
                setVoiceProblem(t("devicePanel.tv.voiceDenied"));
        }
    };
    /** Held and let go talks while held; a tap listens until the next tap. */
    const letGoOfMic = () => {
        if (capture.current && Date.now() - listenedAt.current > 700) void capture.current.stop();
    };
    const micReason =
        reason ||
        (microphone === "insecure"
            ? t("devicePanel.tv.voiceInsecure")
            : microphone === "unsupported"
              ? t("devicePanel.tv.voiceUnsupported")
              : "");
    const micLabel = t(listening === "off" ? "devicePanel.tv.voice" : "devicePanel.tv.voiceStop");

    return (
        <div
            ref={root}
            className={cn(
                "flex min-w-0 flex-col gap-4",
                large &&
                    "landscape:max-lg:grid landscape:max-lg:grid-cols-2 landscape:max-lg:items-start",
                className
            )}
            title={reason || undefined}
        >
            <div className="flex min-w-0 flex-col gap-4">
                <div className={row}>
                    <Button
                        type="button"
                        variant="secondary"
                        size="icon"
                        disabled={disabled}
                        title={reason || powerLabel}
                        aria-label={powerLabel}
                        aria-pressed={on}
                        onClick={() => {
                            buzz();
                            void tell(on ? "turn-off" : "turn-on");
                        }}
                        className={cn(large ? "size-14" : "size-10", on && "text-danger")}
                    >
                        <Power className={icon} />
                    </Button>
                    {button("input_pick", <MonitorSmartphone className={icon} />)}
                    {button("settings", <Settings className={icon} />)}
                    {button("search", <Search className={icon} />)}
                    {button("assistant", <Sparkles className={icon} />)}
                    {remote.voice && (
                        <Button
                            type="button"
                            variant={listening === "off" ? "secondary" : "primary"}
                            size="icon"
                            disabled={micReason !== ""}
                            aria-pressed={listening !== "off"}
                            title={micReason || micLabel}
                            aria-label={micLabel}
                            onPointerDown={(event) => {
                                if (event.button !== 0) return;
                                event.preventDefault();
                                void listen();
                            }}
                            onPointerUp={letGoOfMic}
                            onPointerCancel={letGoOfMic}
                            onContextMenu={(event) => event.preventDefault()}
                            onClick={(event) => {
                                if (event.detail === 0) void listen();
                            }}
                            className={cn(
                                "touch-manipulation select-none",
                                large ? "size-14" : "size-10",
                                listening === "on" && "animate-pulse"
                            )}
                        >
                            <Mic className={icon} />
                        </Button>
                    )}
                    {(remote.text || numbers.length > 0) && (
                        <Button
                            type="button"
                            variant={typingOpen ? "primary" : "secondary"}
                            size="icon"
                            disabled={disabled}
                            aria-pressed={typingOpen}
                            title={reason || t("devicePanel.tv.keyboard")}
                            aria-label={t("devicePanel.tv.keyboard")}
                            onClick={() => openKeyboard(!typingOpen)}
                            className={large ? "size-14" : "size-10"}
                        >
                            <Keyboard className={icon} />
                        </Button>
                    )}
                    <Button
                        type="button"
                        variant="secondary"
                        size="icon"
                        aria-pressed={touch}
                        title={t(touch ? "devicePanel.tv.dpad" : "devicePanel.tv.touchpad")}
                        aria-label={t(touch ? "devicePanel.tv.dpad" : "devicePanel.tv.touchpad")}
                        onClick={() => setTouch(!touch)}
                        className={large ? "size-14" : "size-10"}
                    >
                        {touch ? <Grid3x3 className={icon} /> : <Hand className={icon} />}
                    </Button>
                </div>

                {!on && (
                    <p className="text-center text-sm text-muted-foreground">
                        {t("devicePanel.tv.offHint")}
                    </p>
                )}

                <p
                    aria-live="polite"
                    className={cn(
                        "text-center text-sm",
                        voiceProblem ? "text-danger" : "text-muted-foreground",
                        listening === "off" && !voiceProblem && "sr-only"
                    )}
                >
                    {voiceProblem ??
                        (listening === "starting"
                            ? t("devicePanel.tv.voiceStarting")
                            : listening === "on"
                              ? t("devicePanel.tv.voiceListening")
                              : "")}
                </p>

                {typingOpen && (remote.text || numbers.length > 0) && (
                    <form
                        className="flex min-w-0 flex-col gap-2"
                        onSubmit={(event) => {
                            event.preventDefault();
                            submitTyped();
                        }}
                    >
                        {remote.text && (
                            <>
                                <Input
                                    value={text}
                                    onChange={(event) => typeLive(event.target.value)}
                                    onKeyDown={(event) => {
                                        // Deleting past what was typed here deletes on the TV.
                                        if (
                                            event.key === "Backspace" &&
                                            text === "" &&
                                            has("backspace")
                                        ) {
                                            event.preventDefault();
                                            queue(() => press("backspace"));
                                        }
                                    }}
                                    maxLength={kinds.TV_TEXT_MAX}
                                    disabled={disabled}
                                    autoFocus
                                    autoComplete="off"
                                    autoCapitalize="none"
                                    enterKeyHint="search"
                                    placeholder={t("devicePanel.tv.textPlaceholder")}
                                    aria-label={t("devicePanel.tv.textLabel")}
                                    className="min-w-0"
                                />
                                <p className="text-xs text-muted-foreground">
                                    {t("devicePanel.tv.textHint")}
                                </p>
                                <div className={row}>
                                    {button("backspace", <Delete className={icon} />)}
                                    {button("enter", <CornerDownLeft className={icon} />)}
                                </div>
                            </>
                        )}
                        {numbers.length > 0 && (
                            <div className="grid w-fit grid-cols-3 gap-2 self-center">
                                {numbers.map((key) =>
                                    button(
                                        key,
                                        <span className="text-lg tabular-nums">
                                            {key.slice(4)}
                                        </span>,
                                        key === "num_0" ? "col-start-2" : undefined
                                    )
                                )}
                            </div>
                        )}
                    </form>
                )}

                {touch ? (
                    <div
                        role="application"
                        aria-label={t("devicePanel.tv.touchpad")}
                        onPointerDown={onTouchDown}
                        onPointerMove={onTouchMove}
                        onPointerUp={onTouchUp}
                        onPointerCancel={() => (swipe.current = null)}
                        className={cn(
                            "flex w-full touch-none select-none items-center justify-center rounded-3xl border border-border bg-muted p-4 text-center text-sm text-muted-foreground",
                            large ? "h-64" : "h-44",
                            disabled && "opacity-50"
                        )}
                    >
                        {t("devicePanel.tv.touchHint")}
                    </div>
                ) : (
                    <div className="grid w-fit grid-cols-3 gap-2 self-center">
                        <span />
                        {button("up", <ArrowUp className={icon} />)}
                        <span />
                        {button("left", <ArrowLeft className={icon} />)}
                        {button(
                            "ok",
                            <span className="font-medium">{t("devicePanel.tv.ok")}</span>,
                            "rounded-full"
                        )}
                        {button("right", <ArrowRight className={icon} />)}
                        <span />
                        {button("down", <ArrowDown className={icon} />)}
                        <span />
                    </div>
                )}

                <div className={row}>
                    {button("back", <CornerUpLeft className={icon} />)}
                    {button("home", <House className={icon} />)}
                    {button("menu", <Menu className={icon} />)}
                </div>
            </div>

            <div className="flex min-w-0 flex-col gap-4">
                <div className="flex items-center justify-center gap-4">
                    {has("volume_up") && (
                        <div
                            className={rocker}
                            role="group"
                            aria-label={t("devicePanel.tv.volume")}
                        >
                            {button("volume_up", <Plus className={icon} />)}
                            <Volume2 className="size-4 text-muted-foreground" aria-hidden />
                            {button("volume_down", <Minus className={icon} />)}
                        </div>
                    )}
                    {button(
                        "mute",
                        <VolumeX className={icon} />,
                        muted ? "text-danger" : undefined
                    )}
                    {has("channel_up") && (
                        <div
                            className={rocker}
                            role="group"
                            aria-label={t("devicePanel.tv.channel")}
                        >
                            {button("channel_up", <ChevronUp className={icon} />)}
                            <TvMinimal className="size-4 text-muted-foreground" aria-hidden />
                            {button("channel_down", <ChevronDown className={icon} />)}
                        </div>
                    )}
                </div>

                <div className={row}>
                    {button("previous", <SkipBack className={icon} />)}
                    {button("rewind", <Rewind className={icon} />)}
                    {button("play_pause", <Play className={icon} />)}
                    {button("stop", <Square className={icon} />)}
                    {button("forward", <FastForward className={icon} />)}
                    {button("next", <SkipForward className={icon} />)}
                </div>

                <div className={row}>
                    {button("replay", <RotateCcw className={icon} />)}
                    {button("guide", <Menu className={icon} />)}
                    {button("info", <Info className={icon} />)}
                    {button("captions", <Captions className={icon} />)}
                    {button("last_channel", <History className={icon} />)}
                    {button("find_remote", <Radio className={icon} />)}
                </div>

                {has("red") && (
                    <div className={row} role="group" aria-label={t("devicePanel.tv.colors")}>
                        {(
                            [
                                ["red", "bg-danger"],
                                ["green", "bg-success"],
                                ["yellow", "bg-warning"],
                                ["blue", "bg-primary"]
                            ] as const
                        ).map(([key, color]) =>
                            button(key, <span className={cn("h-2 w-6 rounded-full", color)} />)
                        )}
                    </div>
                )}

                {(appKeys.length > 0 || polaris) && (
                    // Empty where the only key is Polaris's and this TV does not run it.
                    <div
                        className={cn(row, "empty:hidden")}
                        role="group"
                        aria-label={t("devicePanel.tv.apps")}
                    >
                        {polaris}
                        {apps &&
                            appKeys.slice(0, APP_KEYS).map((choice) => {
                                const logo = tvAppLogo(choice);
                                const name = logo?.name ?? kinds.profileValueText(apps, choice, t);
                                const current = choice === apps.value;
                                const open = () => {
                                    buzz();
                                    void tell("launch", { action: "launch", app: choice });
                                };
                                return logo || choice === "settings" ? (
                                    <Button
                                        key={choice}
                                        type="button"
                                        variant="secondary"
                                        disabled={disabled}
                                        onClick={open}
                                        aria-label={name}
                                        aria-pressed={current}
                                        title={reason || name}
                                        className={cn(
                                            "touch-manipulation select-none px-2 active:scale-95",
                                            large ? "h-12 w-28" : "h-10 w-24",
                                            current &&
                                                "ring-2 ring-primary ring-offset-2 ring-offset-background"
                                        )}
                                    >
                                        {logo ? (
                                            <TvAppWordmark logo={logo} large={large} />
                                        ) : (
                                            <Settings className={icon} />
                                        )}
                                    </Button>
                                ) : (
                                    <Button
                                        key={choice}
                                        type="button"
                                        variant={current ? "primary" : "secondary"}
                                        disabled={disabled}
                                        onClick={open}
                                        className={cn("max-w-40", large && "h-12")}
                                    >
                                        <span className="truncate">{name}</span>
                                    </Button>
                                );
                            })}
                        {apps && appKeys.length > APP_KEYS && (
                            <Select
                                value=""
                                placeholder={t("devicePanel.tv.appPlaceholder")}
                                disabled={disabled}
                                aria-label={t("devicePanel.tv.app")}
                                className="w-44 max-w-full"
                                options={appKeys.slice(APP_KEYS).map((choice) => ({
                                    value: choice,
                                    label: kinds.profileValueText(apps, choice, t)
                                }))}
                                onValueChange={(picked) => {
                                    if (picked)
                                        void tell("launch", { action: "launch", app: picked });
                                }}
                            />
                        )}
                    </div>
                )}

                {inputs.length > 0 && (
                    <div className={row} role="group" aria-label={t("devicePanel.tv.input")}>
                        {inputs.map((key) => (
                            <Button
                                key={key}
                                type="button"
                                variant="secondary"
                                disabled={disabled}
                                onClick={() => {
                                    buzz();
                                    void press(key);
                                }}
                                className={large ? "h-12" : undefined}
                            >
                                {t(`devicePanel.tv.keys.${key}` as never)}
                            </Button>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
}
