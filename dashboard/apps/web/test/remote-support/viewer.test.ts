// @vitest-environment node
/** The helper's end against a real helped-end handshake, the invite link and the input mapping. */

import { describe, expect, it, vi } from "vitest";
import {
    SupportCodeGuard,
    readSupportHandshakeFrame,
    supportHandshakeFrame,
    type SupportCipher
} from "@polaris/chat-crypto/support-session";
import {
    SUPPORT_CHANNELS,
    encodeSupportVideo,
    fragmentSupportMessage
} from "@polaris/core/support-protocol";
import {
    codeFromHash,
    helpDeepLink,
    inviteFromSearch,
    inviteOs
} from "@/lib/remote-support/invite-page";
import { inviteLink, secondsLeft } from "../../../remote-desktops/src/screens/support-links";
import { pointOnPicture } from "../../../remote-desktops/src/screens/support-input";
import {
    startViewerSession,
    type ViewerSocket
} from "../../../remote-desktops/src/screens/viewer-session";

const code = { rendezvous: "1234", secret: "56789" };
const SESSION = "0190b9f6-0000-7000-8000-0000000000b1";
const BINDING = "https://abc.polaris.invalid";

async function joined(hostSecret = code.secret) {
    const sent: (string | Uint8Array)[] = [];
    const socket: ViewerSocket = {
        binaryType: "",
        send: (data) => void sent.push(data),
        close: vi.fn(),
        onopen: null,
        onmessage: null,
        onclose: null
    };
    const phases: string[] = [];
    const videos: number[] = [];
    const control: boolean[] = [];
    const session = startViewerSession({
        url: "wss://x",
        token: "t",
        code,
        binding: BINDING,
        open: () => socket,
        events: {
            phase: (phase, end) => phases.push(end ? `${phase}:${end}` : phase),
            control: (allowed) => control.push(allowed),
            video: (chunk) => videos.push(chunk.data.length)
        }
    });
    // Waits until the session stops reacting: the handshake's key work takes far
    // longer than one fixed pause on a loaded CI runner.
    const pause = () => new Promise((resolve) => setTimeout(resolve, 30));
    const tick = async () => {
        let seen = -1;
        for (let quiet = 0, round = 0; quiet < 2 && round < 100; round++) {
            await pause();
            const now = sent.length + phases.length + videos.length + control.length;
            quiet = now === seen ? quiet + 1 : 0;
            seen = now;
        }
    };
    const say = async (data: string | Uint8Array) => {
        socket.onmessage?.({
            data: typeof data === "string" ? data : data.slice().buffer
        });
        await tick();
    };
    await say(JSON.stringify({ type: "ready", session: SESSION, role: "viewer" }));
    await say(JSON.stringify({ type: "peer", state: "joined", name: "pc" }));
    const binaries = () => sent.filter((data): data is Uint8Array => typeof data !== "string");
    const guard = new SupportCodeGuard();
    const host = await guard.answer(
        hostSecret,
        { session: SESSION, rendezvous: code.rendezvous, origin: BINDING },
        readSupportHandshakeFrame(binaries()[0]!)
    );
    await say(supportHandshakeFrame(host.reply, 0));
    let cipher: SupportCipher | null = null;
    if (binaries().length > 1)
        cipher = await host.finish(readSupportHandshakeFrame(binaries()[1]!));
    const fromHost = async (channel: 1 | 4, bytes: Uint8Array, skip = false) => {
        for (const part of fragmentSupportMessage(bytes)) {
            const frame = await cipher!.seal(channel, part.bytes, part.flags);
            if (!skip) await say(frame);
        }
    };
    const json = (value: unknown) => new TextEncoder().encode(JSON.stringify(value));
    return {
        session,
        socket,
        say,
        sent,
        phases,
        videos,
        control,
        cipher: () => cipher!,
        binaries,
        fromHost,
        json,
        tick
    };
}

const video = (size: number, keyframe: boolean) =>
    encodeSupportVideo({ keyframe, timestamp: 1, data: new Uint8Array(size) });

