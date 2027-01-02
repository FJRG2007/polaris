/** Runners screens do not wait for GitHub, and paint again from what the tab kept. */

// @vitest-environment jsdom

import { MessagesWrapper } from "../setup/i18n";
import { translatorFor } from "@/lib/i18n/translate";
import { afterEach, describe, expect, it, vi } from "vitest";
import { renderToReadableStream } from "react-dom/server.edge";
import { cleanup, render, screen } from "@testing-library/react";

vi.mock("next/navigation", () => ({
    useRouter: () => ({ refresh: vi.fn() }),
    usePathname: () => "/apps/runners",
    useSearchParams: () => new URLSearchParams()
}));
vi.mock("@/lib/session", () => ({ requirePermission: async () => ({ id: "me" }) }));
vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => translatorFor("en-US", "runners") }));
vi.mock("@/app/(app)/apps/runners/setup-path", () => ({ SetupPath: () => null }));
// GitHub never answers.
vi.mock("@/lib/runners/actions-api", () => ({ listRuns: () => new Promise(() => undefined) }));
vi.mock("@/lib/runners/served-repos", () => ({
    listServedRepos: async () => [
        { key: "acme/site", owner: "acme", repo: "site", queued: 0, pools: [], running: [] }
    ]
}));

const { default: RunnersPage } = await import("@/app/(app)/apps/runners/page");
const { default: RunnersLoading } = await import("@/app/(app)/apps/runners/loading");
const { Keep } = await import("@/app/(app)/apps/runners/kept");

afterEach(() => {
    cleanup();
    sessionStorage.clear();
});

describe("opening the runners", () => {
    it("sends the frame and the rows while GitHub has not answered", async () => {
        const page = await RunnersPage({ searchParams: Promise.resolve({}) });
        const stream = await renderToReadableStream(<MessagesWrapper>{page}</MessagesWrapper>);
        const reader = stream.getReader();
        const { value } = await reader.read();
        expect(new TextDecoder().decode(value)).toContain('href="/apps/runners/repos/acme/site"');
        await reader.cancel();
    });

    it("paints the last rows on a second visit, before the server answers", () => {
        const repos = [{ key: "acme/site", repo: "site", running: [], queued: 0, up: true, trouble: false }];
        render(<Keep name="front" value={repos} />);
        cleanup();
        render(<RunnersLoading />, { wrapper: MessagesWrapper });
        expect(screen.getByRole("link", { name: "acme/site" })).toBeTruthy();
    });
});
