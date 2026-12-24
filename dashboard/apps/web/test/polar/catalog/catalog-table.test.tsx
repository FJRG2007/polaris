// @vitest-environment jsdom

/**
 * The catalog table: one row per model with its limits and prices, a dash for
 * any figure no source published, sortable headers, the row's action on one
 * line, and the row opening the model's drawer. The drawer lists the providers
 * of the model with what Polar measured calling each.
 */

import { MessagesWrapper } from "../../setup/i18n";
import type { MarketItem } from "@/lib/marketplace/picks";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ModelProviderRow } from "@/lib/marketplace/providers";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const providers = vi.fn<(input: { entryId: string }) => Promise<ModelProviderRow[]>>();
vi.mock("@/app/(app)/polar/settings/marketplace/actions", () => ({
    marketProvidersAction: (input: { entryId: string }) => providers(input)
}));

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/lib/marketplace/picks", () => ({ targetOf: () => null }));

const {
    ModelTable,
    compactTokens,
    DASH,
    visibleColumns,
    marketColumns,
    ADDED_COLUMN,
    ACTIONS_COLUMN
} = await import("@/components/polar/model-market-table");
const { ProviderRows, percent } = await import("@/components/polar/model-market-drawer");
const { measuredOf } = await import("@/lib/marketplace/providers");

afterEach(() => {
    cleanup();
    providers.mockReset();
    vi.unstubAllGlobals();
});

const MODEL = {
    id: "models.dev:example/example-large",
    source: "models.dev",
    modelId: "example-large",
    maker: "Example Labs",
    name: "Example Large",
    description: "",
    inputs: ",text,image,",
    outputs: ",text,",
    kind: "text",
    contextTokens: 400_000,
    maxOutputTokens: 128_000,
    maxInputTokens: null,
    priceIn: 1.25,
    priceCachedIn: null,
    priceOut: 10,
    tokensPerSec: null,
    speedSource: "",
    openWeights: false,
    uncensored: false,
    license: "",
    tags: "",
    score: null,
    scoreSource: "",
    hosts: "",
    paramsB: null,
    releasedAt: null,
    use: { provider: "example", providerName: "Example", model: "example-large", hasKey: true },
    added: true,
    providers: 3
} as unknown as MarketItem;

function table(overrides: Partial<Parameters<typeof ModelTable>[0]> = {}) {
    const props = {
        items: [MODEL],
        sort: null,
        onSort: vi.fn(),
        hasMore: false,
        loading: false,
        dimmed: false,
        onMore: vi.fn(),
        onOpen: vi.fn(),
        renderActions: () => <button type="button">Remove</button>,
        ...overrides
    };
    render(<ModelTable {...props} />, { wrapper: MessagesWrapper });
    return props;
}

describe("catalog table", () => {
    it("shows limits and prices, and a dash for what no source published", () => {
        table();
        const row = screen.getByRole("row", { name: "Open Example Large" });
        const cells = within(row)
            .getAllByRole("cell")
            .map((cell) => cell.textContent);
        // The model cell starts with the maker's mark (a monogram here, whose
        // letters are part of the text but hidden from assistive technology).
        expect(cells[0]).toMatch(/Example Large$/);
        expect(cells.slice(1)).toEqual([
            "Example Labs",
            "3",
            "400K",
            "128K",
            DASH,
            "$1.25",
            DASH,
            "$10.00",
            DASH,
            "text, image -> text",
            DASH,
            DASH,
            "Added",
            "Remove"
        ]);
        expect(within(row).getAllByTitle("Not published").length).toBeGreaterThan(0);
        expect(within(row).getByTitle("400,000")).toBeTruthy();
    });

    it("sorts by a header and marks the sorted column", () => {
        const props = table({ sort: { by: "priceIn", dir: "asc" } });
        expect(
            screen.getByRole("columnheader", { name: /Input \$\/M/ }).getAttribute("aria-sort")
        ).toBe("ascending");
        fireEvent.click(screen.getByRole("button", { name: /^Context/ }));
        expect(props.onSort).toHaveBeenCalledWith({ by: "context", dir: "desc" });
        fireEvent.click(screen.getByRole("button", { name: /^Input \$\/M/ }));
        expect(props.onSort).toHaveBeenLastCalledWith({ by: "priceIn", dir: "desc" });
        // Providers and modalities are not stored columns, so they do not sort.
        expect(
            within(screen.getByRole("columnheader", { name: "Providers" })).queryByRole("button")
        ).toBeNull();
    });

    it("opens the drawer from the row, but not from its action", () => {
        const props = table();
        fireEvent.click(screen.getByRole("button", { name: "Remove" }));
        expect(props.onOpen).not.toHaveBeenCalled();
        fireEvent.click(screen.getByText("Example Labs"));
        expect(props.onOpen).toHaveBeenCalledWith(MODEL);
        fireEvent.keyDown(screen.getByRole("row", { name: "Open Example Large" }), {
            key: "Enter"
        });
        expect(props.onOpen).toHaveBeenCalledTimes(2);
    });

    it("keeps the row's actions on one line", () => {
        table();
        const group = screen.getByRole("button", { name: "Remove" }).parentElement!;
        expect(group.className.split(/\s+/)).toContain("flex-nowrap");
    });

    it("draws the header and skeleton rows while the first answer is on the way", () => {
        table({ items: null });
        expect(screen.getByRole("columnheader", { name: "Max output" })).toBeTruthy();
        expect(screen.queryByRole("row", { name: /^Open/ })).toBeNull();
    });

    it("formats token counts compactly", () => {
        expect(compactTokens(1_000_000, "en-US")).toBe("1M");
        expect(compactTokens(131_072, "en-US")).toBe("131.1K");
        expect(compactTokens(131_072, "es-ES")).toBe("131,1\u00a0mil");
        expect(compactTokens(null, "en-US")).toBe(DASH);
    });
});

