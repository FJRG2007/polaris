"use client";

/**
 * Running the microphone through a filter before it leaves the browser.
 *
 * The browser's own noise suppression handles a fan and a hiss. It does not
 * handle the cases people actually complain about - a keyboard, a dog, somebody
 * else's conversation in the same room - because it is a signal processor with
 * no idea what a voice is. A model does, and there are free ones small enough to
 * run on every frame of a call:
 *
 * - **GTCRN** (MIT, Rong Xiaobin): a small recurrent network, and the better of
 *   the two by a clear margin on noise that comes and goes.
 * - **RNNoise** (Xiph, BSD): the one Jitsi ships, older and lighter, and the
 *   fallback when the first will not start - a browser without the wasm features
 *   it wants is a browser that should still get something.
 *
 * Both are ordinary AudioWorklets over a wasm binary served from this origin, so
 * nothing about a call reaches anybody else and there is no account, key or
 * quota anywhere in it. The cost is a fraction of one core; the assets are a few
 * hundred kilobytes and are only fetched when somebody turns this on.
 *
 * A processed track is a *different* track: the graph ends at a
 * MediaStreamAudioDestinationNode, and what the call sends is the track that
 * comes out of it. Everything the raw microphone track was for - muting, the
 * device it came from, stopping it at the end - still refers to the raw one, so
 * both are handed back and both have to be let go of.
 *
 * A licensed filter can take the place of the free ones - see `krispModule` -
 * because a paid model is somebody's decision to make and not this file's.
 */

/** Where the staged worklets and models are served from. */
const ASSETS = "/audio";

/**
 * The models, fetched at the moment somebody turns the filter on.
 *
 * Imported here rather than at the top of the file because the package declares
 * `class ... extends AudioWorkletNode` as it loads, and `AudioWorkletNode` is a
 * browser global. A "use client" module is still executed on the server to render
 * the first HTML, so a static import throws there - and it throws for every page
 * that reaches this file through an import chain, whether or not anybody is in a
 * call. That is a 500 on a screen with no microphone on it.
 */
function suppressors() {
    return import("@sapphi-red/web-noise-suppressor");
}

/** The models want 48 kHz, which is what a call runs at anyway. Asked for
 *  explicitly so the graph is never built at a rate the model cannot use. */
import { micGain } from "./mic-gain";
import { isHandheld } from "./handheld";
import { dbToGain, LEVELLER_START, rmsDb, stepLeveller } from "./mic-leveller";

const SAMPLE_RATE = 48_000;

/**
 * How much of the level the filter takes away is put back.
 *
 * A suppressor is not a fader, but it lowers what comes out all the same: it is
 * trained to leave speech and remove everything else, and "everything else"
 * includes the room tone under the speech and the tail of every word - and, on a
 * microphone that hears the voice badly, a good part of the voice. What arrives
 * at the other end is a voice that is cleaner and quieter, and the whole room
 * turning their speakers up is not a fix - it turns up everybody who did not
 * switch the filter on.
 *
 * So the level comes back here, on the way out, where it is one person's
 * microphone rather than everybody's ears. It used to be a fixed four decibels,
 * which is right for an average microphone and wrong for exactly the one
 * somebody is told is quiet; it is now measured after the model and brought
 * towards a speaking level - see `mic-leveller`. How often it is measured:
 */
const LEVEL_EVERY_MS = 100;

/**
 * What stops the lift from clipping.
 *
 * Gain on a signal that was already near full scale does not make it louder, it
 * squares off the peaks - and a squared-off peak is the crackle that sounds
 * worse than the quiet ever did. A limiter just under full scale catches those
 * and leaves everything under them untouched, which on speech is nearly all of
 * it.
 */
const LIMIT_DBFS = -1.5;

