/**
 * The seat of a call being answered, asked for at the press.
 *
 * The answer opens the conversation, and that is where the call is joined - but
 * whoever rang only learns of it once the seat exists. Asked for by the
 * conversation, it waited for that screen to load and mount, seconds on a slow
 * server during which the caller was still being told nobody had answered.
 */

import * as callRequests from "./call-requests";

type Seat = ReturnType<typeof callRequests.startCall>;

let asked: { meetingId: string; seat: Seat } | null = null;

/** Ask for the seat now; the conversation takes this answer over. */
export function askForSeat(meetingId: string, channelId: string): void {
    const seat = callRequests.startCall(channelId);
    // Read by the conversation; a failure nobody is there to read yet is not unhandled.
    seat.catch(() => undefined);
    asked = { meetingId, seat };
}

/** The seat asked for at the press, once, or a new request where there was none. */
export function takeSeat(meetingId: string, channelId: string): Seat {
    const held = asked?.meetingId === meetingId ? asked.seat : null;
    asked = null;
    return held ?? callRequests.startCall(channelId);
}
