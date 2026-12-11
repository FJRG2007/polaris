/**
 * BUG-0333: choosing a section of a telemetry project redrew the whole screen.
 *
 * Next draws every segment as its own React tree, keyed by the segment. A
 * screen whose sections are addresses under one catch-all (`[[...rest]]`,
 * `[[...tab]]`) is a different segment per section, so a frame drawn by the
 * page - the heading, the rail, what they read - was thrown away and drawn
 * again from skeletons on every click. The rule these screens are held to: the
 * frame lives in the layout above the catch-all, the catch-all's page draws
 * nothing of its own, and a loading boundary that draws nothing sits beside it
 * so the prefetch reaches the route and a click moves at once.
 */

import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { existsSync, readFileSync } from "node:fs";
import { projectRouteOf, searchFrom } from "@/app/(app)/telemetry/paths";

const APP = join(__dirname, "..", "..", "src", "app", "(app)");
const read = (...parts: string[]) => readFileSync(join(APP, ...parts), "utf8");

/** Each tabbed screen: the folder whose layout draws the frame, its catch-all,
 *  and the component that frame is. */
const FRAMES = [
    { at: "telemetry/[project]", rest: "[[...rest]]", frame: "ProjectShell" },
    { at: "apps/installed/[id]", rest: "[[...tab]]", frame: "InstalledAppScreen" },
    { at: "game-servers/[id]", rest: "[[...tab]]", frame: "InstalledAppScreen" }
] as const;

describe.each(FRAMES)("the frame of $at", ({ at, rest, frame }) => {
    it("is drawn by the layout above the sections", () => {
        expect(existsSync(join(APP, at, "layout.tsx"))).toBe(true);
        expect(read(at, "layout.tsx")).toMatch(new RegExp(`<${frame}\\b`));
    });

    it("is not drawn again by a section's page", () => {
        const page = read(at, rest, "page.tsx");
        expect(page).not.toMatch(new RegExp(`<${frame}\\b`));
        expect(page).not.toMatch(/<TelemetryView\b/);
    });

    it("has a loading boundary beside the sections that draws nothing", () => {
        const loading = read(at, rest, "loading.tsx");
        expect(loading).toMatch(/return null;/);
        expect(loading).not.toMatch(/Skeleton/);
    });
});

describe("which section a project address is open on", () => {
    it("opens on the issues", () => {
        expect(projectRouteOf("/telemetry/web")).toEqual({ section: "issues", itemId: null });
    });

    it("reads the section and the item", () => {
        expect(projectRouteOf("/telemetry/web/events/ev%201")).toEqual({ section: "events", itemId: "ev 1" });
        expect(projectRouteOf("/telemetry/web/settings")).toEqual({ section: "settings", itemId: null });
    });

    it("lands a mistyped section on the issues and keeps an undecodable item as typed", () => {
        expect(projectRouteOf("/telemetry/web/setings")).toEqual({ section: "issues", itemId: null });
        expect(projectRouteOf("/telemetry/web/issues/%E0%A4%A")).toEqual({ section: "issues", itemId: "%E0%A4%A" });
    });

    it("reads the search and order the address carries, or the defaults", () => {
        expect(searchFrom({ query: null, sort: null })).toEqual({ query: "is:unresolved", sort: "lastSeen" });
        expect(searchFrom({ query: "is:resolved", sort: "events" })).toEqual({ query: "is:resolved", sort: "events" });
        expect(searchFrom({ query: "", sort: "nope" })).toEqual({ query: "", sort: "lastSeen" });
    });
});
