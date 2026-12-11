// @vitest-environment jsdom

/**
 * A store card's preview never shows a broken image: a capture or photograph
 * whose file does not load gives way to the designed placeholder.
 */

import { afterEach, describe, expect, it } from "vitest";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { isBrokenImage, StorePreview, type StoreShot } from "../../src/marketplace/store-card";

afterEach(cleanup);

const shot: StoreShot = {
    dark: {
        desktop: "/marketplace/fixture-dark-en-desktop.webp",
        mobile: "/marketplace/fixture-dark-en-mobile.webp"
    },
    light: {
        desktop: "/marketplace/fixture-light-en-desktop.webp",
        mobile: "/marketplace/fixture-light-en-mobile.webp"
    }
};

function preview(props: { shot?: StoreShot | null; photo?: string | null }) {
    return render(
        <StorePreview
            name="Fixture app"
            summary="An app for the test."
            mark={<span />}
            tint="#123456"
            ink="#ffffff"
            shot={props.shot ?? null}
            photo={props.photo ?? null}
            alt="Fixture app preview"
        />
    );
}

describe("StorePreview", () => {
    it("shows the capture while it loads", () => {
        const { container } = preview({ shot });
        expect(container.querySelectorAll("img")).toHaveLength(2);
        expect(container.querySelector("[data-preview='placeholder']")).toBeNull();
    });

    it("draws the placeholder once a capture fails to load", () => {
        const { container } = preview({ shot });
        fireEvent.error(container.querySelector("img")!);
        expect(container.querySelectorAll("img")).toHaveLength(0);
        expect(container.querySelector("[data-preview='placeholder']")).not.toBeNull();
    });

    it("draws the placeholder once a photograph fails to load", () => {
        const { container } = preview({ photo: "/device-photos/fixture.webp" });
        fireEvent.error(container.querySelector("img")!);
        expect(container.querySelector("[data-preview='photo']")).toBeNull();
        expect(container.querySelector("[data-preview='placeholder']")).not.toBeNull();
    });
});

describe("isBrokenImage", () => {
    const image = (complete: boolean, naturalWidth: number, currentSrc: string) =>
        ({ complete, naturalWidth, currentSrc }) as HTMLImageElement;

    it("is true only for an image that finished with no picture", () => {
        expect(isBrokenImage(image(true, 0, "/marketplace/missing.webp"))).toBe(true);
        expect(isBrokenImage(image(true, 1440, "/marketplace/there.webp"))).toBe(false);
        // Still loading, or lazy and not asked for yet.
        expect(isBrokenImage(image(false, 0, "/marketplace/later.webp"))).toBe(false);
        expect(isBrokenImage(image(true, 0, ""))).toBe(false);
    });
});
