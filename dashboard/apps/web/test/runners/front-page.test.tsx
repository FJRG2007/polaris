/** The front page: one row per repository, whatever serves it. */

import { MessagesWrapper } from "../setup/i18n";
import { describe, expect, it, vi } from "vitest";
import { translatorFor } from "@/lib/i18n/translate";
import { renderToReadableStream } from "react-dom/server";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
vi.mock("@/lib/session", () => ({ requirePermission: async () => ({ id: "me" }) }));
vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/lib/i18n/request", () => ({ getTranslations: async () => translatorFor("en-US", "runners") }));
vi.mock("@/app/(app)/apps/runners/setup-path", () => ({ SetupPath: () => null }));
vi.mock("@/lib/runners/actions-api", () => ({ listRuns: async () => ({ data: { runs: [], next: null } }) }));
vi.mock("@/lib/runners/served-repos", () => ({
    listServedRepos: async () => [
        {
            key: "acme/site",
            owner: "acme",
            repo: "site",
            queued: 0,
            pools: [
                { id: "p1", name: "one", hostName: null, up: true },
                { id: "p2", name: "two", hostName: null, up: false }
            ],
            running: [
                {
                    id: "j",
                    name: "polaris-a",
                    workflow: "CI",
                    jobName: "build",
                    runId: "7",
                    actor: "someone",
                    ref: "refs/pull/12/merge",
                    sha: "abcdef0123456789"
                }
            ]
        }
    ]
}));

const { default: RunnersPage } = await import("@/app/(app)/apps/runners/page");

describe("the runners front page", () => {
    it("lists a repository once, with what is running on it", async () => {
        const page = await RunnersPage({ searchParams: Promise.resolve({}) });
        const stream = await renderToReadableStream(<MessagesWrapper>{page}</MessagesWrapper>);
        await stream.allReady;
        const html = await new Response(stream).text();
        expect(html.match(/href="\/apps\/runners\/repos\/acme\/site"/g)).toHaveLength(1);
        expect(html).toContain('href="/apps/runners/repos/acme/site/runs/7"');
        expect(html).toContain("#12");
        expect(html).toContain("No runs");
    });
});
