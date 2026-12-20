/**
 * A game's picture beside "Playing <game>".
 *
 * What is pinned:
 * - a computer names a game's store id at most; a report with anything else
 *   still shows the game, without the id;
 * - only Steam, GOG and the Microsoft Store are asked, at their own public
 *   addresses, and a picture is only ever taken from their own image hosts;
 * - the curated id wins over a reported one, and a reported one is learned for
 *   older desktop apps that send none;
 * - the game's own square icon is taken first, then its logo, then its box
 *   art, and never a header, banner or screenshot;
 * - a picture is redrawn as a 128px WebP, fetched once and shared by readers
 *   asking at once, and a store that had none is not asked again at once;
 * - a picture kept under the old rule is fetched again, and kept while no store
 *   answers or the server's fetch limit holds it back.
 */

import * as core from "@polaris/core";
import { beforeEach, describe, expect, it, vi } from "vitest";

const fake = vi.hoisted(() => ({
    art: new Map<string, { image: Buffer | null; fetchedAt: Date }>(),
    keys: new Map<string, string>(),
    metadataCalls: 0,
    imageCalls: 0,
    metadata: null as unknown,
    info: null as unknown,
    wikidata: null as unknown,
    image: null as Uint8Array | null,
    imageUrls: [] as string[],
    allowed: true
}));

vi.mock("@/lib/rate-limit-service", () => ({
    rateLimit: async () => ({ ok: fake.allowed, retryAfterMs: fake.allowed ? 0 : 1000 })
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        gameArt: {
            findUnique: async ({ where }: { where: { ref: string } }) =>
                fake.art.get(where.ref) ?? null,
            upsert: async ({
                where,
                create
            }: {
                where: { ref: string };
                create: { image: Buffer | null; fetchedAt: Date };
            }) => {
                fake.art.set(where.ref, { image: create.image, fetchedAt: create.fetchedAt });
                return create;
            }
        },
        gameArtKey: {
            findMany: async ({ where }: { where: { key: { in: string[] } } }) =>
                where.key.in
                    .filter((key) => fake.keys.has(key))
                    .map((key) => ({ key, ref: fake.keys.get(key) })),
            createMany: async ({ data }: { data: { key: string; ref: string }[] }) => {
                for (const row of data)
                    if (!fake.keys.has(row.key)) fake.keys.set(row.key, row.ref);
                return { count: data.length };
            }
        }
    }
}));

vi.mock("@/lib/safe-fetch", () => ({
    follow: async (url: URL) => {
        fake.metadataCalls += 1;
        await new Promise((resolve) => setTimeout(resolve, 5));
        const body =
            url.hostname === "api.steamcmd.net"
                ? fake.info
                : url.hostname === "query.wikidata.org"
                  ? fake.wikidata
                  : fake.metadata;
        return { ok: body !== null, text: JSON.stringify(body) };
    },
    readCapped: async (response: { text: string }) => new TextEncoder().encode(response.text),
    fetchImage: async (url: string) => {
        fake.imageCalls += 1;
        fake.imageUrls.push(url);
        return fake.image ? { name: "art", contentType: "image/png", bytes: fake.image } : null;
    }
}));

const sources = await import("@/lib/presence-activity/game-art-sources");
const { gameArt, artRefOfReport, ART_SIDE } = await import("@/lib/presence-activity/game-art");

const STEAM_ANSWER = {
    response: {
        store_items: [
            {
                appid: 100,
                assets: {
                    asset_url_format: "steam/apps/100/${FILENAME}?t=1",
                    library_capsule: "abc123/library_capsule.jpg",
                    header: "def456/header.jpg"
                }
            }
        ]
    }
};

/** Hashes as Steam writes them (fixtures, not a real app's). */
const STEAM_ICON = "0123456789abcdef0123456789abcdef01234567";
const CLIENT_ICON = "fedcba9876543210fedcba9876543210fedcba98";