/** A microphone with something between it and the call. */
export interface FilteredMic {
    /** What to send. */
    readonly track: MediaStreamTrack;
    /** Let go of the graph. The raw track is the caller's to stop: this only
     *  undoes what it built. */
    readonly stop: () => Promise<void>;
    /** Which filter ended up running, for the line under the setting. Not always
     *  the one asked for: the better model can fail to start. `gain` is the
     *  graph that is only there to make a quiet microphone louder, with no model
     *  in it at all. */
    readonly using: "enhanced" | "light" | "licensed" | "gain";
    /**
     * Why the model somebody asked for is not the one running, or null when
     * nothing went wrong.
     *
     * Both loaders used to swallow their error whole - `catch { return null }` -
     * and that is how a deployment where the filter has never once started
     * looks identical to one where it works: the setting says enhanced, the
     * call is quieter, and there is nothing anywhere to read. Nobody could find
     * out why, including whoever wrote it.
     *
     * So the reason is kept. It is a browser's own message about a file on this
     * origin, not anything about the person, and it is what turns "noise
     * suppression is off" into something somebody can act on.
     */
    readonly problem: string | null;
    /**
     * Change how loud this microphone goes out, on the graph that is running.
     *
     * A change of the volume setting during a call used to wait for the next
     * time the graph was built - a different microphone, a different noise
     * setting, the next call - so somebody told they were quiet moved the slider
     * and nothing happened. Ramped, because a step in gain is a click.
     */
    readonly setGain: (gain: number) => void;
    /**
     * Be told, once, that the graph has stopped making sound.
     *
     * A context can be suspended or interrupted mid-call - the audio device
     * changes, the machine sleeps, another program takes the output - and a
     * worklet starved of CPU falls behind the clock. Either way the track stays
     * live and the publication stays up, so nobody can hear this person and
     * nothing anywhere says so: the server sees packets whose timestamps drift
     * away from the wall clock, and the only cure anybody found was leaving the
     * call and coming back. The caller rebuilds the graph instead.
     */
    readonly onStall: (listener: () => void) => void;
}

/** How often a running graph is checked for having stopped. */
const STALL_CHECK_MS = 2_000;

/** How far the graph's clock may fall behind the wall's over one check before
 *  it counts as stopped: a context running normally keeps pace within a few
 *  milliseconds, and one that is suspended does not move at all. */
const STALL_RATIO = 0.5;

/** How many checks in a row it must fail - one slow check is a busy moment,
 *  three is six seconds of nobody hearing this person. */
const STALL_CHECKS = 3;

/**
 * Whether a graph is keeping time, from two readings of its clock.
 *
 * Pure so the rule can be asserted without an audio stack.
 */
export function keepingTime(audioSeconds: number, wallMs: number, running: boolean): boolean {
    if (!running) return false;
    if (wallMs <= 0) return true;
    return (audioSeconds * 1000) / wallMs >= STALL_RATIO;
}

/**
 * What a licensed filter has to be, for Polaris to use it.
 *
 * Deliberately the smallest possible contract, and a Web Audio one rather than
 * any particular vendor's: a module at an address an administrator gave us,
 * exporting a function that returns a node. Polaris connects the microphone to
 * that node and sends whatever comes out.
 *
 * Krisp is the reason it exists. It is not published for anybody to install -
 * every integration of it in the open (LiveKit's, Twilio's) is bound to that
 * vendor's own cloud - so the only honest way to offer it is this: whoever holds
 * the license hosts the build, and Polaris loads it.
 */
export interface LicensedFilter {
    createNode: (
        context: AudioContext,
        options: { token: string }
    ) => Promise<AudioNode> | AudioNode;
    /** Optional, and called when the call ends. */
    dispose?: () => void;
}

/** How the setting is spelled everywhere it is stored or passed. */
export type MicFilter = "off" | "standard" | "enhanced" | "licensed";

/**
 * Build the graph, or answer null.
 *
 * Null is not an error worth showing: it means there is nothing to do to this
 * microphone, or that this browser could not start a filter - and a call with
 * the browser's own suppression is what happens next either way. Saying so in a
 * dialog would be a warning about a feature nobody switched on.
 *
 * Two things put a graph between the microphone and what leaves: a model, and a
 * level. The level is here rather than in a second graph of its own because a
 * microphone routed through Web Audio twice is two contexts, two buffers and
 * twice the latency for one voice - and because the limiter at the end of this
 * one is exactly what a doubled level needs in front of it.
 */
