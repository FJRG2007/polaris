/**
 * Whether this computer is running out of processor, as the system reports it.
 *
 * A shared game is the heaviest thing a call does, at both ends: the sharer
 * encodes their screen at its own size and frame rate on top of the game, and a
 * viewer looking at it full size decodes every frame of it. On a machine that is
 * already busy, that is the whole computer slowing down - the mouse included -
 * not only the picture (BUG-0156). Neither side could tell before: the encoder
 * only blames the processor once it is dropping frames itself, and a viewer had
 * no signal at all.
 *
 * The browser's Compute Pressure API says it directly, for the whole machine:
 * "nominal", "fair", "serious" or "critical". The call reads it while one is
 * open, and the two places that cost the most give way while it says the
 * machine is strained - Automatic steps the sending rung down (`call-quality`),
 * and a screen somebody is watching asks for a copy the size of its tile rather
 * than the top one (`call-layer`).
 *
 * A browser without the API never reports strain, so nothing changes there.
 * https://developer.chrome.com/docs/web-platform/compute-pressure
 *
 * The viewer's own line is the other thing a big picture can overrun. On a slow,
 * lossy connection the video sent down it crowds out the sound riding the same
 * line, and the voices come out robotic. The call reads the incoming sound's
 * loss and concealment (`audioLinkTroubled`), and while it is breaking up the
 * tiles ask for lighter copies too (`layerStrained`). The media server can also
 * pause a video that does not fit at all - see `congestion_control` in the
 * compose file.
 */

/** The four states the API reports, mildest first. */
const STATES = ["nominal", "fair", "serious", "critical"] as const;
export type PressureState = (typeof STATES)[number];

/** How often the system is asked, in milliseconds. */
export const PRESSURE_SAMPLE_MS = 2_000;

/**
 * How long the machine has to stay calm before strain is lifted.
 *
 * Long on purpose. What eased the pressure is usually the call itself giving
 * way, so lifting it at the first calm reading would ask for the heavy picture
 * again, strain the machine again, and switch copies every few seconds - each
 * switch a fresh keyframe and a visible hitch.
 */
export const PRESSURE_RELEASE_MS = 120_000;

/** Whether a reported state is strain: the two the API names as the ones to
 *  shed work on. */
export function isStrained(state: PressureState | null): boolean {
    return state === "serious" || state === "critical";
}

/** One reading, narrowed to a state this module knows; anything else is no
 *  evidence. */
export function pressureStateOf(value: unknown): PressureState | null {
    return typeof value === "string" && (STATES as readonly string[]).includes(value)
        ? (value as PressureState)
        : null;
}

/**
 * The next strained flag after a reading, with the release held back.
 *
 * Pure so the hysteresis can be checked without a browser: strain starts on the
 * first strained reading and ends only once the machine has stayed calm for
 * `PRESSURE_RELEASE_MS`.
 */
export function nextStrain(
    held: { readonly strained: boolean; readonly calmSince: number | null },
    state: PressureState | null,
    now: number
): { strained: boolean; calmSince: number | null } {
    if (isStrained(state)) return { strained: true, calmSince: null };
    if (!held.strained) return { strained: false, calmSince: null };
    const calmSince = held.calmSince ?? now;
    if (now - calmSince >= PRESSURE_RELEASE_MS) return { strained: false, calmSince: null };
    return { strained: true, calmSince };
}

interface PressureRecordLike {
    readonly state?: unknown;
}

interface PressureObserverLike {
    observe(source: "cpu", options?: { sampleInterval?: number }): Promise<void>;
    disconnect(): void;
}

type PressureObserverCtor = new (callback: (records: readonly PressureRecordLike[]) => void) => PressureObserverLike;

let held: { strained: boolean; calmSince: number | null } = { strained: false, calmSince: null };
let link: { strained: boolean; calmSince: number | null; run: number } = { strained: false, calmSince: null, run: 0 };
let observer: PressureObserverLike | null = null;
const listeners = new Set<(strained: boolean) => void>();

/** Tell every listener when what the tiles should do has changed. */
function settle(before: boolean): void {
    const now = layerStrained();
    if (now !== before) for (const listener of [...listeners]) listener(now);
}

function take(state: PressureState | null): void {
    const before = layerStrained();
    held = nextStrain(held, state, Date.now());
    settle(before);
}

function start(): void {
    if (observer) return;
    const Ctor = (globalThis as { PressureObserver?: PressureObserverCtor }).PressureObserver;
    if (typeof Ctor !== "function") return;
    try {
        const made = new Ctor((records) => {
            const last = records[records.length - 1];
            take(pressureStateOf(last?.state));
        });
        observer = made;
        // Refused where the source is missing or a policy forbids it: no
        // evidence, so the call behaves exactly as it did without the API.
        made.observe("cpu", { sampleInterval: PRESSURE_SAMPLE_MS }).catch(() => {
            if (observer === made) observer = null;
            made.disconnect();
        });
    } catch {
        observer = null;
    }
}