/** What `api.steamcmd.net` answers for an app, cut down to what is read. */
const STEAM_INFO = {
    status: "success",
    data: {
        "100": {
            common: {
                clienticon: CLIENT_ICON,
                icon: STEAM_ICON,
                library_assets_full: {
                    library_logo: {
                        image: { english: "logo.png" },
                        image2x: { english: "logo_2x.png" }
                    }
                }
            }
        }
    }
};

/** The Microsoft Store catalog's images for Roblox (9NBLGGGZM6WM), recorded 2026-12-03 and cut down. */
const ROBLOX = {
    Products: [
        {
            LocalizedProperties: [
                {
                    Images: [
                        {
                            ImagePurpose: "Logo",
                            Width: 100,
                            Height: 100,
                            Uri: "//store-images.s-microsoft.com/image/apps.5303.logo100"
                        },
                        {
                            ImagePurpose: "Tile",
                            Width: 300,
                            Height: 300,
                            Uri: "//store-images.s-microsoft.com/image/apps.51943.tile300"
                        },
                        {
                            ImagePurpose: "Tile",
                            Width: 620,
                            Height: 620,
                            Uri: "//store-images.s-microsoft.com/image/apps.39928.tile620"
                        },
                        {
                            ImagePurpose: "Tile",
                            Width: 620,
                            Height: 300,
                            Uri: "//store-images.s-microsoft.com/image/apps.12845.widetile"
                        },
                        {
                            ImagePurpose: "Hero",
                            Width: 2400,
                            Height: 1200,
                            Uri: "//store-images.s-microsoft.com/image/apps.43898.hero"
                        },
                        {
                            ImagePurpose: "Screenshot",
                            Width: 1366,
                            Height: 768,
                            Uri: "//store-images.s-microsoft.com/image/apps.39134.shot"
                        },
                        {
                            ImagePurpose: "Logo",
                            Width: 300,
                            Height: 300,
                            Uri: "//store-images.s-microsoft.com/image/apps.48683.logo300"
                        },
                        {
                            ImagePurpose: "BoxArt",
                            Width: 1080,
                            Height: 1080,
                            Uri: "//store-images.s-microsoft.com/image/apps.58700.boxart"
                        },
                        {
                            ImagePurpose: "Poster",
                            Width: 720,
                            Height: 1080,
                            Uri: "//store-images.s-microsoft.com/image/apps.53518.poster"
                        }
                    ]
                }
            ]
        }
    ]
};

/** A Windows `.ico` holding these pictures, each a PNG or a bare 32-bit bitmap. */
function ico(entries: { side: number; data: Uint8Array }[]): Uint8Array {
    const header = 6 + entries.length * 16;
    const total = header + entries.reduce((sum, entry) => sum + entry.data.length, 0);
    const out = new Uint8Array(total);
    const view = new DataView(out.buffer);
    view.setUint16(2, 1, true);
    view.setUint16(4, entries.length, true);
    let offset = header;
    entries.forEach(({ side, data }, index) => {
        const at = 6 + index * 16;
        out[at] = side === 256 ? 0 : side;
        out[at + 1] = side === 256 ? 0 : side;
        view.setUint16(at + 6, 32, true);
        view.setUint32(at + 8, data.length, true);
        view.setUint32(at + 12, offset, true);
        out.set(data, offset);
        offset += data.length;
    });
    return out;
}

/** A 32-bit bitmap entry of one color (BGRA), bottom row first, with its AND mask. */
function bitmap(side: number, bgra: [number, number, number, number]): Uint8Array {
    const pixels = side * side * 4;
    const mask = Math.ceil(side / 32) * 4 * side;
    const out = new Uint8Array(40 + pixels + mask);
    const view = new DataView(out.buffer);
    view.setUint32(0, 40, true);
    view.setInt32(4, side, true);
    view.setInt32(8, side * 2, true);
    view.setUint16(12, 1, true);
    view.setUint16(14, 32, true);
    for (let i = 0; i < side * side; i++) out.set(bgra, 40 + i * 4);
    return out;
}

