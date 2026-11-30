/**
 * Why a microphone is off, said out loud beside the mute itself.
 *
 * "It muted me on its own" is a report nobody could answer: the mute icon looked
 * the same whether the person pressed it, a moderator held them, their headset
 * disconnected or the browser ended the track. Each browser now writes what
 * turned its microphone off, and when, into a participant attribute next to
 * `muted` - so anybody in the call can hover the icon and read it, and the next
 * report comes with the answer.
 */

/** The participant attribute it travels in. */
export const MUTE_CAUSE = "muteCause";

export const MUTE_CAUSES = [
    // Pressed the button or the shortcut.
    "you",
    // Deafened, which takes the microphone with it.
    "deafen",
    // A moderator's mute, enforced by the media server.
    "moderator",
    // In a stage's audience until invited to speak.
    "stage",
    // Quiet because another device in the same room carries the voice.
    "room-audio",
    // Joined muted because the last call ended muted.
    "remembered",
    // Push to talk or voice activity closed the microphone between sentences.
    "gate",
    // The browser or the system took the microphone away and no other one
    // could be opened.
    "device-lost"
] as const;

export type MuteCause = (typeof MUTE_CAUSES)[number];

export interface MuteReason {
    readonly cause: MuteCause;
    /** Epoch milliseconds. */
    readonly at: number;
}

/** The attribute's value for a cause, or empty to take it back. */
export function sayMuteCause(cause: MuteCause | null, at: number = Date.now()): string {
    return cause ? `${cause}@${at}` : "";
}

/** What somebody's attributes say turned their microphone off, or null when
 *  they say nothing understandable - an older browser, or a value nobody wrote. */
export function muteReasonOf(attributes: Record<string, string> | undefined): MuteReason | null {
    const said = attributes?.[MUTE_CAUSE];
    if (!said) return null;
    const match = /^([a-z-]+)@(\d{1,15})$/.exec(said);
    if (!match) return null;
    const cause = MUTE_CAUSES.find((known) => known === match[1]);
    if (!cause) return null;
    return { cause, at: Number(match[2]) };
}
