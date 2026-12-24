// @vitest-environment jsdom
/** A service's disk on the Polaris card is the whole of it, or said to be unknown. */

import { formatBytes } from "@polaris/core";
import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { FootprintPart } from "../../src/app/(app)/apps/containers/types";

let parts: FootprintPart[] = [];

vi.mock("@/components/use-live-resource", () => ({
    useLiveRead: () => ({
        data: {
            parts,
            rest: { containers: 0, cpuPercent: 0, memUsedBytes: 0 },
            memUsedBytes: 0,
            memTotalBytes: null,
            cpuPercent: 0,
            imageBytes: 0,
            writableBytes: 0,
            volumeBytes: 0,
            diskComplete: true,
            at: ""
        },
        loading: false,
        error: null,
        stale: null,
        refreshing: false,
        refresh: () => {}
    })
}));

const { PolarisFootprintCard } =
    await import("../../src/app/(app)/apps/containers/polaris-footprint");

const MB = 1024 * 1024;

function part(id: string, overrides: Partial<FootprintPart> = {}): FootprintPart {
    return {
        id,
        name: id,
        label: id,
        summary: "",
        image: "polaris/web:1",
        state: "running",
        networkMode: id === "main" ? "bridge" : "container:main",
        cpuPercent: 1,
        memUsedBytes: MB,
        writableBytes: 10 * MB,
        imageBytes: 100 * MB,
        volumes: [{ name: "data", path: "/data", usedBytes: 5 * MB }],
        ...overrides
    };
}

/** The disk cell of each row on screen, top to bottom. */
const disks = () =>
    screen
        .getAllByRole("row")
        .slice(1)
        .map((row) => (row as HTMLTableRowElement).cells[3]!);

/** The disk cell of the one service these parts make. */
function serviceDisk(...shown: FootprintPart[]): HTMLTableCellElement {
    parts = shown;
    render(<PolarisFootprintCard />, { wrapper: MessagesWrapper });
    expect(disks()).toHaveLength(1);
    return disks()[0]!;
}

afterEach(cleanup);

describe("a grouped service's disk", () => {
    it("counts a shared image and a shared volume once", () => {
        expect(serviceDisk(part("main"), part("side")).textContent).toBe(formatBytes(125 * MB));
    });

    it("keeps a shared image's size when only one part could read it", () => {
        const cell = serviceDisk(part("main"), part("side", { imageBytes: null }));
        expect(cell.textContent).toBe(formatBytes(125 * MB));
    });

    it("is unknown while a part has not been measured, and says which figure", () => {
        const cell = serviceDisk(part("main"), part("side", { writableBytes: null }));
        expect(cell.textContent).toBe("-");
        expect(cell.title).toContain("written not measured");
        expect(cell.title).toContain(`image ${formatBytes(100 * MB)}`);

        fireEvent.click(screen.getByRole("button", { name: /2 containers/ }));
        expect(disks().map((one) => one.textContent)).toEqual(["-", formatBytes(115 * MB), "-"]);
    });

    it("is unknown while a volume has not been measured", () => {
        const unread = [{ name: "cache", path: "/cache", usedBytes: null }];
        const cell = serviceDisk(part("main"), part("side", { volumes: unread }));
        expect(cell.textContent).toBe("-");
        expect(cell.title).toContain("cache not measured");
    });

    it("is whole for a service with no volumes", () => {
        const cell = serviceDisk(part("main", { volumes: [] }));
        expect(cell.textContent).toBe(formatBytes(110 * MB));
    });

    it("is unknown while an image of its own has no size", () => {
        const cell = serviceDisk(part("main"), part("side", { image: "socat", imageBytes: null }));
        expect(cell.textContent).toBe("-");
        expect(cell.title).toContain("image not measured");
    });
});
