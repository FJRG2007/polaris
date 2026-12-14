/**
 * Searching "minimax" in Add connection: MiniMax Code, an agent sign-in made by
 * MiniMax, sits under MiniMax and stays on screen. Before the catalog answers,
 * the sign-in is listed alone; once the catalog's MiniMax key row arrives, it
 * joins that entry. The entry keeps one name throughout, and it names the
 * sign-in, so nothing that was found disappears when the server answers.
 */

import { describe, expect, it, vi } from "vitest";
import type { ProviderRow } from "@/lib/agents/model-key-providers";
import type { ConnectionOption } from "@/components/model-keys/connection-hub";

vi.mock("@polaris/db", () => ({ prisma: {} }));

const { groupConnections, entryLines, matchesConnection } = await import(
    "@/components/model-keys/add-connection"
);

const MINIMAX_CODE: ConnectionOption = {
    method: "account",
    slug: "minimax-code",
    name: "MiniMax Code",
    vendor: "MiniMax",
    single: false
};

const CURSOR: ConnectionOption = {
    method: "account",
    slug: "cursor",
    name: "Cursor",
    vendor: "Anysphere"
};

const MINIMAX_ROW = {
    slug: "minimax",
    name: "MiniMax",
    aliases: [],
    apiKeyLabel: "API key",
    apiKeyHelp: null,
    createUrl: null,
    isGateway: false,
    checkable: true,
    freeTier: null
} as ProviderRow;

/** What a search shows: each entry's title and the lines under it. */
function shown(options: ConnectionOption[], rows: ProviderRow[], query: string) {
    const matching = options.filter((option) => matchesConnection(option, query));
    return groupConnections(matching, rows).map((group) => ({
        title: group.name,
        lines: entryLines(group, "One account at a time") ?? []
    }));
}

describe('searching "minimax"', () => {
    it("shows MiniMax Code under MiniMax before the catalog answers", () => {
        expect(shown([MINIMAX_CODE], [], "minimax")).toEqual([
            { title: "MiniMax", lines: ["MiniMax Code"] }
        ]);
    });

    it("keeps MiniMax Code on screen once the catalog's MiniMax row arrives", () => {
        expect(shown([MINIMAX_CODE], [MINIMAX_ROW], "minimax")).toEqual([
            { title: "MiniMax", lines: ["MiniMax Code"] }
        ]);
    });

    it("finds it by its own name too", () => {
        expect(shown([MINIMAX_CODE], [MINIMAX_ROW], "minimax code")[0]?.lines).toContain(
            "MiniMax Code"
        );
    });
});

describe("a maker with one way in that is not its own product", () => {
    it("is still named as that way", () => {
        expect(shown([CURSOR], [], "cursor")).toEqual([{ title: "Cursor", lines: [] }]);
    });
});

describe("a maker's single way in keeps its own logo", () => {
    it("draws a maker's own product with the way's logo while keeping the maker's name", () => {
        const [group] = groupConnections([{ ...MINIMAX_CODE, logo: "minimax-agent" }], []);
        expect(group?.name).toBe("MiniMax");
        expect(group?.logo).toBe("minimax-agent");
    });

    it("draws an agent named after its maker with the agent's logo, not the maker's key", () => {
        const ohMyPi: ConnectionOption = {
            method: "account",
            slug: "oh-my-pi",
            name: "Oh My Pi",
            vendor: "Oh My Pi",
            logo: "omp"
        };
        const [group] = groupConnections([ohMyPi], []);
        expect(group?.name).toBe("Oh My Pi");
        expect(group?.logo).toBe("omp");
    });

    it("falls back to the way's slug when it has no logo", () => {
        expect(groupConnections([MINIMAX_CODE], [])[0]?.logo).toBe("minimax-code");
    });
});