async function picture(width: number, height: number): Promise<Uint8Array> {
    const { default: sharp } = await import("sharp");
    return new Uint8Array(
        await sharp({
            create: { width, height, channels: 3, background: { r: 200, g: 40, b: 40 } }
        })
            .png()
            .toBuffer()
    );
}

beforeEach(() => {
    fake.art.clear();
    fake.keys.clear();
    fake.metadataCalls = 0;
    fake.imageCalls = 0;
    fake.metadata = null;
    fake.info = null;
    fake.wikidata = null;
    fake.image = null;
    fake.imageUrls = [];
    fake.allowed = true;
});

describe("what a computer may say about a game's picture", () => {
    it("takes a store id, and drops anything else without refusing the report", () => {
        const base = { key: "game.exe", name: "A game", startedAt: "2026-11-24T00:00:00.000Z" };
        for (const store of [
            "steam:252950",
            "gog:1207658924",
            "ubisoft:635",
            "epic:fixture-namespace:fixture-item",
            "packaged:Fixture.App_1abc!App"
        ]) {
            expect(core.gameReportSchema.parse({ game: { ...base, store } }).game?.store).toBe(
                store
            );
        }
        for (const store of [
            "https://evil.example/a.png",
            "steam:abc",
            "data:image/png;base64,AAAA",
            "steam:1/../x",
            42
        ]) {
            const parsed = core.gameReportSchema.parse({ game: { ...base, store } });
            expect(parsed.game?.name).toBe("A game");
            expect(parsed.game?.store).toBeUndefined();
        }
        // An older desktop app says nothing about a store at all.
        expect(core.gameReportSchema.parse({ game: base }).game?.store).toBeUndefined();
    });
});