export async function filterMic(
    track: MediaStreamTrack,
    filter: MicFilter,
    licensed?: { moduleUrl: string; token: string } | null,
    /** How much louder or quieter to make it. One is untouched, and with no
     *  model asked for there is then nothing to build. */
    gain: number = micGain()
): Promise<FilteredMic | null> {
    const model = filter === "enhanced" || filter === "licensed";
    if (!model && gain === 1) return null;
    if (typeof window === "undefined" || typeof AudioContext === "undefined") return null;

    const context = new AudioContext({ sampleRate: SAMPLE_RATE });
    // A context created outside a gesture starts suspended, and a suspended
    // context produces silence - which is worse than no filter at all.
    await context.resume().catch(() => undefined);

    const source = context.createMediaStreamSource(new MediaStream([track]));
    const sink = context.createMediaStreamDestination();
    // Mono, said out loud at every node rather than left to the defaults.
    //
    // The models process one channel - they are built with `maxChannels: 1` -
    // but a Web Audio node left on its defaults takes the channel count of
    // whatever is feeding it, so a stereo microphone made a two-channel graph in
    // which the model only ever wrote the first. The second stayed silent, and
    // what came out was a voice in the left ear and nothing in the right. That
    // is what every report of "the noise suppression only comes out of one side"
    // was.
    //
    // Declared explicitly, the source is downmixed to one channel on the way in
    // and the track that leaves is genuinely mono - which every player then
    // sends to both ears, because that is what a mono track means. Voice has
    // nothing to lose by it: there was never a second channel worth carrying.
    monoOnly(sink);

    // No model when the graph is only here to change the level, and a model that
    // will not start is not a reason to throw the level away with it.
    //
    // The context has to survive that, and once did not. Closing it here and
    // then going on to build the rest of the graph on it was a call publishing
    // silence: a destination node on a closed context still hands back a live
    // track, and a live track carrying nothing is indistinguishable from a
    // working microphone at every point a screen can look. Nobody could hear
    // anybody, both ends were reported as fine, and the only thing wrong was a
    // model that had failed to load on a browser where somebody had also moved
    // the level.
    const attempt = model ? await buildNode(context, filter, licensed) : null;
    // Narrowed to the shape the rest of this function uses, so the node is not
    // re-checked at every connection below.
    const built =
        attempt && attempt.node
            ? { node: attempt.node, dispose: attempt.dispose, using: attempt.using }
            : null;
    const problem = attempt?.problem ?? null;
    if (model && !built && gain === 1) {
        source.disconnect();
        await context.close().catch(() => undefined);
        return null;
    }

    // The model, then the level it cost, then the level somebody asked for, then
    // the guard on all of it. Two nodes rather than one product: the first is
    // moved by a measurement and the second by a person, and a single node moved
    // by both would have each undoing the other.
    const leveller = context.createGain();
    monoOnly(leveller);
    leveller.gain.value = built ? dbToGain(LEVELLER_START.gainDb) : 1;
    const volume = context.createGain();
    monoOnly(volume);
    volume.gain.value = gain;
    const limiter = context.createDynamicsCompressor();
    monoOnly(limiter);
    limiter.threshold.value = LIMIT_DBFS;
    limiter.knee.value = 0;
    limiter.ratio.value = 20;
    limiter.attack.value = 0.003;
    limiter.release.value = 0.1;

    // What the model left, read before the leveler so the gain never chases its
    // own output.
    let probe: AnalyserNode | null = null;
    let timer: ReturnType<typeof setInterval> | null = null;
    if (built) {
        monoOnly(built.node);
        source.connect(built.node);
        built.node.connect(leveller);
        probe = context.createAnalyser();
        probe.fftSize = 2048;
        built.node.connect(probe);
        const samples = new Float32Array(probe.fftSize);
        const reading = probe;
        let state = LEVELLER_START;
        let last = Date.now();
        timer = setInterval(() => {
            const now = Date.now();
            reading.getFloatTimeDomainData(samples);
            const next = stepLeveller(state, rmsDb(samples), now - last);
            last = now;
            if (next.gainDb !== state.gainDb) ramp(leveller.gain, dbToGain(next.gainDb), context);
            state = next;
        }, LEVEL_EVERY_MS);
    } else {
        source.connect(leveller);
    }
    leveller.connect(volume);
    volume.connect(limiter);
    limiter.connect(sink);

    // Watched from here on, for as long as the graph is up. A suspended context
    // is asked to resume first, which is all an interruption usually needs; a
    // graph still not keeping time after that is reported once, and rebuilt by
    // whoever is publishing it.
    let stallListener: (() => void) | null = null;
    let stalled = false;
    let misses = 0;
    let lastAudio = context.currentTime;
    let lastWall = Date.now();
    // Asked at once as well as on the next check: a background tab, an output
    // device change or another application taking the audio device suspends
    // (or, in Safari, interrupts) the context, and every second of that is a
    // second of silence going out under a microphone shown as on.
    const onState = () => {
        if (context.state !== "running" && context.state !== "closed")
            void context.resume().catch(() => undefined);
    };
    context.addEventListener?.("statechange", onState);
    const watch = setInterval(() => {
        const now = Date.now();
        const ok = keepingTime(
            context.currentTime - lastAudio,
            now - lastWall,
            context.state === "running"
        );
        lastAudio = context.currentTime;
        lastWall = now;
        if (ok) {
            misses = 0;
            return;
        }
        if (context.state !== "running" && context.state !== "closed")
            void context.resume().catch(() => undefined);
        misses += 1;
        if (misses < STALL_CHECKS || stalled) return;
        stalled = true;
        stallListener?.();
    }, STALL_CHECK_MS);

    const teardown = () => {
        context.removeEventListener?.("statechange", onState);
        clearInterval(watch);
        if (timer) clearInterval(timer);
        built?.dispose();
        source.disconnect();
        probe?.disconnect();
        leveller.disconnect();
        volume.disconnect();
        limiter.disconnect();
    };

    const out = sink.stream.getAudioTracks()[0];
    // A context that would not start produces silence, and a suspended one is
    // not visible anywhere else: the track is live, the publication is up, the
    // level meter on the settings screen reads zero and so does everybody
    // else's ears. Handing the microphone back untouched is worse audio and a
    // call people can have.
    if (!out || context.state !== "running") {
        teardown();
        await context.close().catch(() => undefined);
        return null;
    }

    return {
        track: out,
        using: built ? built.using : "gain",
        problem: built ? null : (problem ?? null),
        setGain: (next: number) => {
            if (Number.isFinite(next) && next >= 0) ramp(volume.gain, next, context);
        },
        onStall: (listener: () => void) => {
            stallListener = listener;
            if (stalled) listener();
        },
        stop: async () => {
            teardown();
            out.stop();
            await context.close().catch(() => undefined);
        }
    };
}

