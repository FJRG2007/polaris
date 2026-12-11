// @vitest-environment jsdom

/**
 * An app page's screenshots never show a broken image: a capture whose file
 * does not load leaves the strip, and with none left the page shows the
 * fallback it gave the gallery instead of an empty or broken section.
 */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it } from "vitest";
import type { AppScreenshot } from "@/lib/apps/app-screenshots";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { ScreenshotGallery } from "@/app/(app)/apps/marketplace/[appId]/screenshot-gallery";

afterEach(cleanup);

function capture(slug: string): AppScreenshot {
    const file = (theme: string, form: string) => `/marketplace/${slug}-${theme}-en-${form}.webp`;
    return {
        dark: { desktop: file("dark", "desktop"), mobile: file("dark", "mobile") },
        light: { desktop: file("light", "desktop"), mobile: file("light", "mobile") }
    };
}

const FALLBACK = <div data-testid="fallback">placeholder</div>;

function gallery(shots: AppScreenshot[]) {
    return render(<ScreenshotGallery name="Fixture" shots={shots} fallback={FALLBACK} />, {
        wrapper: MessagesWrapper
    });
}

function imagesOf(slug: string, container: HTMLElement) {
    return Array.from(container.querySelectorAll("img")).filter((img) =>
        img.getAttribute("src")?.includes(`/${slug}-`)
    );
}

describe("ScreenshotGallery", () => {
    it("shows every capture that loads, with its position", () => {
        const { container } = gallery([capture("one"), capture("two")]);
        expect(imagesOf("one", container)).toHaveLength(2);
        expect(imagesOf("two", container)).toHaveLength(2);
        expect(screen.getByText("1 of 2")).toBeTruthy();
        expect(screen.queryByTestId("fallback")).toBeNull();
    });

    it("drops a capture whose file fails to load", () => {
        const { container } = gallery([capture("one"), capture("two")]);
        fireEvent.error(imagesOf("two", container)[0]!);
        expect(imagesOf("two", container)).toHaveLength(0);
        expect(imagesOf("one", container)).toHaveLength(2);
        // One capture left: no position and no paging.
        expect(screen.queryByText(/of 2/)).toBeNull();
        expect(screen.queryByTestId("fallback")).toBeNull();
    });

    it("shows the fallback once no capture loads", () => {
        const { container } = gallery([capture("one"), capture("two")]);
        fireEvent.error(imagesOf("one", container)[0]!);
        fireEvent.error(imagesOf("two", container)[0]!);
        expect(container.querySelectorAll("img")).toHaveLength(0);
        expect(screen.getByTestId("fallback")).toBeTruthy();
    });

    it("shows the fallback for an app with no captures", () => {
        const { container } = gallery([]);
        expect(container.querySelectorAll("img")).toHaveLength(0);
        expect(screen.getByTestId("fallback")).toBeTruthy();
    });
});
