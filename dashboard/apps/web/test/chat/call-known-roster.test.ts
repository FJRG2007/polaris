/**
 * The people the page was already drawing in a call are in it from the first
 * frame of joining, not after the roster has been read.
 */

import { describe, expect, it } from "vitest";
import type { VoicePresence } from "@/lib/chat/meetings";
import { knownMeeting, noteCaller, noteCallPeople } from "@/app/(app)/chat/call-known-roster";

const person = (name: string): VoicePresence => ({
    id: `seat-${name}`,
    name,
    userId: `user-${name}`,
    muted: false,
    deafened: false,
    streaming: false,
    serverMuted: false,
    serverDeafened: false
});

const listed = (meetingId: string, channelId: string) =>
    knownMeeting(meetingId, channelId, "user-me")?.participants.map((entry) => entry.id) ?? null;

describe("joining a call the page already knows about", () => {
    it("lists everybody there, admitted, without the reader's own seat", () => {
        noteCallPeople("group", [person("ana"), person("me"), person("bea")], "call-1");
        expect(listed("call-1", "group")).toEqual(["seat-ana", "seat-bea"]);
        expect(knownMeeting("call-1", "group", "user-me")?.mayModerate).toBe(false);
    });

    it("uses a voice room's names, which carry no call id", () => {
        noteCallPeople("voice", [person("ana")]);
        expect(listed("call-2", "voice")).toEqual(["seat-ana"]);
    });

    it("does not carry one call's people into the next", () => {
        noteCallPeople("dm", [person("ana")], "call-old");
        expect(listed("call-new", "dm")).toBeNull();
    });

    it("forgets a call that emptied, and knows nothing of an unseen room", () => {
        noteCallPeople("gone", [person("ana")]);
        noteCallPeople("gone", []);
        expect(listed("call-3", "gone")).toBeNull();
        expect(listed("call-3", "never")).toBeNull();
    });
});

describe("whoever is ringing", () => {
    it("is drawn before any read of the conversation, and only once", () => {
        noteCaller("ring", "call-9", { userId: "user-ana", name: "Ana" });
        noteCaller("ring", "call-9", { userId: "user-ana", name: "Ana" });
        expect(listed("call-9", "ring")).toEqual(["ringing:user-ana"]);
    });
});