describe("where a picture is looked for", () => {
    it("asks Steam and GOG at their public addresses and no other store", () => {
        expect(sources.metadataUrl("steam:252950")).toMatch(
            /^https:\/\/api\.steampowered\.com\/IStoreBrowseService\/GetItems\/v1\/\?input_json=/
        );
        expect(decodeURIComponent(sources.metadataUrl("steam:252950")!)).toContain(
            '"appid":252950'
        );
        expect(sources.metadataUrl("gog:1207658924")).toBe(
            "https://api.gog.com/products/1207658924"
        );
        expect(sources.metadataUrl("epic:fixture-namespace:fixture-item")).toBeNull();
        expect(sources.metadataUrl("ubisoft:635")).toBeNull();
        expect(sources.metadataUrl("not a ref")).toBeNull();
    });

    it("reads the box art from Steam's answer and the icon from GOG's", () => {
        expect(sources.artUrlFrom("steam:100", STEAM_ANSWER)).toBe(
            "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/100/abc123/library_capsule.jpg?t=1"
        );
        expect(
            sources.artUrlFrom("gog:1", { images: { icon: "//images-4.gog-statics.com/abc.png" } })
        ).toBe("https://images-4.gog-statics.com/abc.png");
    });

    it("takes Steam's icon over its box art, and never its header", () => {
        const withIcon = structuredClone(STEAM_ANSWER);
        Object.assign(withIcon.response.store_items[0]!.assets, { community_icon: STEAM_ICON });
        expect(sources.artCandidates("steam:100", withIcon)).toEqual([
            {
                kind: "icon",
                url: `https://shared.akamai.steamstatic.com/community_assets/images/apps/100/${STEAM_ICON}.jpg`
            },
            {
                kind: "boxart",
                url: "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/100/abc123/library_capsule.jpg?t=1"
            }
        ]);
        // A game whose only picture is the header (a banner) draws the glyph.
        const headerOnly = {
            response: {
                store_items: [
                    {
                        assets: {
                            asset_url_format: "steam/apps/100/${FILENAME}",
                            header: "def456/header.jpg"
                        }
                    }
                ]
            }
        };
        expect(sources.artCandidates("steam:100", headerOnly)).toEqual([]);
        // An icon is only ever a hash, never a path.
        const bogus = { response: { store_items: [{ assets: { community_icon: "../../x" } }] } };
        expect(sources.artCandidates("steam:100", bogus)).toEqual([]);
    });

    it("asks Steam's PICS info for the client icon and the library logo", () => {
        expect(sources.steamInfoUrl("steam:252950")).toBe(
            "https://api.steamcmd.net/v1/info/252950"
        );
        expect(sources.steamInfoUrl("gog:1207658924")).toBeNull();
        expect(sources.steamInfoUrl("msstore:BT5P2X999VH2")).toBeNull();
        expect(sources.steamInfoCandidates("steam:100", STEAM_INFO)).toEqual([
            {
                kind: "icon",
                url: `https://shared.akamai.steamstatic.com/community_assets/images/apps/100/${CLIENT_ICON}.ico`
            },
            {
                kind: "logo",
                url: "https://shared.akamai.steamstatic.com/store_item_assets/steam/apps/100/logo.png"
            }
        ]);
        // Another app's info, or one naming a path, gives nothing.
        expect(sources.steamInfoCandidates("steam:101", STEAM_INFO)).toEqual([]);
        const escaping = {
            data: {
                "100": {
                    common: {
                        clienticon: "../x",
                        library_assets_full: {
                            library_logo: { image: { english: "../../logo.png" } }
                        }
                    }
                }
            }
        };
        expect(sources.steamInfoCandidates("steam:100", escaping)).toEqual([]);
        expect(sources.steamInfoCandidates("steam:100", undefined)).toEqual([]);
    });

    it("ranks every answer's pictures icon first, then logo, then box art", () => {
        const ranked = sources.rankCandidates(
            [{ kind: "logo", url: "https://a/logo" }],
            [
                { kind: "boxart", url: "https://a/box" },
                { kind: "icon", url: "https://a/icon" },
                { kind: "icon", url: "https://a/icon" }
            ]
        );
        expect(ranked.map((candidate) => candidate.url)).toEqual([
            "https://a/icon",
            "https://a/logo",
            "https://a/box"
        ]);
    });

    it("asks the Microsoft Store for a product this server found, and takes its icon over its box art", () => {
        expect(sources.metadataUrl("msstore:BT5P2X999VH2")).toBe(
            "https://displaycatalog.mp.microsoft.com/v7.0/products?bigIds=BT5P2X999VH2&market=US&languages=en-US"
        );
        const answer = (list: unknown[]) => ({
            Products: [{ LocalizedProperties: [{ Images: list }] }]
        });
        // Roblox's catalog entry, cut down: the square logo is its mark, the box art its key art.
        expect(sources.artUrlFrom("msstore:9NBLGGGZM6WM", ROBLOX)).toBe(
            "https://store-images.s-microsoft.com/image/apps.48683.logo300?w=256&h=256"
        );
        // No logo: the largest square tile, never a wide one.
        const tiles = ROBLOX.Products[0]!.LocalizedProperties[0]!.Images.filter(
            (image) => image.ImagePurpose !== "Logo"
        );
        expect(sources.artUrlFrom("msstore:9NBLGGGZM6WM", answer(tiles))).toBe(
            "https://store-images.s-microsoft.com/image/apps.39928.tile620?w=256&h=256"
        );
        // Fortnite publishes no logo or tile: its square box art.
        const fortnite = [
            {
                ImagePurpose: "Screenshot",
                Width: 3840,
                Height: 2160,
                Uri: "//store-images.s-microsoft.com/image/apps.1.shot"
            },
            {
                ImagePurpose: "Poster",
                Width: 1440,
                Height: 2160,
                Uri: "//store-images.s-microsoft.com/image/apps.2.poster"
            },
            {
                ImagePurpose: "BoxArt",
                Width: 2160,
                Height: 2160,
                Uri: "//store-images.s-microsoft.com/image/apps.3.boxart"
            }
        ];
        expect(sources.artCandidates("msstore:BT5P2X999VH2", answer(fortnite))).toEqual([
            {
                kind: "boxart",
                url: "https://store-images.s-microsoft.com/image/apps.3.boxart?w=256&h=256"
            },
            {
                kind: "boxart",
                url: "https://store-images.s-microsoft.com/image/apps.2.poster?w=256&h=256"
            }
        ]);
        // A screenshot or a small logo alone is nothing.
        expect(
            sources.artUrlFrom(
                "msstore:BT5P2X999VH2",
                answer([
                    fortnite[0],
                    {
                        ImagePurpose: "Logo",
                        Width: 50,
                        Height: 50,
                        Uri: "//store-images.s-microsoft.com/image/apps.4.logo50"
                    }
                ])
            )
        ).toBeNull();
        expect(
            sources.artUrlFrom(
                "msstore:BT5P2X999VH2",
                answer([{ ImagePurpose: "BoxArt", Width: 9, Uri: "https://evil.example/x" }])
            )
        ).toBeNull();
        // Only this server writes a Microsoft Store id; a computer cannot report one.
        expect(sources.resolvable("msstore:BT5P2X999VH2")).toBe(true);
        expect(sources.resolvable("msstore:bt5p2x999vh2")).toBe(false);
        expect(
            core.gameReportSchema.parse({
                game: {
                    key: "a.exe",
                    name: "A",
                    startedAt: "2026-11-24T00:00:00.000Z",
                    store: "msstore:BT5P2X999VH2"
                }
            }).game?.store
        ).toBeUndefined();
    });

    it("gives the picture an address a browser has not kept under the old rule", () => {
        expect(sources.artRoute("steam:252950")).toBe(
            `/api/activity/game-art/steam%3A252950?v=${sources.ART_VERSION}`
        );
        expect(sources.ART_VERSION).toBeGreaterThan(1);
    });

    it("never takes a picture from anywhere but the store's own image hosts", () => {
        expect(
            sources.artUrlFrom("gog:1", { images: { icon: "https://evil.example/abc.png" } })
        ).toBeNull();
        expect(
            sources.artUrlFrom("gog:1", {
                images: { icon: "http://images-4.gog-statics.com/abc.png" }
            })
        ).toBeNull();
        const escaping = {
            response: {
                store_items: [
                    {
                        assets: {
                            asset_url_format: "../../${FILENAME}",
                            library_capsule: "x/library_capsule.jpg"
                        }
                    }
                ]
            }
        };
        expect(sources.artUrlFrom("steam:100", escaping)).toBeNull();
        const dotted = {
            response: {
                store_items: [
                    {
                        assets: {
                            asset_url_format: "steam/apps/100/${FILENAME}",
                            library_capsule: "../x.jpg"
                        }
                    }
                ]
            }
        };
        expect(sources.artUrlFrom("steam:100", dotted)).toBeNull();
        expect(sources.artUrlFrom("steam:100", { response: { store_items: [] } })).toBeNull();
        expect(sources.artUrlFrom("steam:100", "nonsense")).toBeNull();
    });

    it("prefers the curated id, then the reported one, then the learned one", () => {
        expect(
            sources.artRefFor("rocketleague.exe", "epic:fixture-namespace:fixture-item", null)
        ).toBe("steam:252950");
        expect(sources.artRefFor("unknown.exe", "gog:5", "steam:7")).toBe("gog:5");
        expect(sources.artRefFor("unknown.exe", undefined, "steam:7")).toBe("steam:7");
        // A store with no public catalog draws the glyph rather than nothing.
        expect(
            sources.artRefFor("unknown.exe", "epic:fixture-namespace:fixture-item", null)
        ).toBeNull();
        expect(sources.artRefFor("unknown.exe", null, null)).toBeNull();
    });

    it("draws GTA V Enhanced from Rockstar's launcher, whose store has no catalog and whose key is a short code", () => {
        expect(sources.artRefFor("gta5_enhanced.exe", "rockstar:gtav-enhanced", null)).toBe(
            "steam:3240220"
        );
    });

    it("keeps every curated id a store id", () => {
        for (const ref of Object.values(sources.CURATED_ART))
            expect(core.GAME_STORE_REF.test(ref)).toBe(true);
    });
});

