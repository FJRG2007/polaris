/**
 * What a phone app's WebView spends its time on, kept on the phone until
 * somebody asks for it (BUG-0348).
 *
 * "The app lags" arrives with no numbers, and the phone it lags on cannot be
 * plugged into anything: nobody here gets a USB cable or a terminal. So inside
 * the phone apps (`<html data-phone-app>`, `phone-app-mark.ts`) this records
 * the few things that explain a lagging screen, into a ring of the last
 * `RING_SIZE` entries:
 *
 * - main-thread work long enough to delay a tap (long tasks, and long
 *   animation frames where the WebView reports them, with the script to blame);
 * - taps and keys that took long to show a response (event timing - INP);
 * - frames dropped while a finger is on the screen or the page scrolls,
 *   measured by a frame loop that only runs during that gesture;
 * - requests that took longer than `SLOW_FETCH_MS`, with the protocol they used;
 * - the server-sent streams open right now, and the protocol of the origin they
 *   share: over HTTP/1.1 each holds one of the six connections a WebView allows.
 *
 * Nothing leaves the phone on its own. The person sends one report from the
 * app's General settings and it lands in Polaris' own Telemetry project, where
 * an administrator reads it. A browser that is not the phone app records nothing.
 */

export type PerfKind = "task" | "frame" | "input" | "gesture" | "fetch";

export interface PerfRecord {
    readonly kind: PerfKind;
    /** Milliseconds since the document started. */
    readonly at: number;
    readonly duration: number;
    /** What it was: the event name, the request's path, the script to blame. */
    readonly label: string;
    /** The address the screen showed when it happened. */
    readonly path: string;
    /** Frames dropped during a gesture. */
    readonly dropped?: number;
    /** The protocol a slow request used ("h2", "http/1.1"). */
    readonly protocol?: string;
}

export interface OpenStream {
    readonly path: string;
    readonly openedAt: number;
}

export interface PhonePerfReport {
    readonly path: string;
    readonly protocol: string;
    readonly uptimeMs: number;
    readonly screen: { readonly width: number; readonly height: number; readonly ratio: number };
    readonly memoryMb: number | null;
    readonly cores: number | null;
    readonly records: readonly PerfRecord[];
    readonly streams: readonly OpenStream[];
}

export const RING_SIZE = 200;
export const MAX_STREAMS = 20;
/** Under this a response to a tap still reads as immediate. */
const SLOW_INPUT_MS = 100;
export const SLOW_FETCH_MS = 1000;
/** A gesture ends this long after its last touch or scroll. */
const GESTURE_IDLE_MS = 800;
/** A frame this much longer than the display's interval counts what it skipped. */
const FRAME_MS = 1000 / 60;

/** Adds `record` to `ring`, dropping the oldest past `limit`. Mutates and returns `ring`. */
export function remember(ring: PerfRecord[], record: PerfRecord, limit: number = RING_SIZE): PerfRecord[] {
    ring.push(record);
    if (ring.length > limit) ring.splice(0, ring.length - limit);
    return ring;
}

/** Frames a gap between two painted frames skipped, at 60 Hz. */
export function framesDropped(gapMs: number): number {
    return Math.max(0, Math.round(gapMs / FRAME_MS) - 1);
}

/** Only a server path: no origin, no query, no fragment - those can carry ids nobody asked to send. */
export function pathOnly(url: string, base: string): string {
    try {
        return new URL(url, base).pathname.slice(0, 200);
    } catch {
        return "";
    }
}

const ring: PerfRecord[] = [];
const streams = new Map<EventSource, OpenStream>();
let installed = false;

function here(): string {
    return window.location.pathname.slice(0, 200);
}

function note(record: Omit<PerfRecord, "path">): void {
    remember(ring, { ...record, at: Math.round(record.at), duration: Math.round(record.duration), path: here() });
}

/** The protocol this document reached the server over - the one the streams share. */
function documentProtocol(): string {
    const navigation = performance.getEntriesByType?.("navigation")[0] as PerformanceNavigationTiming | undefined;
    return navigation?.nextHopProtocol ?? "";
}

function observe(type: string, read: (entry: PerformanceEntry) => void, options: PerformanceObserverInit = {}): void {
    if (!PerformanceObserver.supportedEntryTypes?.includes(type)) return;
    try {
        new PerformanceObserver((list) => list.getEntries().forEach(read)).observe({ type, buffered: true, ...options });
    } catch {
        // An entry type the WebView lists but refuses: nothing to record.
    }
}

