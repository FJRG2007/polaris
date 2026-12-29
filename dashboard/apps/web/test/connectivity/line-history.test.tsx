/**
 * The internet lines on Router > Connectivity: a skeleton while the read is out,
 * a way to the equipment screen with nothing watched, and each line's state,
 * share of time up and outages in both languages.
 */

import { withMessages } from "../setup/i18n";
import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { RouterLineHistory } from "@/lib/router/alerts/line-report";

let routers: RouterLineHistory[] | null = null;

vi.mock("@/components/use-live-resource", () => ({
    useLiveResource: () => ({ data: routers, error: null })
}));
vi.mock("@/components/display-format", () => ({
    useDisplayFormat: () => ({
        dateTime: (value: number) => new Date(value).toISOString().slice(0, 16).replace("T", " "),
        number: (value: number, options?: Intl.NumberFormatOptions) =>
            new Intl.NumberFormat("en-US", options).format(value)
    })
}));

const { LineHistorySection } = await import("@/app/(app)/router/connectivity/line-history");

const draw = (locale: "en-US" | "es-ES" = "en-US") =>
    renderToStaticMarkup(withMessages(<LineHistorySection />, locale));

const AT = Date.UTC(2026, 0, 1);

describe("the internet lines", () => {
    it("waits in a skeleton, then says when nothing is watched", () => {
        routers = null;
        expect(draw()).not.toContain("No lines watched yet");
        routers = [];
        expect(draw()).toContain("No lines watched yet");
        expect(draw()).toContain('href="/router/equipment"');
    });

    it("shows a line that is down while its router answers", () => {
        routers = [
            {
                id: "r1",
                name: "Home router",
                answering: true,
                lines: [
                    {
                        port: "ether2",
                        name: "Satellite",
                        state: "down",
                        address: "203.0.113.10/24",
                        watchedFrom: AT,
                        uptime: { day: 0.99999, week: 0.5, month: null },
                        outages: [
                            { from: AT + 3_600_000, to: null },
                            { from: AT, to: AT + 5 * 60_000 }
                        ],
                        more: 2
                    }
                ]
            }
        ];
        const html = draw();
        expect(html).toContain("Satellite");
        expect(html).toContain("Down since 2026-01-01 01:00");
        expect(html).toContain("5 min");
        expect(html).toContain("99.99%");
        expect(html).not.toContain("100%");
        expect(html).toContain("2 earlier outages");
        expect(draw("es-ES")).toContain("Caída desde");
    });
});
