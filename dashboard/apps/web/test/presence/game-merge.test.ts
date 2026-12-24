/**
 * The start-up merge of games stored once per program (BUG-0386).
 *
 * What is pinned:
 * - the three Fortnite entries an account already has become one, seen at the
 *   newest time, and a hide on any of them hides the merged one;
 * - playtime rows of one game become one row holding every second, its last
 *   report the newest, the others deleted in the same transaction;
 * - an account with nothing to merge is not written, and a second run of the
 *   same list of games reads nothing.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const FORTNITE = "fortniteclient-win64-shipping.exe";

const fake = vi.hoisted(() => ({
    settings: [] as {
        userId: string;
        seenGames: string;
        hiddenGames: string;
        customGames: string;
    }[],
    times: [] as {
        userId: string;
        key: string;
        name: string;
        seconds: number;
        lastReportAt: Date;
        createdAt: Date;
        closings: Record<string, number>;
    }[],
    updates: [] as { userId: string; data: Record<string, string> }[],
    folds: [] as { values: unknown[]; removed: string[] }[],
    mark: null as string | null,
    reads: 0
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        userActivitySettings: {
            findMany: async ({ cursor }: { cursor?: { userId: string } }) => {
                fake.reads += 1;
                return cursor ? [] : fake.settings;
            },
            update: async ({
                where,
                data
            }: {
                where: { userId: string };
                data: Record<string, string>;
            }) => {
                fake.updates.push({ userId: where.userId, data });
            }
        },
        userGameTime: {
            findMany: async ({ where }: { where: { userId: { in: string[] } } }) =>
                fake.times.filter((row) => where.userId.in.includes(row.userId)),
            deleteMany: ({ where }: { where: { key: { in: string[] } } }) => ({
                removed: where.key.in
            })
        },
        $executeRaw: (_sql: TemplateStringsArray, ...values: unknown[]) => ({ values }),
        $transaction: async (steps: [{ values: unknown[] }, { removed: string[] }]) => {
            fake.folds.push({ values: steps[0].values, removed: steps[1].removed });
        }
    }
}));
vi.mock("@/lib/setting-store", () => ({
    getSetting: async () => fake.mark,
    setSetting: async (_key: string, value: string) => {
        fake.mark = value;
    }
}));

const { mergeDuplicateGames, planAccountMerge } =
    await import("@/lib/presence-activity/game-merge");

const at = (iso: string) => new Date(iso);
const BEGAN = at("2026-11-01T00:00:00.000Z");

beforeEach(() => {
    fake.settings = [];
    fake.times = [];
    fake.updates = [];
    fake.folds = [];
    fake.mark = null;
    fake.reads = 0;
});

describe("planning one account's merge", () => {
    it("folds the three Fortnite entries, their hide and their playtime into one game", () => {
        const plan = planAccountMerge({
            seen: [
                { key: FORTNITE, name: "Fortnite", seenAt: "2026-12-07T10:00:00.000Z" },
                {
                    key: "fortnitelauncher.exe",
                    name: "FortniteGame",
                    seenAt: "2026-12-06T10:00:00.000Z"
                },
                {
                    key: "fortniteclient-win64-shipping_eac_eos.exe",
                    name: "FortniteGame",
                    seenAt: "2026-11-29T10:00:00.000Z"
                }
            ],
            hidden: ["fortniteclient-win64-shipping_eac_eos.exe"],
            custom: new Set(),
            playtime: [
                {
                    key: FORTNITE,
                    name: "Fortnite",
                    seconds: 600,
                    lastReportAt: at("2026-12-07T10:00:00.000Z"),
                    createdAt: BEGAN,
                    closings: {}
                },
                {
                    key: "fortnitelauncher.exe",
                    name: "FortniteGame",
                    seconds: 30,
                    lastReportAt: at("2026-12-06T10:00:00.000Z"),
                    createdAt: BEGAN,
                    closings: {}
                },
                {
                    key: "fortniteclient-win64-shipping_eac_eos.exe",
                    name: "FortniteGame",
                    seconds: 3600,
                    lastReportAt: at("2026-12-08T10:00:00.000Z"),
                    createdAt: BEGAN,
                    closings: {}
                }
            ]
        });
        expect(plan.seenGames).toEqual([
            { key: FORTNITE, name: "Fortnite", seenAt: "2026-12-07T10:00:00.000Z" }
        ]);
        expect(plan.hiddenGames).toEqual([FORTNITE]);
        expect(plan.playtime).toEqual([
            {
                key: FORTNITE,
                name: "Fortnite",
                addSeconds: 3630,
                lastReportAt: at("2026-12-08T10:00:00.000Z"),
                createdAt: BEGAN,
                closings: {},
                remove: ["fortniteclient-win64-shipping_eac_eos.exe", "fortnitelauncher.exe"]
            }
        ]);
    });

    it("creates the game's row when only another program of it had playtime", () => {
        const plan = planAccountMerge({
            seen: [],
            hidden: [],
            custom: new Set(),
            playtime: [
                {
                    key: "fortnitelauncher.exe",
                    name: "FortniteGame",
                    seconds: 90,
                    lastReportAt: at("2026-12-01T00:00:00.000Z"),
                    createdAt: BEGAN,
                    closings: {}
                }
            ]
        });
        expect(plan.playtime).toEqual([
            {
                key: FORTNITE,
                name: "Fortnite",
                addSeconds: 90,
                lastReportAt: at("2026-12-01T00:00:00.000Z"),
                createdAt: BEGAN,
                closings: {},
                remove: ["fortnitelauncher.exe"]
            }
        ]);
    });

    it("keeps when the game began and what every year ended at", () => {
        const [fold] = planAccountMerge({
            seen: [],
            hidden: [],
            custom: new Set(),
            playtime: [
                {
                    key: FORTNITE,
                    name: "Fortnite",
                    seconds: 900,
                    lastReportAt: at("2028-02-01T00:00:00.000Z"),
                    createdAt: at("2027-03-01T00:00:00.000Z"),
                    closings: { 2027: 400 }
                },
                {
                    key: "fortnitelauncher.exe",
                    name: "FortniteGame",
                    seconds: 90,
                    lastReportAt: at("2026-12-01T00:00:00.000Z"),
                    createdAt: BEGAN,
                    closings: {}
                }
            ]
        }).playtime;
        expect(fold).toMatchObject({ createdAt: BEGAN, closings: { 2026: 90, 2027: 490 } });
    });

    it("never merges two games because both were named after a folder", () => {
        const plan = planAccountMerge({
            seen: [],
            hidden: [],
            custom: new Set(),
            playtime: [
                {
                    key: "one.exe",
                    name: "bin",
                    seconds: 10,
                    lastReportAt: at("2026-12-01T00:00:00.000Z"),
                    createdAt: BEGAN,
                    closings: {}
                },
                {
                    key: "two.exe",
                    name: "bin",
                    seconds: 20,
                    lastReportAt: at("2026-12-02T00:00:00.000Z"),
                    createdAt: BEGAN,
                    closings: {}
                }
            ]
        });
        expect(plan.playtime).toEqual([]);
    });

    it("changes nothing for an account already one entry per game", () => {
        const plan = planAccountMerge({
            seen: [{ key: FORTNITE, name: "Fortnite", seenAt: "2026-12-07T10:00:00.000Z" }],
            hidden: [FORTNITE],
            custom: new Set(),
            playtime: [
                {
                    key: FORTNITE,
                    name: "Fortnite",
                    seconds: 600,
                    lastReportAt: at("2026-12-07T10:00:00.000Z"),
                    createdAt: BEGAN,
                    closings: {}
                }
            ]
        });
        expect(plan).toEqual({ playtime: [] });
    });
});

describe("the merge at start", () => {
    it("writes only the accounts that change, and once per list of games", async () => {
        fake.settings = [
            {
                userId: "ada",
                seenGames: JSON.stringify([
                    { key: FORTNITE, name: "Fortnite", seenAt: "2026-12-07T10:00:00.000Z" },
                    {
                        key: "fortnitelauncher.exe",
                        name: "FortniteGame",
                        seenAt: "2026-12-06T10:00:00.000Z"
                    }
                ]),
                hiddenGames: '["fortnitelauncher.exe"]',
                customGames: "[]"
            },
            {
                userId: "bob",
                seenGames: JSON.stringify([
                    { key: "celeste.exe", name: "Celeste", seenAt: "2026-12-07T10:00:00.000Z" }
                ]),
                hiddenGames: "[]",
                customGames: "[]"
            }
        ];
        fake.times = [
            {
                userId: "ada",
                key: FORTNITE,
                name: "Fortnite",
                seconds: 600,
                lastReportAt: at("2026-12-07T10:00:00.000Z"),
                createdAt: BEGAN,
                closings: {}
            },
            {
                userId: "ada",
                key: "fortnitelauncher.exe",
                name: "FortniteGame",
                seconds: 30,
                lastReportAt: at("2026-12-06T10:00:00.000Z"),
                createdAt: BEGAN,
                closings: {}
            },
            {
                userId: "bob",
                key: "celeste.exe",
                name: "Celeste",
                seconds: 60,
                lastReportAt: at("2026-12-07T10:00:00.000Z"),
                createdAt: BEGAN,
                closings: {}
            }
        ];
        expect(await mergeDuplicateGames()).toEqual({ accounts: 1 });
        expect(fake.updates).toEqual([
            {
                userId: "ada",
                data: {
                    seenGames: JSON.stringify([
                        { key: FORTNITE, name: "Fortnite", seenAt: "2026-12-07T10:00:00.000Z" }
                    ]),
                    hiddenGames: JSON.stringify([FORTNITE])
                }
            }
        ]);
        expect(fake.folds).toEqual([
            {
                values: [
                    "ada",
                    FORTNITE,
                    "Fortnite",
                    30,
                    at("2026-12-07T10:00:00.000Z"),
                    BEGAN,
                    "{}"
                ],
                removed: ["fortnitelauncher.exe"]
            }
        ]);
        expect(fake.mark).toMatch(/^1:[0-9a-f]{16}$/);

        fake.reads = 0;
        expect(await mergeDuplicateGames()).toEqual({ accounts: 0 });
        expect(fake.reads).toBe(0);
    });
});
