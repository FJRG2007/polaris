/**
 * Sharing a screen or a window, for a call's screen share and a clip recording.
 *
 * Electron has no picker of its own for `getDisplayMedia`. The dashboard draws
 * one in its own design: it asks this app for the screens and windows with a
 * picture of each (`shareSources`), the person picks one there, and the pick is
 * handed back (`chooseShare`) just before the page calls `getDisplayMedia`,
 * which then shares exactly that, with this computer's sound on Windows when
 * the box was ticked.
 *
 * Where macOS offers its system picker, that is what is shown and the page
 * gets no list. A page older than the picker, or a request with no pick in
 * front of it, gets the native dialog that came before; on Linux under Wayland
 * the desktop's own portal has already asked, and hands back the one source
 * that was picked. Only the configured Polaris may ask, and dismissing any of
 * them shares nothing.
 */

import { perfEvent } from "./perf-watch";
import { allowPermission } from "./permissions";
import type { ShareSource, ShareSources } from "@/shared/bridge";
import {
    BrowserWindow,
    desktopCapturer,
    dialog,
    session,
    webContents,
    type DesktopCapturerSource,
    type Streams,
    type WebFrameMain
} from "electron";

/** How many sources the dialog offers: every screen, then windows up to this. */
const MAX_CHOICES = 12;
const MAX_LABEL = 60;
/** How many windows the page's picker lists. */
const MAX_WINDOWS = 40;
const THUMBNAIL = { width: 320, height: 180 };
/** How long a pick waits for the `getDisplayMedia` it was made for. */
const PICK_MS = 15_000;
/** How long the windows' icons are kept before they are read again. Reading
 *  them costs a lookup per window on every listing, and an icon rarely changes. */
const ICONS_MS = 60_000;

/** The source ids `desktopCapturer` hands out: `screen:0:0`, `window:1234:0`. */
export const SOURCE_ID = /^(screen|window):[\w-]+:\d+$/;

/** Sound can be captured with a share only on Windows (system loopback). */
const SOUND = process.platform === "win32";

let pick: { readonly id: string; readonly sound: boolean; readonly until: number; } | null = null;

/** What the last listing saw of each source, so a pick from the page's picker
 *  is shared without listing everything again, and the icons are reused. */
let known = new Map<string, { readonly name: string; readonly displayId: string; readonly icon: string | null; }>();
let iconsReadAt = 0;

/** Bumped by a pick: a listing still on its way when somebody chooses is not
 *  turned into pictures, since nobody will see them and the encoding would land
 *  on the main process right as the share starts. */
let generation = 0;
/** Listings on their way, by what was asked, so a tab switch and a refresh
 *  that overlap share one capture instead of filming every window twice. */
const inflight = new Map<string, Promise<DesktopCapturerSource[] | null>>();
/** The capture before this one: captures run one after another, never side by
 *  side. Two at once cost the main process both of them at the same moment
 *  (element-hq/element-web#34956: overlapping `getSources` stall the app). */
let queue: Promise<unknown> = Promise.resolve();
/** What a capture answered and when, by what was asked: the names read when
 *  the call mounts and those read when the picker opens a moment later are one
 *  capture, not two. */
const recent = new Map<string, { readonly at: number; readonly sources: DesktopCapturerSource[]; }>();
/** How long a capture's answer is reused for the same question. */
const RECENT_MS = 2_000;
/** A picture round of the windows that held the main process this long marks
 *  the machine as one where filming windows freezes the app (BUG-0397:
 *  7-12 s a round on Windows with software compositing). */
const SLOW_MS = 2_500;
/** How long, after such a round, the windows are listed by name only. */
const SLOW_COOLDOWN_MS = 5 * 60_000;
/** Until when windows get no pictures or icons; 0 while capturing is quick. */
let slowUntil = 0;
/** How long a capture is waited for, from its turn, before the page is
 *  answered with nothing: one that never ends (seen with window icons on
 *  some Macs, nepriyatelev/tolki#135) cannot hold the picker open on it. */
const ANSWER_MS = 8_000;
/** How long a capture the page stopped waiting for still holds the next one
 *  back: a late one is let finish before another starts, and one that never
 *  ends is let go of after this. */
const HOLD_MS = 30_000;
/** How many sources are turned into pictures before the main process is let
 *  go for a turn: encoding forty at once held it for one long stretch. */
const SHAPE_CHUNK = 8;

/** One capture, in turn after any before it; the same question asked while it
 *  waits or runs, or answered a moment ago, shares that answer. Null when it
 *  has not answered within `ANSWER_MS` of its turn; the next capture still
 *  waits for it to end, up to `HOLD_MS`, so a late one never overlaps another
 *  and one that never ends does not hold every listing after it. */