function stop(): void {
    observer?.disconnect();
    observer = null;
    held = { strained: false, calmSince: null };
    link = { strained: false, calmSince: null, run: 0 };
}

/** Whether the machine is strained right now. False where it is not watched. */
export function machineStrained(): boolean {
    return held.strained;
}

/**
 * Whether the tiles should ask for lighter copies: the machine is short of
 * processor, or this browser's own line is losing the call's sound.
 */
export function layerStrained(): boolean {
    return held.strained || link.strained;
}

/** What the incoming sound has added up to so far, over every remote voice. */
export interface AudioIn {
    readonly lost: number;
    readonly received: number;
    /** Samples played back as a guess because the real ones did not arrive,
     *  silence the far end chose not to send left out. */
    readonly concealed: number;
    readonly samples: number;
}

/** One entry of a receiver's stats report, narrowed to what is read here. */
export interface AudioInStatEntry {
    readonly type?: string;
    readonly kind?: string;
    readonly packetsLost?: number;
    readonly packetsReceived?: number;
    readonly concealedSamples?: number;
    readonly silentConcealedSamples?: number;
    readonly totalSamplesReceived?: number;
}

/** The incoming-sound totals in one stats report. */
export function audioInFrom(entries: Iterable<AudioInStatEntry>): AudioIn {
    let lost = 0;
    let received = 0;
    let concealed = 0;
    let samples = 0;
    for (const entry of entries) {
        if (entry.type !== "inbound-rtp" || entry.kind !== "audio") continue;
        lost += Math.max(0, entry.packetsLost ?? 0);
        received += entry.packetsReceived ?? 0;
        concealed += Math.max(0, (entry.concealedSamples ?? 0) - (entry.silentConcealedSamples ?? 0));
        samples += entry.totalSamplesReceived ?? 0;
    }
    return { lost, received, concealed, samples };
}

/** Share of the sound's packets lost on the way in that is trouble. Opus with
 *  RED rides out a few percent; past this a voice starts to break up. */
export const LINK_LOSS = 0.05;
/** Share of the sound played back as a guess that is trouble: the robotic
 *  voice somebody on a lossy line hears. */
export const LINK_CONCEALED = 0.08;
/** Below this many packets (about two seconds of one voice) a reading says
 *  nothing either way. */
const LINK_MIN_PACKETS = 100;
const LINK_MIN_SAMPLES = 96_000;

/** Whether the sound that came in between two readings was breaking up. */
export function audioLinkTroubled(before: AudioIn, now: AudioIn): boolean {
    const lost = now.lost - before.lost;
    const expected = lost + (now.received - before.received);
    if (expected >= LINK_MIN_PACKETS && lost / expected >= LINK_LOSS) return true;
    const samples = now.samples - before.samples;
    const concealed = now.concealed - before.concealed;
    return samples >= LINK_MIN_SAMPLES && concealed / samples >= LINK_CONCEALED;
}

/** Troubled readings in a row before the line counts as strained: one bad
 *  moment on a good line is not a reason to blur everybody. */
export const LINK_TROUBLED_RUN = 2;

/**
 * The next line-strain state after a reading. Starts after `LINK_TROUBLED_RUN`
 * troubled readings in a row and, like the machine's, ends only after
 * `PRESSURE_RELEASE_MS` without trouble - what fixed the line was usually the
 * lighter copies themselves.
 */
export function nextLinkStrain(
    was: { readonly strained: boolean; readonly calmSince: number | null; readonly run: number },
    troubled: boolean,
    now: number
): { strained: boolean; calmSince: number | null; run: number } {
    const run = troubled ? was.run + 1 : 0;
    // Once strained, any troubled reading keeps it so; before, it takes a run.
    const counts = troubled && (was.strained || run >= LINK_TROUBLED_RUN);
    return { ...nextStrain(was, counts ? "serious" : "nominal", now), run };
}

/** Report one reading of the incoming sound; the call does this on a timer. */
export function reportLink(troubled: boolean): void {
    const before = layerStrained();
    link = nextLinkStrain(link, troubled, Date.now());
    settle(before);
}

/**
 * Be told when strain starts or ends. The system is only watched while somebody
 * is listening - a call is open - and is let go with the last listener.
 */
export function watchPressure(listener: (strained: boolean) => void): () => void {
    listeners.add(listener);
    start();
    return () => {
        listeners.delete(listener);
        if (listeners.size === 0) stop();
    };
}