/** Move a gain without the click an assignment makes. */
function ramp(param: AudioParam, value: number, context: AudioContext): void {
    try {
        param.setTargetAtTime(value, context.currentTime, 0.05);
    } catch {
        param.value = value;
    }
}

/**
 * Hold a node to one channel, whatever is feeding it.
 *
 * `explicit` is the half that matters: on the default `max` a node simply adopts
 * its input's channel count, which is how a stereo microphone turned a mono
 * model into a left-ear-only call. `speakers` is what makes the downmix an
 * average of the two rather than one of them thrown away.
 */
function monoOnly(node: AudioNode): void {
    node.channelCount = 1;
    node.channelCountMode = "explicit";
    node.channelInterpretation = "speakers";
}

/** What a build attempt came back with: the node, or the reason there is none. */
type BuildAttempt = {
    node: AudioNode | null;
    dispose: () => void;
    using: FilteredMic["using"];
    problem: string | null;
};

/**
 * The node that does the work, with the free model chosen last.
 *
 * Every attempt reports why it did not work rather than returning a bare null.
 * A filter that has never once started in a deployment looked exactly like one
 * that works - the setting still said enhanced, the call was simply quieter -
 * and the reason was thrown away three functions down where nobody would ever
 * see it. The last reason survives, because the last one is the one that
 * decided the outcome.
 */
async function buildNode(
    context: AudioContext,
    filter: MicFilter,
    licensed?: { moduleUrl: string; token: string } | null
): Promise<BuildAttempt> {
    let problem: string | null = null;

    if (filter === "licensed") {
        const attempt = await licensedNode(context, licensed);
        if (attempt.node) return attempt;
        problem = attempt.problem;
        // Falls through to the free model rather than to nothing: a license that
        // failed to load should not leave somebody worse off than a person who
        // never had one.
    }

    const order = modelOrder(isHandheld());
    let using: FilteredMic["using"] = order[order.length - 1]!;
    for (const which of order) {
        const tried = await modelNode(context, which);
        if (tried.node) return tried;
        using = which;
        problem = tried.problem ?? problem;
    }
    return { node: null, dispose: () => {}, using, problem };
}