describe("the picture this server keeps", () => {
    it("redraws the store's picture as a 128px WebP, once for readers asking at once", async () => {
        fake.metadata = STEAM_ANSWER;
        fake.image = await picture(600, 900);
        const [first, second] = await Promise.all([gameArt("steam:100"), gameArt("steam:100")]);
        // Steam's store, its PICS info, and Wikidata (box art only), once each.
        expect(fake.metadataCalls).toBe(3);
        expect(fake.imageCalls).toBe(1);
        expect(first).toEqual(second);
        const { default: sharp } = await import("sharp");
        const meta = await sharp(first!).metadata();
        expect([meta.format, meta.width, meta.height]).toEqual(["webp", ART_SIDE, ART_SIDE]);
        // Kept: the next reader is answered without asking the store.
        await gameArt("steam:100");
        expect(fake.metadataCalls).toBe(3);
    });

    it("refuses what is not a picture, and does not ask again at once", async () => {
        fake.metadata = STEAM_ANSWER;
        fake.image = new TextEncoder().encode("<html>not a picture</html>");
        expect(await gameArt("steam:100")).toBeNull();
        expect(await gameArt("steam:100")).toBeNull();
        expect(fake.metadataCalls).toBe(3);
    });

    it("never fetches for a store it does not ask", async () => {
        expect(await gameArt("epic:fixture-namespace:fixture-item")).toBeNull();
        expect(await gameArt("steam:not-a-number")).toBeNull();
        expect(fake.metadataCalls).toBe(0);
    });

    it("learns a reported id for older desktop apps, and the first to say keeps it", async () => {
        expect(await artRefOfReport("fixture-game.exe", "gog:5")).toBe("gog:5");
        expect(await artRefOfReport("fixture-game.exe", undefined)).toBe("gog:5");
        await artRefOfReport("fixture-game.exe", "steam:9");
        expect(fake.keys.get("fixture-game.exe")).toBe("gog:5");
    });
    it("draws Steam's client icon first, fitted whole on a clear square", async () => {
        fake.metadata = STEAM_ANSWER;
        fake.info = STEAM_INFO;
        const { default: sharp } = await import("sharp");
        const png = new Uint8Array(
            await sharp({
                create: {
                    width: 256,
                    height: 256,
                    channels: 4,
                    background: { r: 10, g: 120, b: 200, alpha: 1 }
                }
            })
                .png()
                .toBuffer()
        );
        fake.image = ico([
            { side: 32, data: bitmap(32, [0, 0, 255, 255]) },
            { side: 256, data: png }
        ]);
        const art = await gameArt("steam:100");
        expect(fake.imageUrls).toEqual([
            `https://shared.akamai.steamstatic.com/community_assets/images/apps/100/${CLIENT_ICON}.ico`
        ]);
        const { data, info } = await sharp(art!).raw().toBuffer({ resolveWithObject: true });
        expect([info.width, info.height]).toEqual([ART_SIDE, ART_SIDE]);
        // The 256px PNG inside, not the 32px red bitmap beside it.
        for (const [channel, want] of [10, 120, 200].entries())
            expect(Math.abs(data[channel]! - want)).toBeLessThanOrEqual(4);
    });

    it("moves on to the next picture when one is not a picture", async () => {
        fake.metadata = STEAM_ANSWER;
        fake.info = STEAM_INFO;
        fake.image = new TextEncoder().encode("<html>not a picture</html>");
        expect(await gameArt("steam:100")).toBeNull();
        // Client icon, library logo, then box art: all tried, the header never.
        expect(fake.imageUrls).toHaveLength(3);
        expect(fake.imageUrls.some((url) => url.includes("header"))).toBe(false);
    });

    it("fetches again a picture kept under the old rule, and keeps it while no store answers", async () => {
        const old = Buffer.from(await picture(128, 128));
        fake.art.set("steam:100", {
            image: old,
            fetchedAt: new Date(sources.ART_SINCE.getTime() - 60_000)
        });
        // No store answers: the old picture is drawn and kept as it was.
        expect(Buffer.from((await gameArt("steam:100"))!)).toEqual(old);
        expect(fake.art.get("steam:100")!.image).toEqual(old);
        // The server's fetch limit holds it back: the same.
        fake.metadata = STEAM_ANSWER;
        fake.image = await picture(600, 900);
        fake.allowed = false;
        const calls = fake.metadataCalls;
        expect(Buffer.from((await gameArt("steam:100"))!)).toEqual(old);
        expect(fake.metadataCalls).toBe(calls);
        // Allowed and answered: redrawn under the new rule and kept.
        fake.allowed = true;
        const fresh = await gameArt("steam:100");
        expect(Buffer.from(fresh!)).not.toEqual(old);
        expect(fake.art.get("steam:100")!.fetchedAt.getTime()).toBeGreaterThanOrEqual(
            sources.ART_SINCE.getTime()
        );
    });
});

