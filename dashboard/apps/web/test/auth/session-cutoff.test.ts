/**
 * Ending the live streams of a session that stopped being served: only that
 * session's, every one of its tabs, and nothing kept once its streams close.
 */

import { describe, expect, it } from "vitest";
import { untilShutdown } from "@/lib/shutdown";
import { cutOffSessions, openSessionStreams, sessionCutOffSignal } from "@/lib/session-cutoff";

describe("session cut-off", () => {
    it("ends every stream of the named session and no other", () => {
        const tabs = [new AbortController(), new AbortController()];
        const mine = tabs.map((tab) => untilShutdown(tab.signal, "session-a"));
        const theirs = untilShutdown(new AbortController().signal, "session-b");
        const unnamed = untilShutdown(new AbortController().signal);
        cutOffSessions(["session-a"]);
        expect(mine.every((signal) => signal.aborted)).toBe(true);
        expect(theirs.aborted).toBe(false);
        expect(unnamed.aborted).toBe(false);
        cutOffSessions(["session-b"]);
        expect(theirs.aborted).toBe(true);
    });

    it("lets a stream opened after the cut-off run until the next one", () => {
        const first = sessionCutOffSignal("session-c", new AbortController().signal);
        cutOffSessions(["session-c"]);
        const reopened = sessionCutOffSignal("session-c", new AbortController().signal);
        expect(first.aborted).toBe(true);
        expect(reopened.aborted).toBe(false);
        cutOffSessions(["session-c"]);
        expect(reopened.aborted).toBe(true);
    });

    it("keeps nothing for a session once its streams have closed", () => {
        const before = openSessionStreams();
        const tab = new AbortController();
        sessionCutOffSignal("session-d", tab.signal);
        expect(openSessionStreams()).toBe(before + 1);
        tab.abort();
        expect(openSessionStreams()).toBe(before);
    });
});