function capture(options: Parameters<typeof desktopCapturer.getSources>[0], now = Date.now()): Promise<DesktopCapturerSource[] | null> {
    const key = JSON.stringify(options);
    const pending = inflight.get(key);
    if (pending) return pending;
    const answered = recent.get(key);
    if (answered && now - answered.at < RECENT_MS) return Promise.resolve(answered.sources);
    const turn = queue.then(() => ({ began: Date.now(), asked: desktopCapturer.getSources(options) }));
    queue = turn.then(({ asked }) => within(asked, HOLD_MS)).catch(() => undefined);
    const started = turn
        .then(async ({ began, asked }) => {
            const sources = await within(asked, ANSWER_MS);
            const took = Date.now() - began;
            const windowPictures = options.types.includes("window") && options.thumbnailSize !== undefined && options.thumbnailSize.width > 0;
            if (windowPictures && (!sources || took >= SLOW_MS)) slowUntil = Date.now() + SLOW_COOLDOWN_MS;
            if (!sources) return null;
            recent.set(key, { at: Date.now(), sources });
            return sources;
        })
        .finally(() => inflight.delete(key));
    inflight.set(key, started);
    return started;
}

/** `promise`, or null once `ms` passed without it. */
function within<T>(promise: Promise<T>, ms: number): Promise<T | null> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => (timer = setTimeout(() => resolve(null), ms)));
    return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

/** Whether windows are listed without pictures for now: an earlier picture
 *  round of them held the main process (`SLOW_MS`). */
export function windowPicturesPaused(now = Date.now()): boolean {
    return now < slowUntil;
}

const yieldTurn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve));

/** This app's own helper windows - the voice widget, the drawing overlay. They
 *  are kept out of captures already, so offering one in the picker offers a
 *  blank tile somebody could only pick by mistake. */
const hidden = new Set<string>();

/** Keep one of this app's windows out of the picker for as long as it lives. */
export function hideFromSharing(window: { getMediaSourceId(): string; once(event: "closed", listener: () => void): unknown; }): void {
    const id = window.getMediaSourceId();
    hidden.add(id);
    window.once("closed", () => hidden.delete(id));
}

/** What is being shared now, for drawing on it: the source and its display. */
let shared: { readonly id: string; readonly displayId: string; } | null = null;

export function sharedSource(): { readonly id: string; readonly displayId: string; } | null {
    return shared;
}

/** The share the page was drawing on ended. */
export function endShare(): void {
    shared = null;
}

function label(source: DesktopCapturerSource): string {
    const name = source.name.trim() || (source.id.startsWith("screen:") ? "Screen" : "Window");
    return name.length > MAX_LABEL ? `${name.slice(0, MAX_LABEL - 3)}...` : name;
}

/** The screens and windows, each with a small picture, for the page's picker.
 *  Null where the system's own picker is the one to use.
 *
 *  Listing alone costs most of a second on Windows (measured: 0.6-1.0 s for
 *  16 sources, 1.1-1.7 s with pictures and icons), so the picker opens at once
 *  and asks twice: names first (`thumbnails: false`), pictures right after.
 *
 *  Pictures are taken of one kind at a time (`kind`): the tab on screen. Filming
 *  every window to draw the Entire Screen tab, and every screen to draw the
 *  Applications one, was most of the work - and on Windows each capture stalls
 *  the compositor, which is the pointer freezing while the picker is open. */
export async function listShareSources(
    { thumbnails: wanted = true, kind }: { readonly thumbnails?: boolean; readonly kind?: ShareSource["kind"]; } = {},
    now = Date.now()
): Promise<ShareSources | null> {
    if (process.platform === "darwin") return null;
    const types: ("screen" | "window")[] = kind ? [kind] : ["screen", "window"];
    // On a machine where filming the windows froze the app, they are listed by
    // name for a while; the screens keep their pictures, which are cheap.
    const thumbnails = wanted && !(kind !== "screen" && windowPicturesPaused(now));
    // The picker takes the pictures again every few seconds while it is open;
    // the icons are read only on the first of those and then once a minute.
    const icons = thumbnails && kind !== "screen" && now - iconsReadAt >= ICONS_MS;
    const asked = generation;
    const sources = await capture(
        thumbnails
            ? { types, thumbnailSize: THUMBNAIL, ...(icons ? { fetchWindowIcons: true } : {}) }
            : { types, thumbnailSize: { width: 0, height: 0 } },
        now
    );
    if (!sources) return null;
    if (icons) iconsReadAt = now;
    const screens = sources.filter((source) => source.id.startsWith("screen:"));
    const windows = sources
        .filter((source) => !source.id.startsWith("screen:") && !hidden.has(source.id))
        .slice(0, MAX_WINDOWS);
    // Names always; pictures only while nobody has picked since this was asked.
    const shape = (source: DesktopCapturerSource, pictures: boolean): ShareSource => ({
        id: source.id,
        name: source.name.trim().slice(0, 200),
        kind: source.id.startsWith("screen:") ? "screen" : "window",
        thumbnail: !pictures || source.thumbnail.isEmpty() ? null : `data:image/jpeg;base64,${source.thumbnail.toJPEG(70).toString("base64")}`,
        icon: pictures && source.appIcon && !source.appIcon.isEmpty()
            ? source.appIcon.resize({ width: 32 }).toDataURL()
            : (known.get(source.id)?.icon ?? null)
    });
    // Screens first, then windows, a few at a time.
    const shaped: ShareSource[] = [];
    for (const [index, source] of [...screens, ...windows].entries()) {
        if (thumbnails && index > 0 && index % SHAPE_CHUNK === 0) await yieldTurn();
        shaped.push(shape(source, thumbnails && asked === generation));
    }
    const listed = new Map(
        shaped.map((source, index) => [
            source.id,
            { name: source.name, displayId: [...screens, ...windows][index]?.display_id ?? "", icon: source.icon }
        ])
    );
    // A listing of one kind leaves what is known of the other as it was.
    known = kind
        ? new Map([...[...known].filter(([id]) => !id.startsWith(`${kind}:`)), ...listed])
        : listed;
    return { sources: shaped, sound: SOUND };
}