/** Wikidata's answer shape, cut down to what is read. */
const wikidataRows = (rows: Record<string, string>[]) => ({
    results: {
        bindings: rows.map((row) =>
            Object.fromEntries(Object.entries(row).map(([key, value]) => [key, { value }]))
        )
    }
});
const FORTNITE_FILE = "http://commons.wikimedia.org/wiki/Special:FilePath/FortniteLogo.svg";
/** Fortnite is Q349375 (P154 = FortniteLogo.svg), read 2026-12-20. */
const FORTNITE_LOGO = wikidataRows([
    { item: "http://www.wikidata.org/entity/Q349375", logo: FORTNITE_FILE }
]);
const BOX_ART_ONLY = {
    Products: [
        {
            LocalizedProperties: [
                {
                    Images: [
                        {
                            ImagePurpose: "BoxArt",
                            Width: 2160,
                            Height: 2160,
                            Uri: "//store-images.s-microsoft.com/image/apps.3.boxart"
                        }
                    ]
                }
            ]
        }
    ]
};
const LOGO_URL = "https://commons.wikimedia.org/wiki/Special:FilePath/FortniteLogo.svg?width=256";

describe("a game with only box art takes Wikidata's logo", () => {
    it("asks Wikidata by the store id, injection-safe, and reads the one logo", () => {
        const url = new URL(sources.wikidataLogoUrl("msstore:BT5P2X999VH2")!);
        expect(url.hostname).toBe("query.wikidata.org");
        expect(url.searchParams.get("query")).toContain('wdt:P5885 "BT5P2X999VH2"');
        expect(sources.wikidataLogoUrl("steam:100")).toContain("P1733");
        expect(sources.wikidataLogoUrl("gog:7")).toContain("P2725");
        expect(sources.wikidataLogoUrl("name:fall guys")).toBeNull();
        expect(sources.wikidataLogoCandidates(FORTNITE_LOGO)).toEqual([
            { kind: "logo", url: LOGO_URL }
        ]);
    });

    it("refuses a file that is not Commons', a path escape, and two games on one id", () => {
        const item = "http://www.wikidata.org/entity/Q1";
        const only = (logo: string) => sources.wikidataLogoCandidates(wikidataRows([{ item, logo }]));
        expect(only("https://evil.example/wiki/Special:FilePath/a.svg")).toEqual([]);
        expect(only("http://commons.wikimedia.org/wiki/Special:FilePath/..%2Fa.svg")).toEqual([]);
        expect(only("http://commons.wikimedia.org/wiki/Special:FilePath/a.exe")).toEqual([]);
        expect(
            sources.wikidataLogoCandidates(
                wikidataRows([
                    { item, logo: FORTNITE_FILE },
                    { item: "http://www.wikidata.org/entity/Q2", logo: FORTNITE_FILE }
                ])
            )
        ).toEqual([]);
    });

    it("draws the logo instead of the store's box art", async () => {
        fake.metadata = BOX_ART_ONLY;
        fake.wikidata = FORTNITE_LOGO;
        fake.image = await picture(256, 256);
        expect(await gameArt("msstore:BT5P2X999VH2")).not.toBeNull();
        expect(fake.imageUrls[0]).toBe(LOGO_URL);
    });

    it("leaves a product that has its own logo alone", async () => {
        fake.metadata = ROBLOX;
        fake.wikidata = FORTNITE_LOGO;
        fake.image = await picture(256, 256);
        await gameArt("msstore:9NBLGGGZM6WM");
        expect(fake.imageUrls.some((url) => url.includes("wikimedia"))).toBe(false);
    });

    it("keeps the box art when Wikidata has no logo or does not answer", async () => {
        fake.metadata = BOX_ART_ONLY;
        fake.image = await picture(256, 256);
        fake.wikidata = wikidataRows([{ item: "http://www.wikidata.org/entity/Q349375" }]);
        expect(await gameArt("msstore:BT5P2X999VH2")).not.toBeNull();
        const boxart = "https://store-images.s-microsoft.com/image/apps.3.boxart?w=256&h=256";
        expect(fake.imageUrls).toEqual([boxart]);
        fake.art.clear();
        fake.imageUrls = [];
        fake.wikidata = null;
        expect(await gameArt("msstore:BT5P2X999VH2")).not.toBeNull();
        expect(fake.imageUrls).toEqual([boxart]);
    });

    it("re-resolves a box-art result kept before the logo rule", async () => {
        const boxart = Buffer.from(await picture(128, 128));
        fake.art.set("msstore:BT5P2X999VH2", {
            image: boxart,
            fetchedAt: new Date(sources.ART_SINCE.getTime() - 60_000)
        });
        fake.metadata = BOX_ART_ONLY;
        fake.wikidata = FORTNITE_LOGO;
        fake.image = await picture(256, 256);
        await gameArt("msstore:BT5P2X999VH2");
        expect(fake.imageUrls[0]).toBe(LOGO_URL);
        expect(fake.art.get("msstore:BT5P2X999VH2")!.image).not.toEqual(boxart);
    });
});