const WORDS = { locale: "en-US", unknown: "?", tokensPerSec: String, perSecond: String };
const ALL = [...marketColumns(WORDS), ADDED_COLUMN, ACTIONS_COLUMN];
const REM = (ids: readonly string[]) =>
    ALL.filter((column) => ids.includes(column.id)).reduce((sum, column) => sum + column.rem, 0);

/** Lay the table out at `width` pixels: jsdom has no layout, so the frame's width is given. */
function atWidth(width: number) {
    vi.stubGlobal(
        "ResizeObserver",
        class {
            observe() {}
            disconnect() {}
        }
    );
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "clientWidth");
    Object.defineProperty(HTMLElement.prototype, "clientWidth", {
        configurable: true,
        get() {
            return (this as HTMLElement).hasAttribute("data-market-table") ? width : 0;
        }
    });
    return () => {
        if (original) Object.defineProperty(HTMLElement.prototype, "clientWidth", original);
    };
}

describe("catalog table width", () => {
    it("keeps every column while they fit, and drops the least telling first", () => {
        expect(visibleColumns(ALL, null).length).toBe(ALL.length);
        expect(visibleColumns(ALL, 4000).length).toBe(ALL.length);
        const narrow = visibleColumns(ALL, 960).map((column) => column.id);
        expect(narrow).toEqual([
            "model",
            "maker",
            "context",
            "priceIn",
            "priceOut",
            "speed",
            "score",
            "actions"
        ]);
        // A phone keeps the name, the input price while it fits, and the actions.
        expect(visibleColumns(ALL, 390).map((column) => column.id)).toEqual(["model", "actions"]);
        expect(visibleColumns(ALL, 480).map((column) => column.id)).toEqual([
            "model",
            "priceIn",
            "actions"
        ]);
        // Never dropped, however narrow: the name and the row's actions.
        expect(visibleColumns(ALL, 100).map((column) => column.id)).toEqual(["model", "actions"]);
    });

    it.each([
        // The settings pages at 1280 and 1920: the sidebar and the page's padding take ~20rem.
        [1280, 1280 - 320],
        [1920, 1920 - 320],
        // The deployment's marketplace has no settings sidebar.
        [1280, 1280],
        [1920, 1920]
    ])("fits a %ipx window (%ipx of table) without a sideways scroll", (_window, width) => {
        const restore = atWidth(width);
        try {
            table();
            const headers = screen.getAllByRole("columnheader");
            const ids = ALL.map((column) => column.id).filter((id) =>
                headers.some((header) =>
                    header.textContent?.startsWith(
                        {
                            model: "Model",
                            maker: "Maker",
                            providers: "Providers",
                            context: "Context",
                            maxOutput: "Max output",
                            maxInput: "Max input",
                            priceIn: "Input $/M",
                            priceCachedIn: "Cached $/M",
                            priceOut: "Output $/M",
                            speed: "Speed",
                            modalities: "Inputs -> outputs",
                            license: "License",
                            score: "Score",
                            added: "Added",
                            actions: "Actions"
                        }[id] ?? "-"
                    )
                )
            );
            expect(REM([...ids, "actions"]) * 16).toBeLessThanOrEqual(width);
            expect(headers.length).toBeGreaterThanOrEqual(6);
            // The table never asks for more than its frame: no fixed minimum width.
            expect(screen.getByRole("table").className).not.toMatch(/min-w-/);
            const row = screen.getByRole("row", { name: "Open Example Large" });
            expect(row.querySelector("[data-monogram], img, svg")).not.toBeNull();
        } finally {
            restore();
        }
    });

    it("shows every column when the window is wide enough for all of them", () => {
        const restore = atWidth(REM(ALL.map((column) => column.id)) * 16);
        try {
            table();
            expect(screen.getAllByRole("columnheader")).toHaveLength(ALL.length);
        } finally {
            restore();
        }
    });
});

