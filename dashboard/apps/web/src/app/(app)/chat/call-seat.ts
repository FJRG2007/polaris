/**
 * The seat a browser holds in a call, kept over a route.
 *
 * A route rather than a server action: a server action is addressed by an id the
 * build that served the page minted, and a tab left open across a Polaris update
 * keeps calling the old one. Anything a long-lived tab calls on a timer goes
 * through here.
 */

/** How long one beat waits for an answer. */
const BEAT_TIMEOUT_MS = 15_000;

/** Where this browser holds its seat in a call: POST to keep it, DELETE to give
 *  it back. */
function seatUrl(meetingId: string): string {
    return `/api/chat/meetings/${encodeURIComponent(meetingId)}/seat`;
}

/** Whether this person can be heard and can hear, and whether they are
 *  sharing a screen, as the seat reports it. */
export interface VoiceState {
    readonly muted: boolean;
    readonly deafened: boolean;
    readonly streaming: boolean;
    /** Whether the camera is on and this browser is recording. Sent only by the
     *  provider, for a deck key that shows them; the beat leaves them out and
     *  the seat keeps what was said last. */
    readonly camera?: boolean;
    readonly recording?: boolean;
}

/**
 * Keep the seat, failing on anything but a success so the beat can count it.
 *
 * Carries the controls too: the people outside the call are never connected to
 * the media server, so the seat is where they read who is muted or deafened, and
 * who is sharing a screen.
 */
export async function keepSeat(
    meetingId: string,
    voice: VoiceState,
    rejoin = false
): Promise<void> {
    const response = await fetch(seatUrl(meetingId), {
        method: "POST",
        cache: "no-store",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(rejoin ? { ...voice, rejoin } : voice),
        // A beat that hangs - a dashboard that is mid-restart - is given up on,
        // so it cannot pile up behind the next one. The next beat asks again.
        signal: AbortSignal.timeout(BEAT_TIMEOUT_MS)
    });
    if (!response.ok) throw new SeatError(response.status);
}

/** A beat the seat route did not take, with the status it answered. */
class SeatError extends Error {
    constructor(readonly status: number) {
        super(`seat ${status}`);
    }
}

/** Whether the server said the seat is gone, as opposed to not answering. */
function seatRefused(caught: unknown): boolean {
    return caught instanceof SeatError && caught.status === 410;
}

/** A call this tab took a seat in. `displaced` is written as the call is let go
 *  of, and says the seat went to another device rather than being given back. */
export interface CarriedCall {
    readonly meetingId: string;
    displaced: boolean;
}

/** What this tab is to a call it took a seat in, at the moment of asking. */
export type SeatStanding = "carrying" | "left" | "displaced";

/**
 * How asking for a closed seat again went. "refused" is the server saying no,
 * and the only answer that ends a call; "unanswered" is a dashboard that is
 * away, which says nothing about the seat; "released" is the tab having let go
 * of the call meanwhile.
 */
export type SeatRetake = "held" | "refused" | "unanswered" | "released";

/**
 * Take back a seat that was closed under a tab still in the call.
 *
 * The server tells a call that ended and a moderator's removal apart from a
 * sweep, but not a hang-up: a row closed by leaving is reopened like any other.
 * So somebody who hangs up while this is on its way has the seat given back
 * again, unless it is another device that is sitting in it.
 */
export async function takeSeatBack(
    meetingId: string,
    voice: VoiceState,
    standing: () => SeatStanding
): Promise<SeatRetake> {
    if (standing() !== "carrying") return "released";
    let answer: SeatRetake = "held";
    try {
        await keepSeat(meetingId, voice, true);
    } catch (caught) {
        answer = seatRefused(caught) ? "refused" : "unanswered";
    }
    const now = standing();
    if (now === "carrying") return answer;
    if (now === "left" && answer !== "refused") await leaveSeat(meetingId);
    return "released";
}

/**
 * Keep the seat, and take it back if it was closed under a tab still in the call.
 *
 * A 410 means the row has `leftAt` set while this browser is still carrying the
 * call - a reload whose departure arrived after the new page joined, a sweep
 * while the machine slept. Giving up on the beat there left the room on the
 * media server and the roster saying the person had gone. Never rejects: a beat
 * nobody answered is "unanswered", and the next one asks again.
 */
export async function holdSeat(
    meetingId: string,
    voice: VoiceState,
    standing: () => SeatStanding
): Promise<"kept" | SeatRetake> {
    try {
        await keepSeat(meetingId, voice);
        return "kept";
    } catch (caught) {
        return seatRefused(caught) ? takeSeatBack(meetingId, voice, standing) : "unanswered";
    }
}

/** Give the seat back. `keepalive`, so it is still sent from a tab that is
 *  closing. Resolves whether the server took it, never rejects. */
export function leaveSeat(meetingId: string): Promise<boolean> {
    return fetch(seatUrl(meetingId), { method: "DELETE", keepalive: true }).then(
        (response) => response.ok,
        () => false
    );
}
