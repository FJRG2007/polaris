// @vitest-environment jsdom

/**
 * The share picker's first opening: the names are read ahead, once, when the
 * call's host mounts, so the picker draws tiles at once instead of
 * placeholders. Its own file, so the list starts empty.
 */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { DesktopShareSources, PolarisDesktop } from "@/lib/desktop-bridge";
import {
    DesktopSharePickerHost,
    pickDesktopShare,
    warmShareList
} from "@/app/(app)/chat/desktop-share-picker";

const listed: DesktopShareSources = {
    sound: true,
    sources: [
        { id: "screen:0:0", name: "Screen 1", kind: "screen", thumbnail: null, icon: null },
        { id: "window:42:0", name: "Notes", kind: "window", thumbnail: null, icon: null }
    ]
};

afterEach(cleanup);

describe("desktop share picker warm-up", () => {
    it("reads nothing on macOS, which has no list", () => {
        const shareSources = vi.fn(async () => listed);
        warmShareList({ platform: "darwin", shareSources } as unknown as PolarisDesktop);
        expect(shareSources).not.toHaveBeenCalled();
    });

    it("reads the names once, and the first opening draws them at once", async () => {
        const shareSources = vi.fn(async () => listed);
        const warm = { platform: "win32", shareSources } as unknown as PolarisDesktop;
        await act(async () => {
            warmShareList(warm);
            warmShareList(warm);
        });
        expect(shareSources).toHaveBeenCalledTimes(1);
        expect(shareSources).toHaveBeenCalledWith({ thumbnails: false });

        // The app has not answered this opening yet: the tiles are the warm list.
        const slow = {
            platform: "win32",
            shareSources: vi.fn(() => new Promise<DesktopShareSources>(() => undefined))
        } as unknown as PolarisDesktop;
        render(<DesktopSharePickerHost />, { wrapper: MessagesWrapper });
        act(() => {
            void pickDesktopShare(slow);
        });
        expect(screen.getByRole("button", { name: /Notes/ })).toBeTruthy();
        expect(screen.queryByRole("list", { name: "Finding what you can share" })).toBeNull();
    });
});
