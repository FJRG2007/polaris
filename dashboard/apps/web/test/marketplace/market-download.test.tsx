// @vitest-environment jsdom

/**
 * Downloading an open-weight model from the marketplace: the dialog opens on a
 * place that can take it with the recommended file chosen and its estimate
 * shown, recomputes when another file is picked, and sends the download for
 * the place and file on screen. The filters it is reached from travel in the
 * address, and an old Local models search lands on them.
 */

import { MessagesWrapper } from "../setup/i18n";
import { afterEach, describe, expect, it, vi } from "vitest";
import { marketSearchSchema, marketWhere } from "@/lib/marketplace/search";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { filtersFromAddress, marketplaceHref, oldSearchTarget } from "@/lib/marketplace/address";
import {
    DownloadDialog,
    firstTarget,
    type Plan,
    type PlanTarget
} from "@/components/polar/model-market-download";

afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
});

const GIB = 1024 ** 3;
const COMPUTER = "6f1d2c3b-4a59-4e6f-8a7b-9c0d1e2f3a4b";

const rated = (quant: string, verdict: "fits" | "tight" | "no", speed: number) => ({
    quant,
    verdict,
    tokensPerSecond: speed,
    placement: "gpu" as const,
    memoryBytes: 6 * GIB,
    vramBytes: 6 * GIB,
    ramBytes: 0,
    diskNeededBytes: 5 * GIB,
    diskFreeBytes: 100 * GIB,
    diskOk: true,
    maxContext: 32_768,
    blocked: null
});

const target = (extra: Partial<PlanTarget>): PlanTarget => ({
    kind: "computer",
    id: COMPUTER,
    name: "Desk",
    reason: null,
    measured: true,
    estimates: [rated("Q4_K_M", "fits", 42), rated("Q8_0", "tight", 21)],
    recommended: "Q4_K_M",
    downloads: [],
    ...extra
});

const PLAN: Plan = {
    context: 8192,
    repo: {
        id: "owner/Model-GGUF",
        format: "gguf",
        gated: false,
        paramsB: 8,
        architecture: "llama",
        contextLength: 131_072,
        uses: [],
        license: null,
        projector: null,
        totalBytes: 0,
        quants: [
            {
                quant: "Q4_K_M",
                bits: 4.6,
                sizeBytes: 4.6 * GIB,
                sharded: false,
                blocked: null,
                files: [{ path: "m-Q4_K_M.gguf", sizeBytes: 4.6 * GIB, sha256: "a".repeat(64) }]
            },
            {
                quant: "Q8_0",
                bits: 8.5,
                sizeBytes: 8 * GIB,
                sharded: false,
                blocked: null,
                files: [{ path: "m-Q8_0.gguf", sizeBytes: 8 * GIB, sha256: null }]
            }
        ]
    },
    targets: [target({})]
};

function stubFetch(plan: Plan) {
    const posts: unknown[] = [];
    vi.stubGlobal(
        "fetch",
        vi.fn(async (url: string, init?: RequestInit) => {
            if (init?.method === "POST") {
                posts.push(JSON.parse(String(init.body)));
                return new Response("{}", { status: 200 });
            }
            if (String(url).includes("progress=1"))
                return new Response(JSON.stringify({ targets: [] }), { status: 200 });
            return new Response(JSON.stringify(plan), { status: 200 });
        })
    );
    return posts;
}