describe("the largest picture in an icon file", () => {
    it("takes the largest PNG or 32-bit bitmap, top row first", async () => {
        const { isIco, largestIconPicture } = await import("@/lib/presence-activity/ico");
        const small = bitmap(16, [0, 0, 255, 255]);
        const large = bitmap(48, [255, 0, 0, 0]);
        // Bottom row first in the file: paint the file's first row green, the picture's last.
        large.set([0, 255, 0, 0], 40);
        const file = ico([
            { side: 16, data: small },
            { side: 48, data: large }
        ]);
        expect(isIco(file)).toBe(true);
        const picked = largestIconPicture(file);
        expect(picked?.format).toBe("rgba");
        if (picked?.format !== "rgba") return;
        expect([picked.width, picked.height]).toEqual([48, 48]);
        // Blue, made opaque because the bitmap kept its transparency in the mask.
        expect([...picked.pixels.subarray(0, 4)]).toEqual([0, 0, 255, 255]);
        const last = 48 * 47 * 4;
        expect([...picked.pixels.subarray(last, last + 4)]).toEqual([0, 255, 0, 255]);
        const png = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3]);
        expect(
            largestIconPicture(
                ico([
                    { side: 48, data: large },
                    { side: 256, data: png }
                ])
            )
        ).toEqual({ format: "png", bytes: png });
    });

    it("refuses what is not an icon, an entry past the end, and palette bitmaps", async () => {
        const { isIco, largestIconPicture } = await import("@/lib/presence-activity/ico");
        expect(isIco(new TextEncoder().encode("<html>not an icon at all</html>"))).toBe(false);
        expect(largestIconPicture(new Uint8Array(30))).toBeNull();
        const truncated = ico([{ side: 32, data: bitmap(32, [1, 2, 3, 255]) }]).subarray(0, 100);
        expect(largestIconPicture(truncated)).toBeNull();
        const palette = bitmap(32, [1, 2, 3, 255]);
        new DataView(palette.buffer).setUint16(14, 8, true);
        expect(largestIconPicture(ico([{ side: 32, data: palette }]))).toBeNull();
    });
});