/** What a share is handed: a listed source, or what the picker saw of one. */
type Chosen = Pick<DesktopCapturerSource, "id" | "name" | "display_id">;

/** Remember what the page's picker chose, for the request that follows it. */
export function chooseShare(id: string, sound: boolean, now = Date.now()): void {
    generation += 1;
    pick = { id, sound: sound && SOUND, until: now + PICK_MS };
}

/** The source the person picked, or null when they picked none. */
async function choose(frame: WebFrameMain | null): Promise<{ source: Chosen; sound: boolean; } | null> {
    // A pick stays until a share starts from it or it runs out, so the
    // page's retry without sound, after one with sound failed, shares the
    // same source instead of opening the old dialog. A source the picker
    // listed is shared as it was listed: listing everything again costs most
    // of a second on Windows, right at the press on Share.
    const picked = pick && pick.until > Date.now() ? pick : null;
    const seen = picked ? known.get(picked.id) : undefined;
    if (picked && seen) return { source: { id: picked.id, name: seen.name, display_id: seen.displayId }, sound: picked.sound };

    // Through `capture`, so it waits its turn and gives up: a listing that never
    // ends must not leave the page's `getDisplayMedia` unanswered (BUG-0493).
    const sources = await capture({ types: ["screen", "window"], thumbnailSize: { width: 0, height: 0 } });
    if (!sources) perfEvent("share", { step: "list", result: "timeout" });
    if (!sources || sources.length === 0) return null;
    if (picked) {
        const source = sources.find((candidate) => candidate.id === picked.id);
        // A window closed between the pick and the request: nothing is shared
        // rather than something else.
        return source ? { source, sound: picked.sound } : null;
    }

    if (process.platform === "linux" && sources.length === 1) return sources[0] ? { source: sources[0], sound: false } : null;

    const screens = sources.filter((source) => source.id.startsWith("screen:"));
    const windows = sources.filter((source) => !source.id.startsWith("screen:") && !hidden.has(source.id));
    const offered = [...screens, ...windows].slice(0, Math.max(MAX_CHOICES, screens.length));
    const contents = frame ? webContents.fromFrame(frame) : undefined;
    const parent = contents ? BrowserWindow.fromWebContents(contents) : null;
    const options = {
        type: "none" as const,
        title: "Share",
        message: "Choose what to share",
        buttons: [...offered.map(label), "Cancel"],
        cancelId: offered.length,
        defaultId: 0,
        noLink: false
    };
    const { response } = parent ? await dialog.showMessageBox(parent, options) : await dialog.showMessageBox(options);
    const source = offered[response];
    return source ? { source, sound: false } : null;
}

export function installScreenShare(server: () => string | null): void {
    session.defaultSession.setDisplayMediaRequestHandler(
        (request, callback) => {
            const refuse = () => (callback as (streams: Streams | null) => void)(null);
            if (!request.videoRequested || !allowPermission("display-capture", request.securityOrigin, server())) {
                refuse();
                return;
            }
            shared = null;
            // Each step is written to `perf.log`, so a share that stops short
            // says where.
            const began = Date.now();
            perfEvent("share", { step: "asked", picked: pick !== null, sound: pick?.sound ?? false });
            choose(request.frame).then(
                (chosen) => {
                    const kind = chosen ? (chosen.source.id.split(":")[0] ?? "") : "nothing";
                    perfEvent("share", { step: "answered", result: kind, ms: Date.now() - began });
                    if (!chosen) {
                        refuse();
                        return;
                    }
                    pick = null;
                    shared = { id: chosen.source.id, displayId: chosen.source.display_id };
                    callback({
                        video: { id: chosen.source.id, name: chosen.source.name },
                        ...(chosen.sound && request.audioRequested ? { audio: "loopback" as const } : {})
                    });
                },
                (caught: unknown) => {
                    perfEvent("share", { step: "answered", result: "error", ms: Date.now() - began });
                    console.error("[screen-share]", caught);
                    refuse();
                }
            );
        },
        { useSystemPicker: true }
    );
}
