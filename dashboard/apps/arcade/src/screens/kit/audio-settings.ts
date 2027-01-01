/** This person's sound choice on this device: muted or not, and how loud. */

export interface AudioSettings {
    readonly muted: boolean;
    /** 0 to 1. */
    readonly volume: number;
    /** Whether the background music is off, with the effects still on. */
    readonly quiet?: boolean;
}

export const AUDIO_KEY = "polaris.arcade.audio";
export const DEFAULT_AUDIO: AudioSettings = { muted: false, volume: 0.6 };
/** The steps the volume button walks, so a remote can set it with OK alone. */
export const VOLUME_STEPS = [0.3, 0.6, 1] as const;

/** What was stored, or the default for whatever in it cannot be used. */
export function parseAudio(stored: string | null): AudioSettings {
    let value: unknown;
    try {
        value = JSON.parse(stored ?? "null");
    } catch {
        return DEFAULT_AUDIO;
    }
    const { muted, volume, quiet } = (value ?? {}) as Record<string, unknown>;
    return {
        ...(quiet === true ? { quiet: true } : {}),
        muted: typeof muted === "boolean" ? muted : DEFAULT_AUDIO.muted,
        volume:
            typeof volume === "number" && Number.isFinite(volume)
                ? Math.min(1, Math.max(0, volume))
                : DEFAULT_AUDIO.volume
    };
}

export function nextVolume(volume: number): number {
    return VOLUME_STEPS.find((step) => step > volume + 0.001) ?? VOLUME_STEPS[0];
}

let current: AudioSettings | null = null;
const listeners = new Set<() => void>();

export function readAudio(): AudioSettings {
    if (current) return current;
    try {
        current = parseAudio(window.localStorage.getItem(AUDIO_KEY));
    } catch {
        // Storage can be switched off; the choice then lasts as long as the page
        current = DEFAULT_AUDIO;
    }
    return current;
}

export function writeAudio(change: Partial<AudioSettings>): void {
    current = { ...readAudio(), ...change };
    try {
        window.localStorage.setItem(AUDIO_KEY, JSON.stringify(current));
    } catch {
        // As above
    }
    for (const listener of listeners) listener();
}

export function subscribeAudio(listener: () => void): () => void {
    listeners.add(listener);
    return () => void listeners.delete(listener);
}

/** Forgets what was read, so the next read goes to storage again. */
export function resetAudio(): void {
    current = null;
}
