/**
 * Following a Code session live (`/api/agents/sessions/:id/live`).
 *
 * Through the connection the tabs of this browser share (`lib/shared-stream`),
 * never one of this tab's own. A browser keeps at most six connections to one
 * address over HTTP/1.1 - Polaris reached at http://host, or at its LAN address -
 * and a page already holds a stream each for access, chat, notifications and
 * mail. A second tab on the same session opening its own stream took the sixth,
 * and from then on every request of both tabs waited for a free connection that
 * never came: a message sent from it showed the agent thinking forever and never
 * reached the session (BUG-0250).
 */

import { subscribeSharedStream } from "@/lib/shared-stream";
import * as drafts from "@/lib/agents/draft-frames";

/** The named frames the stream sends. */
const EVENTS = ["change", "draft"] as const;

/** Call `onChange` whenever the session changes on the server, and `onDraft`
 *  with each frame of the agent's message while it is written, until the
 *  returned function is called. `scope` is the signed-in account
 *  (`useSessionScope`). Silent where streams are not available. */
export function watchSession(
    sessionId: string,
    scope: string,
    onChange: () => void,
    onDraft?: (frame: drafts.DraftFrame) => void
): () => void {
    if (typeof EventSource === "undefined") return () => undefined;
    return subscribeSharedStream(
        `/api/agents/sessions/${encodeURIComponent(sessionId)}/live`,
        scope,
        ({ data, event }) => {
            if (event === "change") return onChange();
            if (event !== "draft" || !onDraft) return;
            let parsed: unknown;
            try {
                parsed = JSON.parse(data);
            } catch {
                return;
            }
            const frame = drafts.draftFrameSchema.safeParse(parsed);
            if (frame.success) onDraft(frame.data);
        },
        // Whatever changed while nobody was on the stream is read now, as a
        // reconnect with Last-Event-ID is answered with a change.
        onChange,
        EVENTS
    );
}
