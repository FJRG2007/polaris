// @vitest-environment jsdom

/**
 * Which logo a browser gets in Analytics' tables and in the shared session marks:
 * Polaris' own apps wear Polaris' star, a known browser its logo, anything else the globe.
 */

import { cleanup, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { BrowserMark } from "../../../../packages/ui/src/downloads/account/client-marks";
import { ClientMark } from "@/app/(app)/analytics/client-mark";
import { isPolarisClient, markFor } from "@/lib/analytics-marks";

afterEach(cleanup);

const STAR = "M12 4l1.9 6.6L20 12l-6.1 1.4L12 20l-1.9-6.6L4 12l6.1-1.4L12 4z";

describe("which names are Polaris' own apps", () => {
    it("takes the desktop and phone apps, with or without a version", () => {
        for (const name of ["Polaris Desktop", "Polaris Desktop 0.1.188", "Polaris Mobile", "polaris mobile 2.1", "Polaris Extension"]) {
            expect(isPolarisClient(name), name).toBe(true);
        }
    });

    it("leaves browsers and lookalikes alone", () => {
        for (const name of ["Chrome", "Polarisation", "Not Polaris Desktop", "Unknown", "", null, undefined]) {
            expect(isPolarisClient(name), String(name)).toBe(false);
        }
        expect(markFor("browser", "Polaris Desktop")).toBeNull();
        expect(markFor("browser", "Chrome 152")).toBe("chrome");
    });
});

describe("the mark drawn in the tables", () => {
    it("draws Polaris' star for Polaris Desktop, not the globe", () => {
        const { container } = render(<ClientMark type="browser" value="Polaris Desktop" />);
        expect(container.querySelector(`path[d="${STAR}"]`)).not.toBeNull();
        expect(container.querySelector("img")).toBeNull();
    });

    it("draws the star for the phone app and a versioned name too", () => {
        for (const value of ["Polaris Mobile", "Polaris Desktop 0.1.188"]) {
            const { container, unmount } = render(<ClientMark type="browser" value={value} />);
            expect(container.querySelector(`path[d="${STAR}"]`), value).not.toBeNull();
            unmount();
        }
    });

    it("draws a known browser's logo, and the globe for one with none", () => {
        const known = render(<ClientMark type="browser" value="Firefox" />);
        expect(known.container.querySelector('path[fill="#FF7139"]')).not.toBeNull();
        known.unmount();
        const own = render(<ClientMark type="browser" value="Samsung Internet" />);
        expect(own.container.querySelector("img")?.getAttribute("src")).toBe("/analytics-marks/browser/samsung.svg");
        own.unmount();
        const unknown = render(<ClientMark type="browser" value="Unknown" />);
        expect(unknown.container.querySelector("img")).toBeNull();
        expect(unknown.container.querySelector(`path[d="${STAR}"]`)).toBeNull();
        expect(unknown.container.querySelector("svg")).not.toBeNull();
    });

    it("does not give an operating system the browser rule", () => {
        const { container } = render(<ClientMark type="os" value="Polaris Desktop" />);
        expect(container.querySelector(`path[d="${STAR}"]`)).toBeNull();
    });
});

describe("the shared browser mark (Sessions, passkeys, devices)", () => {
    it("draws Polaris' star for Polaris Desktop and Polaris Mobile", () => {
        for (const browser of ["Polaris Desktop", "Polaris Mobile"]) {
            const { container, unmount } = render(<BrowserMark browser={browser} />);
            expect(container.querySelector(`path[d="${STAR}"]`), browser).not.toBeNull();
            unmount();
        }
    });
});
