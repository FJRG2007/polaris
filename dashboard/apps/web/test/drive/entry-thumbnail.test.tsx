// @vitest-environment jsdom

/**
 * Coming back to a folder of videos paints their frames on the first render:
 * no icon first, and no second draw of a frame the browser already took.
 */

import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { dropStills, stillFor, stillKey } from "@/lib/drive/video-still";
import { EntryThumbnail, driveThumbnailUrls } from "@/app/(app)/drive/entry-thumbnail";

const STILL = "data:image/webp;base64,AAAA";

beforeEach(() => dropStills());
afterEach(cleanup);

describe("a video tile that has been drawn before", () => {
    it("shows its frame at once and never the icon", async () => {
        const version = "1-10";
        const { video } = driveThumbnailUrls("c1", "clips/a.mp4", version);
        await stillFor(stillKey(video, version), async () => STILL);

        const { container } = render(
            <EntryThumbnail connectionId="c1" path="clips/a.mp4" version={version} moving>
                <span data-testid="icon" />
            </EntryThumbnail>
        );

        expect(container.querySelector("img")?.getAttribute("src")).toBe(STILL);
        expect(container.querySelector("[data-testid=icon]")).toBeNull();
    });

    it("shows the icon for a file nobody has drawn", () => {
        const { container } = render(
            <EntryThumbnail connectionId="c1" path="clips/b.mp4" version="1-10" moving>
                <span data-testid="icon" />
            </EntryThumbnail>
        );
        expect(container.querySelector("[data-testid=icon]")).not.toBeNull();
        vi.restoreAllMocks();
    });
});
