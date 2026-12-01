// @vitest-environment jsdom

/**
 * "Stream paused", the way Discord says it.
 *
 * A shared window that is minimized films nothing. The sharer's browser reads
 * that off its own capture, says it in a participant attribute, and every
 * viewer's tile draws "Stream paused" until the frames come back. What is
 * pinned: when a window counts as paused (and that a still screen never does),
 * that it clears the moment frames move, that the attribute reaches the peer
 * state the tiles read, and that both tiles say it in both languages.
 */

import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it } from "vitest";
import { peerState } from "@/app/(app)/chat/call-peer-state";
import { MessagesWrapper, withMessages } from "../setup/i18n";
import { cleanup, render, screen } from "@testing-library/react";
import { StreamPausedCover } from "@/app/(app)/chat/stream-paused-cover";
import {
    SHARE_PAUSED,
    SHARE_PAUSED_AFTER_MS,
    sharePaused,
    sharePausedOf,
    watchCapture
} from "@/app/(app)/chat/call-share-pause";

afterEach(cleanup);

describe("when a share is paused", () => {
    const at = 100_000;

    it("calls a window paused once its frames stand still long enough", () => {
        const watch = watchCapture(undefined, { frames: 300, at });
        const still = watchCapture(watch, { frames: 300, at: at + SHARE_PAUSED_AFTER_MS });
        expect(still).toBe(watch);
        const read = (when: number) =>
            sharePaused({ muted: false, surface: "window", watch: still, at: when });
        expect(read(at + SHARE_PAUSED_AFTER_MS - 1)).toBe(false);
        expect(read(at + SHARE_PAUSED_AFTER_MS)).toBe(true);
    });

    it("clears as soon as the frames move again", () => {
        const stalled = watchCapture(undefined, { frames: 300, at });
        const moving = watchCapture(stalled, { frames: 330, at: at + 10_000 });
        expect(sharePaused({ muted: false, surface: "window", watch: moving, at: at + 10_000 })).toBe(
            false
        );
    });

    it("never reads a still screen or tab as a minimized window", () => {
        const watch = watchCapture(undefined, { frames: 0, at });
        for (const surface of ["monitor", "browser", undefined])
            expect(sharePaused({ muted: false, surface, watch, at: at + 60_000 })).toBe(false);
    });

    it("believes the browser's own mute on any surface", () => {
        expect(sharePaused({ muted: true, surface: "monitor", watch: undefined, at })).toBe(true);
    });

    it("reads a window filmed at a single pixel as minimized", () => {
        const watch = watchCapture(undefined, { frames: 10, at });
        expect(sharePaused({ muted: false, surface: "window", width: 1, watch, at })).toBe(true);
    });

    it("reaches the viewers through the participant attribute", () => {
        expect(sharePausedOf({ [SHARE_PAUSED]: "1" })).toBe(true);
        expect(sharePausedOf({ [SHARE_PAUSED]: "" })).toBe(false);
        expect(sharePausedOf(undefined)).toBe(false);
        const said = peerState({ attributes: { [SHARE_PAUSED]: "1" }, isMicrophoneEnabled: true });
        expect(said.sharePaused).toBe(true);
        expect(peerState({ attributes: {}, isMicrophoneEnabled: true }).sharePaused).toBe(false);
    });
});

describe("the paused tile", () => {
    it("tells the sharer how to resume", () => {
        render(<StreamPausedCover whose="own" name="Miguel" />, { wrapper: MessagesWrapper });
        const cover = screen.getByRole("status");
        expect(cover.textContent).toContain("Stream paused");
        expect(cover.textContent).toContain("Bring it back to resume");
    });

    it("tells a viewer whose window it is", () => {
        render(<StreamPausedCover whose="theirs" name="Miguel" />, { wrapper: MessagesWrapper });
        expect(screen.getByRole("status").textContent).toContain(
            "Miguel's window is minimized or hidden."
        );
    });

    it("says it in Spanish too", () => {
        const html = renderToStaticMarkup(
            withMessages(<StreamPausedCover whose="theirs" name="Miguel" />, "es-ES")
        );
        expect(html).toContain("Directo en pausa");
        expect(html).toContain("La ventana de Miguel está minimizada u oculta.");
    });
});