describe("the viewer's end", () => {
    it("shows nothing before Allow, types only with control, and waits for a keyframe after a gap", async () => {
        const h = await joined();
        expect(h.phases).toEqual(["connecting", "asking"]);
        h.session.sendInput([{ t: "move", x: 0, y: 0 }]);
        await h.tick();
        expect(h.binaries()).toHaveLength(2);
        await h.say(JSON.stringify({ type: "consent", decision: "allow", mode: "control" }));
        await h.fromHost(
            SUPPORT_CHANNELS.control,
            h.json({
                type: "permissions",
                permissions: {
                    view: true,
                    control: true,
                    clipboard: false,
                    files: false,
                    audio: false
                }
            })
        );
        expect(h.control).toEqual([true]);
        await h.fromHost(SUPPORT_CHANNELS.video, video(10, false));
        await h.fromHost(SUPPORT_CHANNELS.video, video(11, true));
        await h.fromHost(SUPPORT_CHANNELS.video, video(12, false), true);
        await h.fromHost(SUPPORT_CHANNELS.video, video(13, false));
        await h.fromHost(SUPPORT_CHANNELS.video, video(14, true));
        expect(h.videos).toEqual([11, 14]);
        h.session.sendInput([{ t: "key", code: "KeyA", down: true }]);
        await h.tick();
        const input = await h.cipher().open(h.binaries().at(-1)!);
        expect(input.channel).toBe(SUPPORT_CHANNELS.input);
        h.session.end();
        expect(h.phases.at(-1)).toBe("ended:stopped");
    });

    it("ends on a code that does not match", async () => {
        const h = await joined("00000");
        expect(h.phases.at(-1)).toBe("ended:confirm_failed");
    });

    it.each([
        ["revoked", "revoked"],
        ["too many frames", "lost"],
        ["", "lost"]
    ])("reads the close reason %j as %s", async (reason, end) => {
        const h = await joined();
        h.socket.onclose?.({ reason });
        await h.tick();
        expect(h.phases.at(-1)).toBe(`ended:${end}`);
    });

    it("ends when the person says no", async () => {
        const h = await joined();
        await h.say(JSON.stringify({ type: "consent", decision: "deny", mode: "view" }));
        expect(h.phases.at(-1)).toBe("ended:denied");
    });
});

describe("the invite link", () => {
    const invite = `${SESSION}.${"a".repeat(43)}`;

    it("keeps the code after # and reads it back", () => {
        const link = new URL(inviteLink("https://polaris.example", invite, code));
        expect(link.pathname).toBe("/h");
        expect(link.search).not.toContain("56789");
        expect(codeFromHash(link.hash)).toEqual(code);
        expect(inviteFromSearch(link.search)).toBe(invite);
        expect(inviteFromSearch("?i=../x")).toBeNull();
        const opened = "polaris://help/polaris.example/123456789";
        expect(helpDeepLink("https://polaris.example", code, null)).toBe(opened);
        expect(helpDeepLink("https://polaris.example", code, invite)).toBe(`${opened}?i=${invite}`);
        expect(helpDeepLink("http://polaris.example", code, invite)).toBeNull();
    });

    it("offers the installer of this system", () => {
        expect(inviteOs("Mozilla/5.0 (Windows NT 10.0; Win64)")).toBe("windows");
        expect(inviteOs("Mozilla/5.0 (Macintosh; Intel Mac OS X 14)")).toBe("mac");
        expect(inviteOs("Mozilla/5.0 (X11; Linux x86_64)")).toBe("linux");
        expect(inviteOs("Mozilla/5.0 (Linux; Android 14)")).toBe("other");
    });

    it("counts down and maps the pointer off the letterbox", () => {
        expect(secondsLeft(10_000, 1_000)).toBe(9);
        expect(secondsLeft(0, 1_000)).toBe(0);
        const box = { left: 0, top: 0, width: 200, height: 100 };
        const picture = { width: 100, height: 100 };
        expect(pointOnPicture(100, 50, box, picture)).toEqual([0.5, 0.5]);
        expect(pointOnPicture(10, 50, box, picture)).toBeNull();
    });
});
