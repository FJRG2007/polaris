/**
 * Recognizing the same physical device across browsers, private windows and
 * networks, from what its hardware and system look like - for the risk view
 * only, never to join two rows of the sessions list (that takes proof; see the
 * dashboard's `device-sessions/device-union`).
 *
 * The parts are the ones that stay put when the browser changes: the graphics
 * chip, the fonts the system has installed, the screen, the processor count
 * and memory class, the time zone, the system and its touch support, and how
 * many cameras and microphones it has. Parts that belong to one browser - how
 * it draws a canvas, its audio stack's rendering, its languages, the zoom - are
 * left out, because they would make the same computer look like two. The
 * technique is the one the published browser-fingerprinting research and the
 * open-source fingerprinting libraries converged on; this is written from that
 * description, not from their code.
 *
 * What is compared is never the raw value: the browser digests each part, and
 * the server hashes the digest again under a key of its own, per account, so
 * the stored vector matches nothing outside the account it belongs to.
 *
 * The score is a confidence, not a decision. It is spoofable by anyone who can
 * run script in a browser, so nothing may grant access or skip a check on it.
 */

export const RECOGNITION_PARTS = [
    "gpu",
    "fonts",
    "screen",
    "cores",
    "memory",
    "timezone",
    "platform",
    "touch",
    "media"
] as const;
export type RecognitionPart = (typeof RECOGNITION_PARTS)[number];
export type RecognitionVector = Partial<Record<RecognitionPart, string>>;

/** How much each part says, out of 100: the graphics chip and the installed
 *  fonts tell most machines apart; a time zone tells almost none. */
export const RECOGNITION_WEIGHTS: Readonly<Record<RecognitionPart, number>> = {
    gpu: 30,
    fonts: 20,
    screen: 15,
    cores: 10,
    memory: 5,
    timezone: 5,
    platform: 5,
    touch: 5,
    media: 5
};

/** The parts both sides must have, and agree on, before a score passes `CAPPED`. */
const ANCHORS: readonly RecognitionPart[] = ["gpu", "screen", "platform"];

/** Parts that change on one machine without it becoming another: a camera or
 *  headset plugged in, the clock moved to where its owner travelled. One of
 *  them differing still lets a pair read as the same device. */
const VOLATILE: ReadonlySet<RecognitionPart> = new Set(["media", "timezone"]);

/** The fewest parts present on both sides for any score at all. */
const MIN_SHARED = 5;

/** The ceiling for a pair that does not agree on every anchor. */
export const RECOGNITION_CAPPED = 40;

/** From here on the hardware reads as the same device. */
export const RECOGNIZED_AT = 85;

/**
 * How confident, 0-100, that two vectors come from the same physical device.
 * Zero when there is too little in common to say anything. Capped at
 * `RECOGNITION_CAPPED` unless the graphics chip, screen and system all agree,
 * and unless every other part both sides report agrees too, but for at most
 * one volatile part: the same machine reads the same from every browser, so a
 * different processor count or font set is a different machine, however much
 * else it shares - an office of identical laptops is exactly that case.
 */
export function recognitionConfidence(a: RecognitionVector, b: RecognitionVector): number {
    let shared = 0;
    let weight = 0;
    let matched = 0;
    let stable = 0;
    let volatile = 0;
    for (const part of RECOGNITION_PARTS) {
        const left = a[part];
        const right = b[part];
        if (!left || !right) continue;
        shared += 1;
        weight += RECOGNITION_WEIGHTS[part];
        if (left === right) matched += RECOGNITION_WEIGHTS[part];
        else if (VOLATILE.has(part)) volatile += 1;
        else stable += 1;
    }
    if (shared < MIN_SHARED || weight === 0) return 0;
    const score = Math.round((matched / weight) * 100);
    const anchored = ANCHORS.every((part) => a[part] && a[part] === b[part]);
    return anchored && stable === 0 && volatile <= 1 ? score : Math.min(score, RECOGNITION_CAPPED);
}

/**
 * The best match among candidates, or null when none scores above zero - or
 * when two candidates that differ from each other tie for it: with the parts
 * this browser reports they cannot be told apart, and naming either would be a
 * guess presented as a finding.
 */
export function bestRecognition<T extends { vector: RecognitionVector }>(
    vector: RecognitionVector,
    candidates: readonly T[]
): { candidate: T; confidence: number } | null {
    let best: { candidate: T; confidence: number } | null = null;
    let tied = false;
    for (const candidate of candidates) {
        const confidence = recognitionConfidence(vector, candidate.vector);
        if (confidence <= 0) continue;
        if (!best || confidence > best.confidence) {
            best = { candidate, confidence };
            tied = false;
        } else if (confidence === best.confidence && !sameVector(candidate.vector, best.candidate.vector)) {
            tied = true;
        }
    }
    return tied ? null : best;
}

function sameVector(a: RecognitionVector, b: RecognitionVector): boolean {
    return RECOGNITION_PARTS.every((part) => a[part] === b[part]);
}

/**
 * The graphics chip's model as the browsers that name it agree on it: Chrome
 * and Edge wrap it in "ANGLE (vendor, model Direct3D11 ...)", Firefox and
 * Safari name the model or a family. Lowercased, the wrapper, API and driver
 * text dropped, so one chip reads alike from every browser that exposes it.
 */
export function normalizeGpu(renderer: string): string {
    let text = renderer.toLowerCase();
    const angle = /^angle \((.*)\)$/.exec(text.trim());
    if (angle) {
        const fields = angle[1]!.split(",").map((field) => field.trim());
        text = fields.length >= 2 ? fields[1]! : fields[0]!;
    }
    return text
        .replace(/\b(direct3d\d*|d3d\d*|vs_\d_\d|ps_\d_\d|opengl( es)?( engine)?|metal|vulkan)\b.*$/g, "")
        .replace(/\(0x[0-9a-f]+\)/g, "")
        .replace(/\b(nvidia|amd|ati|intel|apple|qualcomm|arm|corporation|inc\.?|\(r\)|\(tm\)|graphics|series)\b/g, " ")
        .replace(/[^a-z0-9]+/g, " ")
        .trim();
}

/**
 * The system family from whatever a browser calls it: the client hint says
 * "Windows", the older property "Win32", so both read "windows".
 */
export function platformFamily(value: string): string {
    const text = value.toLowerCase();
    if (/win/.test(text)) return "windows";
    if (/iphone|ipad|ipod|ios/.test(text)) return "ios";
    if (/android/.test(text)) return "android";
    if (/mac/.test(text)) return "macos";
    if (/cros|chrome ?os/.test(text)) return "chromeos";
    if (/linux|x11/.test(text)) return "linux";
    return text.trim();
}
