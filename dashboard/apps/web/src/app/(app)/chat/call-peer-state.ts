/**
 * Reading somebody else's controls off what the call server knows about them.
 *
 * Two facts, and they reach a browser by different roads.
 *
 * Deafening is invisible in what somebody sends - they publish exactly the same
 * audio either way - so it has always ridden in a participant attribute, the one
 * small key-value bag the server keeps per person and hands to everybody.
 *
 * Muting looked like the easy one, because the server does know it: a publication
 * is muted or it is not. What it does not do is tell a browser that was not there
 * when it changed. Somebody who walks into a call muted publishes first and mutes
 * a moment after, and that mute rides on the signaling of a publication that
 * already existed - so the people in the room hear about it and everybody who
 * arrives later is handed a track whose muted flag was settled at publish, which
 * said nothing of the kind. Join a call muted, have somebody join after you, and
 * they see you unmuted for the rest of the call with nothing to press to find out
 * otherwise.
 *
 * So it is said out loud as well, and the spoken answer wins. The publication is
 * still read underneath, for a browser in the room that predates this and never
 * says anything.
 *
 * Its own module because it is the whole of a bug that could only be reproduced
 * with two people, two browsers and a call server - and none of that is needed to
 * check the rule.
 */

import { offersControl } from "@/lib/chat/call-control";
import type { PeerState } from "./call-state";
import { AUDIO_GROUP } from "./call-combine";
import { muteReasonOf } from "./mute-cause";
import { handRaised, handRaisedAt } from "./call-signals";
import { ACTIVITY_ATTRIBUTE } from "@/lib/chat/call-activity";
import { annotatorsOf } from "@/lib/chat/call-annotate";
import { sharePausedOf } from "./call-share-pause";

/** The keys a browser writes about itself. */
export const MUTED = "muted";
export const DEAFENED = "deafened";
/**
 * Whether this browser is recording the call.
 *
 * The same argument as deafening, and a stronger one. Nothing about a recording
 * is visible in what somebody publishes - a browser writing the room to a file
 * sends exactly what one that is not sends - so if it is not said out loud it
 * cannot be known, and a call that can be recorded without everybody in it being
 * told is not a call anybody should be in.
 */
export const RECORDING = "recording";

/** Only what this needs of a remote participant, so it can be checked without
 *  one. */
export interface PeerFacts {
    readonly attributes?: Record<string, string> | undefined;
    /** The publication's own flag, as the client works it out. */
    readonly isMicrophoneEnabled: boolean;
    /**
     * Whether there is a microphone on the connection at all.
     *
     * The two cases `isMicrophoneEnabled` folds into one false. A publication
     * that is muted is somebody being quiet; no publication is somebody this
     * browser has not heard from, and reading the second as the first is what
     * put a mute icon on people whose media never arrived. Optional so a caller
     * that cannot tell is treated as it always was.
     */
    readonly hasMicrophone?: boolean;
}

export function peerState(participant: PeerFacts): PeerState {
    const said = participant.attributes?.[MUTED];
    // Their own word first, because it is the only one that survives being said
    // before this browser arrived. Failing that, the publication - and failing
    // that, nothing, which is a state of its own rather than a mute.
    const mic: PeerState["mic"] = said
        ? said === "1"
            ? "muted"
            : "on"
        : participant.hasMicrophone === false
          ? "unknown"
          : participant.isMicrophoneEnabled
            ? "on"
            : "muted";
    return {
        mic,
        muted: mic === "muted",
        muteReason: mic === "muted" ? muteReasonOf(participant.attributes) : null,
        deafened: participant.attributes?.[DEAFENED] === "1",
        recording: participant.attributes?.[RECORDING] === "1",
        // A hand stays up until it is put down, so it has to reach somebody who
        // joins afterwards - which is what an attribute does and a message does
        // not. See `call-signals`.
        hand: handRaised(participant.attributes),
        handAt: handRaisedAt(participant.attributes),
        // An empty attribute is how a browser takes back something it said, so
        // it means "listening through nobody" rather than "through the seat
        // called nothing".
        group: participant.attributes?.[AUDIO_GROUP] || null,
        // A game they are playing in this call, as they claim it - believed
        // only once the server vouches for it. See `lib/chat/call-activity`.
        activity: participant.attributes?.[ACTIVITY_ATTRIBUTE] ?? "",
        annotators: annotatorsOf(participant.attributes),
        controllable: offersControl(participant.attributes),
        // Their shared window has nothing to film - see `call-share-pause`.
        sharePaused: sharePausedOf(participant.attributes)
    };
}
