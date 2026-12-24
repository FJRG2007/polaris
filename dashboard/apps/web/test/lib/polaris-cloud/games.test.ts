import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ prisma: {} }));

const { cloudGamesFrom, gamesHash, javaCatalogIds } = await import("@/lib/polaris-cloud/games");

describe("cloudGamesFrom", () => {
    it("takes the label the server already has on the operator's domain", () => {
        const games = cloudGamesFrom([
            { name: "My Survival World", config: JSON.stringify({ hostname: "survival.mc.example.com" }), hostPort: 25570 }
        ]);
        expect(games).toEqual([{ label: "survival", port: 25570 }]);
    });

    it("derives a label from the install's name when there is no hostname", () => {
        const games = cloudGamesFrom([{ name: "Creative Build", config: "{}", hostPort: 25566 }]);
        expect(games).toHaveLength(1);
        expect(games[0]?.label).toMatch(/^[a-z0-9-]+$/);
        expect(games[0]?.port).toBe(25566);
    });

    it("leaves out a server without a port, a broken config does not throw, and duplicates keep the first", () => {
        const games = cloudGamesFrom([
            { name: "a", config: "{not json", hostPort: null },
            { name: "lobby", config: "{not json", hostPort: 25565 },
            { name: "Lobby", config: "{}", hostPort: 25599 }
        ]);
        expect(games).toEqual([{ label: "lobby", port: 25565 }]);
    });

    it("never sends more than the plan allows, sorted", () => {
        const many = Array.from({ length: 40 }, (_, index) => ({
            name: `world-${String(index).padStart(2, "0")}`,
            config: "{}",
            hostPort: 30000 + index
        }));
        const games = cloudGamesFrom(many);
        expect(games).toHaveLength(20);
        expect([...games].sort((a, b) => a.label.localeCompare(b.label))).toEqual(games);
    });

    it("fingerprints a list stably", () => {
        const games = [{ label: "a", port: 1 }];
        expect(gamesHash(games)).toBe(gamesHash([{ label: "a", port: 1 }]));
        expect(gamesHash(games)).not.toBe(gamesHash([{ label: "a", port: 2 }]));
    });

    it("publishes Java only", () => {
        expect(javaCatalogIds()).toContain("minecraft");
        expect(javaCatalogIds()).not.toContain("minecraft-bedrock");
    });
});
