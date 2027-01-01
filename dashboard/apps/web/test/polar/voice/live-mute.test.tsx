// @vitest-environment jsdom
/** A call that opens a new connection keeps the microphone as the person left
 *  it, and what they share away from a model that cannot see. */

import { MessagesWrapper } from "../../setup/i18n";
import type { VoicePrefs } from "@/components/polar/voice-settings";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, waitFor } from "@testing-library/react";

interface Fake {
    muted: boolean;
}
const links = vi.hoisted(() => [] as Fake[]);

vi.mock("@/components/polar/voice-stage", () => ({ VoiceStage: () => null }));
vi.mock("@/lib/polar/live-link", () => ({
    openLiveLink: () => {
        let snapshot = {
            phase: "live",
            muted: false,
            busy: false,
            caption: null,
            heard: null,
            error: null
        };
        const link = {
            snapshot: () => snapshot,
            subscribe: () => () => undefined,
            bind: () => undefined,
            setMuted: (muted: boolean) => {
                snapshot = { ...snapshot, muted };
            },
            level: () => 0,
            close: () => undefined,
            get muted() {
                return snapshot.muted;
            }
        };
        links.push(link);
        return link;
    }
}));

const { LiveVoiceCall } = await import("@/components/polar/live-voice-call");
const { DEFAULT_VOICE_SETTINGS } = await import("@/lib/polar/voice-models");

const prefs = (language: string): VoicePrefs => ({
    settings: { ...DEFAULT_VOICE_SETTINGS, handsFree: true, language: language as never },
    providers: ["openai"],
    loaded: true,
    change: () => undefined,
    unsaved: false
});
const vision = {
    source: null,
    stream: null,
    error: null,
    screenAvailable: true,
    camera: async () => undefined,
    screen: async () => undefined,
    flip: async () => undefined,
    stop: vi.fn()
};
const call = (language: string) => (
    <LiveVoiceCall
        threadId="t"
        temporary={false}
        projectId={null}
        provider="openai"
        messages={[]}
        status="ready"
        onSend={() => undefined}
        onSaved={() => undefined}
        onTranscribed={() => undefined}
        onEnd={() => undefined}
        prefs={prefs(language)}
        vision={vision}
        onSnapshot={() => undefined}
    />
);

beforeEach(() => {
    links.length = 0;
    Object.defineProperty(navigator, "permissions", {
        configurable: true,
        value: { query: async () => ({ state: "granted" }) }
    });
    vi.stubGlobal("fetch", async () => new Response("{}"));
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

describe("a connection that takes over a call", () => {
    it.each([true, false])("keeps the microphone as it was (muted: %s)", async (muted) => {
        const view = render(call("en"), { wrapper: MessagesWrapper });
        await waitFor(() => expect(links).toHaveLength(1));
        act(() => (links[0] as unknown as { setMuted: (muted: boolean) => void }).setMuted(muted));
        view.rerender(call("es"));
        await waitFor(() => expect(links).toHaveLength(2));
        expect(links[1]!.muted).toBe(muted);
    });
});