/** Counts frames dropped while a finger is down or the page scrolls; idle otherwise. */
function watchGestures(): void {
    let frame = 0;
    let last = 0;
    let started = 0;
    let lastInput = 0;
    let dropped = 0;
    let kind = "";

    const tick = (now: number) => {
        if (last) dropped += framesDropped(now - last);
        last = now;
        if (now - lastInput > GESTURE_IDLE_MS) {
            if (dropped > 0) note({ kind: "gesture", at: started, duration: now - started, label: kind, dropped });
            frame = 0;
            return;
        }
        frame = requestAnimationFrame(tick);
    };
    const begin = (event: Event) => {
        lastInput = performance.now();
        if (frame) return;
        started = lastInput;
        last = 0;
        dropped = 0;
        kind = event.type === "scroll" ? "scroll" : "touch";
        frame = requestAnimationFrame(tick);
    };
    for (const type of ["pointerdown", "pointermove", "wheel", "scroll"])
        window.addEventListener(type, begin, { capture: true, passive: true });
}

/** Keeps the set of server-sent streams open right now, whoever opened them. */
function watchStreams(): void {
    const Native = window.EventSource;
    if (!Native) return;
    class Counted extends Native {
        constructor(url: string | URL, init?: EventSourceInit) {
            super(url, init);
            if (streams.size < MAX_STREAMS)
                streams.set(this, { path: pathOnly(String(url), window.location.href), openedAt: Math.round(performance.now()) });
        }
        override close(): void {
            streams.delete(this);
            super.close();
        }
    }
    window.EventSource = Counted;
}

/** Starts recording, once, and only inside a phone app. */
export function installPhonePerf(): void {
    if (installed || typeof window === "undefined" || !document.documentElement.hasAttribute("data-phone-app")) return;
    installed = true;
    observe("longtask", (entry) => note({ kind: "task", at: entry.startTime, duration: entry.duration, label: entry.name }));
    observe("long-animation-frame", (entry) => {
        const scripts = (entry as PerformanceEntry & { scripts?: { sourceURL?: string; invoker?: string; duration: number }[] }).scripts ?? [];
        const worst = scripts.reduce<(typeof scripts)[number] | null>((top, script) => (!top || script.duration > top.duration ? script : top), null);
        const label = worst ? `${worst.invoker ?? ""} ${pathOnly(worst.sourceURL ?? "", window.location.href)}`.trim() : "";
        note({ kind: "frame", at: entry.startTime, duration: entry.duration, label });
    });
    observe(
        "event",
        (entry) => {
            if (entry.duration >= SLOW_INPUT_MS) note({ kind: "input", at: entry.startTime, duration: entry.duration, label: entry.name });
        },
        { durationThreshold: SLOW_INPUT_MS } as PerformanceObserverInit
    );
    observe("resource", (entry) => {
        if (entry.duration < SLOW_FETCH_MS) return;
        const resource = entry as PerformanceResourceTiming;
        note({
            kind: "fetch",
            at: entry.startTime,
            duration: entry.duration,
            label: pathOnly(entry.name, window.location.href),
            protocol: resource.nextHopProtocol ?? ""
        });
    });
    watchGestures();
    watchStreams();
}

/** Whether this page is recording - only inside a phone app. */
export function phonePerfActive(): boolean {
    return installed;
}

/** Everything recorded so far, ready to send. */
export function phonePerfReport(): PhonePerfReport {
    const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
    return {
        path: here(),
        protocol: documentProtocol().slice(0, 20),
        uptimeMs: Math.round(performance.now()),
        screen: { width: window.innerWidth, height: window.innerHeight, ratio: window.devicePixelRatio || 1 },
        memoryMb: typeof memory === "number" ? Math.round(memory * 1024) : null,
        cores: navigator.hardwareConcurrency || null,
        records: ring.slice(),
        streams: [...streams.values()]
    };
}

export interface PerfSummary {
    readonly kind: PerfKind;
    readonly count: number;
    readonly worstMs: number;
    readonly dropped: number;
}

/** One line per kind of record: how many, the worst, and the frames dropped. */
export function summarizePerf(records: readonly PerfRecord[]): PerfSummary[] {
    const byKind = new Map<PerfKind, PerfSummary>();
    for (const record of records) {
        const was = byKind.get(record.kind) ?? { kind: record.kind, count: 0, worstMs: 0, dropped: 0 };
        byKind.set(record.kind, {
            kind: record.kind,
            count: was.count + 1,
            worstMs: Math.max(was.worstMs, record.duration),
            dropped: was.dropped + (record.dropped ?? 0)
        });
    }
    return [...byKind.values()];
}