describe("catalog table marks", () => {
    it("draws the maker's mark beside the name, and the providers' marks beside their count", () => {
        table({
            items: [
                {
                    ...MODEL,
                    id: "models.dev:openai/gpt-x",
                    maker: "OpenAI",
                    providerNames: ["OpenRouter", "Amazon Bedrock", "Example Cloud", "Fourth"]
                } as MarketItem
            ]
        });
        const row = screen.getByRole("row", { name: "Open Example Large" });
        const [modelCell, , providersCell] = within(row).getAllByRole("cell");
        // OpenAI has a mark of its own: drawn, not a monogram.
        expect(modelCell!.querySelector("svg, img")).not.toBeNull();
        expect(modelCell!.querySelector("[data-monogram]")).toBeNull();
        const marks = providersCell!.querySelector("[data-provider-marks]")!;
        expect(marks.children).toHaveLength(3);
        expect(providersCell!.textContent).toMatch(/3$/);
    });
});

describe("model drawer providers", () => {
    it("lists each provider with its prices, limits and what was measured", async () => {
        providers.mockResolvedValue([
            {
                id: "models.dev:example/example-large",
                name: "Example Labs",
                source: "models.dev",
                modelId: "example-large",
                contextTokens: 400_000,
                maxOutputTokens: 128_000,
                priceIn: 1.25,
                priceCachedIn: 0.125,
                priceOut: 10,
                measured: { calls: 200, successRate: 0.985, latencyMs: 1234 }
            },
            {
                id: "openrouter:example/example-large",
                name: "OpenRouter",
                source: "openrouter",
                modelId: "example/example-large",
                contextTokens: null,
                maxOutputTokens: null,
                priceIn: 1.5,
                priceCachedIn: null,
                priceOut: 12,
                measured: null
            }
        ]);
        render(<ProviderRows entryId={MODEL.id} />, { wrapper: MessagesWrapper });
        await waitFor(() => expect(screen.getByText("OpenRouter")).toBeTruthy());
        expect(providers).toHaveBeenCalledWith({ entryId: MODEL.id });
        expect(screen.getByText("98.5% success over 200 calls - 1.2 s average")).toBeTruthy();
        expect(screen.getByText("Not called from here yet")).toBeTruthy();
        expect(screen.getByText("$0.13")).toBeTruthy();
        expect(screen.getAllByText(DASH).length).toBe(3);
    });

    it("says so when nobody lists the model, and offers a retry when the read fails", async () => {
        providers.mockResolvedValueOnce([]);
        render(<ProviderRows entryId="models.dev:none/none" />, { wrapper: MessagesWrapper });
        await waitFor(() => expect(screen.getByText("No provider lists this model.")).toBeTruthy());
        cleanup();
        providers.mockRejectedValueOnce(new Error("down"));
        render(<ProviderRows entryId="models.dev:other/other" />, { wrapper: MessagesWrapper });
        await waitFor(() =>
            expect(screen.getByRole("alert").textContent).toContain("Could not load the providers.")
        );
    });

    it("measures success and latency from hourly sums, and nothing from none", () => {
        expect(
            measuredOf({ successes: 0, failures: 0, latencyMsSum: 0, latencyCount: 0 })
        ).toBeNull();
        expect(
            measuredOf({ successes: 3, failures: 1, latencyMsSum: 900, latencyCount: 3 })
        ).toEqual({
            calls: 4,
            successRate: 0.75,
            latencyMs: 300
        });
        expect(percent(0.75)).toBe("75%");
    });
});