/**
 * Which model to try first.
 *
 * GTCRN takes 768 samples at a time and the audio thread hands it 128, so every
 * sixth render quantum carries the whole frame - resampling, transform and the
 * network - in a slot 2.7 ms long. A computer has the headroom; a phone, whose
 * browser does not run that thread at real-time priority, misses the slot and
 * the voice comes out choppy. RNNoise works on 10 ms frames at a fraction of the
 * cost, so it is the only model a phone runs - even when somebody chose the
 * better one there, which the call menu then says. GTCRN is deliberately not a
 * phone's fallback: a light model that will not start leaves the browser's own
 * processing, which is a clean voice, where GTCRN would bring the cuts back.
 *
 * Pure so the rule can be asserted without an audio stack.
 */
export function modelOrder(handheld: boolean): readonly ("enhanced" | "light")[] {
    return handheld ? ["light"] : ["enhanced", "light"];
}

/**
 * One of the two free models, loaded from this origin.
 *
 * Both are the same three steps in the same order - the package, the weights,
 * the worklet - so they are one function rather than two that drift apart. The
 * assets are served from `public/audio` and are copies of what the package
 * ships; `mic-filter.test.ts` fails if they stop matching, because a worklet
 * from one version over weights from another fails here, silently, in exactly
 * the way this whole file exists to stop being silent.
 */
async function modelNode(
    context: AudioContext,
    which: "enhanced" | "light"
): Promise<BuildAttempt> {
    const empty = { node: null, dispose: () => {}, using: which } as const;
    try {
        const suppressor = await suppressors();
        if (which === "enhanced") {
            const wasmBinary = await suppressor.loadGtcrn({ url: `${ASSETS}/gtcrn.wasm` });
            await context.audioWorklet.addModule(`${ASSETS}/gtcrn-worklet.js`);
            const node = new suppressor.GtcrnWorkletNode(context, { maxChannels: 1, wasmBinary });
            return { node, dispose: () => node.destroy(), using: "enhanced", problem: null };
        }
        const wasmBinary = await suppressor.loadRnnoise({
            url: `${ASSETS}/rnnoise.wasm`,
            simdUrl: `${ASSETS}/rnnoise_simd.wasm`
        });
        await context.audioWorklet.addModule(`${ASSETS}/rnnoise-worklet.js`);
        const node = new suppressor.RnnoiseWorkletNode(context, { maxChannels: 1, wasmBinary });
        return { node, dispose: () => node.destroy(), using: "light", problem: null };
    } catch (caught) {
        return { ...empty, problem: reasonOf(caught) };
    }
}

/**
 * A failure in words, and deliberately the browser's own.
 *
 * Not translated into something reassuring: "the module could not be loaded"
 * and "WebAssembly.instantiate failed" send somebody to two different places,
 * and the screen that prints this is the only place either of them appears.
 * Trimmed, because it goes on a line under a setting.
 */
function reasonOf(caught: unknown): string {
    const message = caught instanceof Error ? caught.message : String(caught ?? "");
    const said = message.trim().replace(/\s+/g, " ");
    if (!said) return "It would not start, and said nothing about why.";
    return said.length > 160 ? `${said.slice(0, 157)}...` : said;
}

/**
 * Load the filter an administrator connected.
 *
 * The address is instance configuration and the module is somebody else's code,
 * so this is as narrow as it can be made: it is imported, one named export is
 * looked for, and anything else about it is ignored. A module that throws, or
 * that is not what it said it was, is a call with the free filter instead.
 */
async function licensedNode(
    context: AudioContext,
    licensed?: { moduleUrl: string; token: string } | null
): Promise<BuildAttempt> {
    const empty = { node: null, dispose: () => {}, using: "licensed" } as const;
    if (!licensed?.moduleUrl) {
        return { ...empty, problem: "No filter has been connected to this instance." };
    }
    try {
        const module = (await import(/* webpackIgnore: true */ licensed.moduleUrl)) as {
            default?: LicensedFilter;
            filter?: LicensedFilter;
        };
        const found = module.filter ?? module.default;
        if (!found?.createNode) {
            return { ...empty, problem: "That filter is not the shape Polaris can use." };
        }

        const node = await found.createNode(context, { token: licensed.token });
        if (!(node instanceof AudioNode)) {
            return { ...empty, problem: "That filter did not return something a call can carry." };
        }
        return { node, dispose: () => found.dispose?.(), using: "licensed", problem: null };
    } catch (caught) {
        return { ...empty, problem: reasonOf(caught) };
    }
}
