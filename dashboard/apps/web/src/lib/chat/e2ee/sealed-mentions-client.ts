/**
 * The sending device's half of `sealed-mentions.ts`: who a sealed message
 * names, read from what was written here with the same parse the server reads
 * a plain body with (so one inside a code fence is code), and said beside the
 * seal - account ids and "everyone" or "here", never any words. Also the mark
 * a reader's device draws once it has opened a sealed message.
 */

import { channelMentions, extractReferences } from "@/components/rich-text/markdown";

export interface NamedIn {
    readonly userIds: string[];
    readonly room: "everyone" | "here" | null;
}

/** The accounts and the room `body` names. `@everyone` wins where both are written: it is the wider. */
export function namedIn(body: string): NamedIn {
    const written = body.includes("@");
    const addressed = body.includes("polaris:");
    const rooms = written ? channelMentions(body) : new Set<string>();
    const room = rooms.has("everyone") ? "everyone" : rooms.has("here") ? "here" : null;
    const userIds = addressed
        ? [...new Set(extractReferences(body).flatMap((reference) => (reference.kind === "user" ? [reference.id.toLowerCase()] : [])))]
        : [];
    return { userIds, room };
}

/** Whether an opened sealed body names `viewerId` - by name (not their own), or the room. */
export function namesViewer(body: string, viewerId: string, own: boolean): boolean {
    const named = namedIn(body);
    if (named.room) return true;
    return !own && named.userIds.includes(viewerId.toLowerCase());
}

/** What sends the note: the route, or a test's stand-in. */
export type NoteTransport = (body: { messageId: string; userIds: string[]; room: string | null }) => Promise<unknown>;

const routeTransport: NoteTransport = async (body) => {
    const response = await fetch("/api/chat/sealed-mentions", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    if (!response.ok) throw new Error(`the mentions note answered ${response.status}`);
};

/**
 * Say who a sealed message just stored names, when it names anybody. Best
 * effort and never awaited by the send: a mention that could not be noted
 * leaves the message sent, as a notification that fails does.
 */
export async function noteMentions(messageId: string, body: string, transport: NoteTransport = routeTransport): Promise<boolean> {
    const named = namedIn(body);
    if (!named.userIds.length && !named.room) return false;
    await transport({ messageId, userIds: named.userIds.slice(0, 50), room: named.room });
    return true;
}
