/**
 * Reading what an update carries from GitHub: one comparison, paged and
 * bounded, newest first, with the severity taken from both the commits'
 * trailers and the vulnerability write-ups the range marks fixed. And the
 * quiet hour, from the deployment's own activity.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const github = vi.hoisted(() => vi.fn());
vi.mock("@/lib/update-service", () => ({ github }));
vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_REPO: "example/polaris" }) }));
const settings = vi.hoisted(() => new Map<string, string>());
vi.mock("@/lib/setting-store", () => ({
    getSetting: async (key: string) => settings.get(key) ?? null,
    setSetting: async (key: string, value: string) => void settings.set(key, value)
}));
const auditLog = vi.hoisted(() => ({ findMany: vi.fn(async () => [] as { at: Date }[]) }));
const session = vi.hoisted(() => ({ findMany: vi.fn(async () => [] as { createdAt: Date }[]) }));
const hospitalityOrderLine = vi.hoisted(() => ({ findMany: vi.fn(async () => [] as { createdAt: Date }[]) }));
const hospitalityPayment = vi.hoisted(() => ({ findMany: vi.fn(async () => [] as { createdAt: Date }[]) }));
const meetingParticipant = vi.hoisted(() => ({ findMany: vi.fn(async () => [] as { joinedAt: Date }[]) }));
vi.mock("@polaris/db", () => ({
    prisma: { auditLog, session, hospitalityOrderLine, hospitalityPayment, meetingParticipant }
}));
// Hospitality answers through its extension, as it does on a server that
// installed it: its own reads, against the tables mocked above.
vi.mock("@/lib/app-extensions/installed", async () => {
    const { hospitalityExtension } = await import("@polaris-app/hospitality/src/lib/hospitality-extension");
    return { installedExtensions: () => [hospitalityExtension] };
});
vi.mock("@/lib/apps/install-presence", () => ({ isAppInstalled: async () => true }));
vi.mock("@/lib/app-bundles/code", () => ({ withBundleSlot: (slot: unknown) => slot, bundleClientUrl: () => null }));
const catalog = vi.hoisted(() => ({
    plugins: [{ id: "hercules-stream100", name: "Hercules Stream 100", claims: [{ name: "Hercules Stream 100" }] }]
}));
vi.mock("@/lib/device-plugins-catalog", () => ({ publishedPluginCatalog: async () => catalog }));

const fetchMock = vi.fn();
vi.stubGlobal("fetch", fetchMock);

const { updateChangelog, quietestHour, quietHour, DEFAULT_QUIET_HOUR } = await import(
    "@/lib/update-changelog"
);

function commit(sha: string, message: string) {
    return { sha, commit: { message } };
}

beforeEach(() => {
    vi.clearAllMocks();
    settings.clear();
});

describe("what an update carries", () => {
    it("keeps a read range in the database for its slot, so the next process asks GitHub nothing", async () => {
        github.mockResolvedValueOnce({
            total_commits: 1,
            html_url: "https://github.com/example/polaris/compare/s1...s2",
            commits: [commit("4444444", "✨ feat(chat): stored")],
            files: []
        });
        const first = await updateChangelog("s1", "s2", "installed");
        expect(first?.entries.map((entry) => entry.title)).toEqual(["stored"]);
        const row = JSON.parse(settings.get("updates.changelog.installed")!);
        expect(row.key).toBe("2:s1...s2");

        // A fresh process: nothing in memory, the row is all there is.
        vi.resetModules();
        const again = await import("@/lib/update-changelog");
        github.mockClear();
        const second = await again.updateChangelog("s1", "s2", "installed");
        expect(github).not.toHaveBeenCalled();
        expect(second?.entries.map((entry) => entry.title)).toEqual(["stored"]);
    });

    it("leaves a device plugin's changes to its own update, counted, and reads again a row an older build stored", async () => {
        const plugin = "✨ feat(plugins): profiles for the Stream 100 that switch by themselves in a call, a meeting, a game or an app";
        settings.set(
            "updates.changelog.available",
            JSON.stringify({
                key: "p1...p2",
                changelog: { base: "p1", head: "p2", entries: [], fixes: [], more: 0, hidden: 0, security: null, url: "u" }
            })
        );
        github.mockResolvedValueOnce({
            total_commits: 3,
            html_url: "u",
            commits: [
                commit("5555555", plugin),
                commit("6666666", "🐛 fix(plugins): custom action editor follows the settings rules\n\nPlugin: hercules-stream100"),
                commit("7777777", "🐛 fix(plugins): the cards get the apps' menu and width")
            ],
            files: []
        });
        const log = await updateChangelog("p1", "p2");
        expect(github).toHaveBeenCalledTimes(1);
        expect(log?.entries.map((entry) => entry.sha)).toEqual(["7777777"]);
        expect(log?.plugins).toBe(2);
        // What is stored keeps every entry, so a plugin cataloged later is still sorted out.
        expect(JSON.parse(settings.get("updates.changelog.available")!).changelog.entries).toHaveLength(3);
    });

    it("replaces a slot's row when its range moves on, so storage never grows", async () => {
        settings.set("updates.changelog.available", JSON.stringify({ key: "old...older", changelog: { nonsense: true } }));
        github.mockResolvedValueOnce({ total_commits: 0, html_url: "u", commits: [], files: [] });
        await updateChangelog("n1", "n2");
        expect(github).toHaveBeenCalledTimes(1);
        expect(JSON.parse(settings.get("updates.changelog.available")!).key).toBe("2:n1...n2");
        expect([...settings.keys()].filter((key) => key.startsWith("updates.changelog."))).toHaveLength(1);
    });

    it("lists the range newest first and takes the worst severity from trailers and write-ups", async () => {
        github.mockResolvedValueOnce({
            total_commits: 3,
            html_url: "https://github.com/example/polaris/compare/aaa...bbb",
            commits: [
                commit("1111111", "✨ feat(mail): older"),
                commit("2222222", "🐛 fix(vault): fix\n\nSecurity: medium"),
                commit("3333333", "🐛 fix(drive): newest")
            ],
            files: [
                { filename: "docs/vulnerabilities/VULN-0037-drive.md", status: "added" },
                { filename: "dashboard/apps/web/src/x.ts", status: "modified" }
            ]
        });
        fetchMock.mockResolvedValueOnce(
            new Response("---\nid: VULN-0037\nstatus: fixed\nseverity: critical\n---\n")
        );
        const log = await updateChangelog("aaa", "bbb");
        expect(log?.security).toBe("critical");
        expect(log?.fixes).toEqual([{ id: "VULN-0037", severity: "critical" }]);
        // Security first, then by kind (feature before fix), newest first within each.
        expect(log?.entries.map((entry) => entry.sha)).toEqual(["2222222", "1111111", "3333333"]);
        expect(String(fetchMock.mock.calls[0]![0])).toBe(
            "https://raw.githubusercontent.com/example/polaris/bbb/docs/vulnerabilities/VULN-0037-drive.md"
        );
        // Kept: the same pair is not asked for again.
        await updateChangelog("aaa", "bbb");
        expect(github).toHaveBeenCalledTimes(1);
    });

    it("reads at most five pages and counts the rest", async () => {
        const page = (offset: number) =>
            Array.from({ length: 100 }, (_, index) => commit(`p${offset + index}`, `fix(x): ${offset + index}`));
        github.mockImplementation(async (path: string) => {
            const n = Number(/page=(\d+)/.exec(path)![1]);
            return { total_commits: 900, commits: page((n - 1) * 100), files: [] };
        });
        const log = await updateChangelog("ccc", "ddd");
        expect(github).toHaveBeenCalledTimes(5);
        expect(log!.entries).toHaveLength(300);
        expect(log!.more).toBe(200 + 400);
    });

    it("answers nothing when GitHub cannot be reached, or there is no range", async () => {
        github.mockRejectedValueOnce(new Error("rate limit"));
        expect(await updateChangelog("eee", "fff")).toBeNull();
        expect(await updateChangelog(null, "fff")).toBeNull();
        expect(await updateChangelog("fff", "fff")).toBeNull();
    });
});

describe("the quietest hour", () => {
    it("is the hour with the least activity", () => {
        const moments = Array.from({ length: 24 * 5 }, (_, index) => new Date(2026, 10, 1, index % 24));
        // Hour 3 loses its events; every other hour keeps five.
        expect(quietestHour(moments.filter((moment) => moment.getHours() !== 3))).toBe(3);
    });

    it("falls back to the small hours with too little history", () => {
        expect(quietestHour([new Date()])).toBe(DEFAULT_QUIET_HOUR);
    });

    it("is worked out from the audit log and sign-ins, once a day", async () => {
        const busy = Array.from({ length: 60 }, (_, index) => ({ at: new Date(2026, 10, 1, 5 + (index % 18)) }));
        auditLog.findMany.mockResolvedValue(busy);
        const now = new Date(2026, 10, 12, 12);
        const hour = await quietHour(now);
        expect(hour).toBe(0);
        await quietHour(now);
        expect(auditLog.findMany).toHaveBeenCalledTimes(1);
    });

    it("counts a venue's orders and payments and the calls, not only sign-ins", async () => {
        // The audit log is busy from 05:00 to 22:00, so on its own midnight is
        // the quietest. The venue serves from 23:00 to 03:00, and a call ran at
        // 03:00, which leaves 04:00 as the hour nobody is working.
        auditLog.findMany.mockResolvedValue(
            Array.from({ length: 60 }, (_, index) => ({ at: new Date(2026, 10, 1, 5 + (index % 18)) }))
        );
        const service = [23, 0, 1, 2];
        hospitalityOrderLine.findMany.mockResolvedValue(
            Array.from({ length: 40 }, (_, index) => ({ createdAt: new Date(2026, 10, 2, service[index % 4]!) }))
        );
        hospitalityPayment.findMany.mockResolvedValue(
            Array.from({ length: 8 }, (_, index) => ({ createdAt: new Date(2026, 10, 2, service[index % 4]!) }))
        );
        meetingParticipant.findMany.mockResolvedValue([{ joinedAt: new Date(2026, 10, 3, 3) }]);
        const hour = await quietHour(new Date(2026, 10, 20, 12));
        expect(hour).toBe(4);
        for (const read of [hospitalityOrderLine, hospitalityPayment, meetingParticipant]) {
            expect(read.findMany).toHaveBeenCalledWith(expect.objectContaining({ take: expect.any(Number) }));
        }
    });
});