describe("DownloadDialog", () => {
    it("opens on the recommended file with its estimate, and sends the download for the place and file shown", async () => {
        const posts = stubFetch(PLAN);
        render(
            <DownloadDialog
                repoId="owner/Model-GGUF"
                name="Model"
                onClose={() => undefined}
                onSearchBuilds={() => undefined}
            />,
            { wrapper: MessagesWrapper }
        );
        const files = await screen.findByRole("radiogroup", { name: "File" });
        const recommended = within(files).getByRole("radio", { checked: true });
        expect(within(recommended).getByText("Q4_K_M")).toBeTruthy();
        expect(within(recommended).getByText("Recommended")).toBeTruthy();
        const panel = screen.getByRole("region", { name: "Estimate" });
        expect(within(panel).getByText("Fits")).toBeTruthy();
        expect(within(panel).getByText("About 42 tokens/s")).toBeTruthy();

        // Another file: the estimate follows it.
        fireEvent.click(within(files).getByText("Q8_0"));
        expect(
            within(screen.getByRole("region", { name: "Estimate" })).getByText("Tight")
        ).toBeTruthy();

        fireEvent.click(screen.getByRole("button", { name: "Download to Desk" }));
        await waitFor(() => expect(posts).toHaveLength(1));
        expect(posts[0]).toEqual({
            target: { kind: "computer", id: COMPUTER },
            action: { kind: "download", repo: "owner/Model-GGUF", quant: "Q8_0" }
        });
    });

    it("says why a place cannot take it and offers no download there", async () => {
        stubFetch({ ...PLAN, targets: [target({ reason: "update-desktop" })] });
        render(
            <DownloadDialog
                repoId="owner/Model-GGUF"
                name="Model"
                onClose={() => undefined}
                onSearchBuilds={() => undefined}
            />,
            { wrapper: MessagesWrapper }
        );
        expect(
            await screen.findByText(
                "Update Polaris Desktop on this computer to download models from here."
            )
        ).toBeTruthy();
        expect(
            (screen.getByRole("button", { name: "Download to Desk" }) as HTMLButtonElement).disabled
        ).toBe(true);
    });

    it("offers to look for builds when the repository has no GGUF files", async () => {
        stubFetch({ ...PLAN, repo: { ...PLAN.repo, quants: [] } });
        const search = vi.fn();
        render(
            <DownloadDialog
                repoId="owner/Model"
                name="Model"
                onClose={() => undefined}
                onSearchBuilds={search}
            />,
            { wrapper: MessagesWrapper }
        );
        fireEvent.click(await screen.findByRole("button", { name: "Find downloadable builds" }));
        expect(search).toHaveBeenCalledWith("Model");
    });

    it("shows a download under way with pause and cancel", async () => {
        stubFetch({
            ...PLAN,
            targets: [
                target({
                    downloads: [
                        {
                            ref: "hf.co/owner/Model-GGUF:Q4_K_M",
                            quant: "Q4_K_M",
                            phase: "downloading",
                            code: null,
                            receivedBytes: GIB,
                            sizeBytes: 4 * GIB,
                            checked: true
                        }
                    ]
                })
            ]
        });
        render(
            <DownloadDialog
                repoId="owner/Model-GGUF"
                name="Model"
                onClose={() => undefined}
                onSearchBuilds={() => undefined}
            />,
            { wrapper: MessagesWrapper }
        );
        const list = await screen.findByRole("list", { name: "Downloads" });
        expect(within(list).getByText("Downloading")).toBeTruthy();
        expect(within(list).getByRole("button", { name: "Pause" })).toBeTruthy();
        expect(within(list).getByRole("button", { name: "Cancel" })).toBeTruthy();
    });
});

describe("firstTarget", () => {
    it("prefers a ready place where the recommended file fits", () => {
        const off = target({ id: "a", reason: "offline" });
        const tight = target({ id: "b", estimates: [rated("Q4_K_M", "tight", 9)] });
        const fits = target({ id: "c" });
        expect(firstTarget([off, tight, fits])?.id).toBe("c");
        expect(firstTarget([off, tight])?.id).toBe("b");
        expect(firstTarget([off])?.id).toBe("a");
    });
});

describe("marketplace address", () => {
    it("reads only known filters and writes them back", () => {
        const read = filtersFromAddress(
            new URLSearchParams(
                "q=qwen&runsOn=computer,bogus,server&size=small&uncensored=1&kind=evil"
            )
        );
        expect(read).toEqual({
            q: "qwen",
            runsOn: ["computer", "server"],
            size: ["small"],
            uncensored: true
        });
        expect(marketplaceHref({ runsOn: ["server"] })).toBe(
            "/polar/settings/marketplace?runsOn=server"
        );
    });

    it("sends an old Local models search to the marketplace", () => {
        expect(oldSearchTarget({ q: "gemma" })).toBe(
            "/polar/settings/marketplace?q=gemma&runsOn=server"
        );
        expect(oldSearchTarget({ tab: "discover" })).toBe(
            "/polar/settings/marketplace?runsOn=server"
        );
        expect(oldSearchTarget({})).toBeNull();
    });
});

describe("marketplace search", () => {
    it("narrows to downloadable GGUF builds, the cloud, and size bands in the database", () => {
        const where = marketWhere(
            marketSearchSchema.parse({ runsOn: ["computer"], size: ["small", "huge"] })
        );
        expect(where).toEqual({
            AND: [
                { source: "huggingface", tags: { contains: ",gguf," } },
                { OR: [{ paramsB: { gte: 0, lt: 4 } }, { paramsB: { gte: 40 } }] }
            ]
        });
        const both = marketWhere(marketSearchSchema.parse({ runsOn: ["server", "cloud"] }));
        expect(JSON.stringify(both)).toContain("hfrouter");
        expect(marketSearchSchema.safeParse({ runsOn: ["moon"] }).success).toBe(false);
    });
});
