/**
 * One Add connection entry per product family, over the whole provider list
 * the public model index carries (`fixtures/index-providers.json`), the
 * sign-ins, and every agent account: a maker's plans and regions are ways
 * into one entry, every slug stays exactly once, and nothing of another
 * family is pulled in.
 */

import { describe, expect, it } from "vitest";
import {
    familyName,
    groupConnections,
    mergeFamilies,
    withoutWayRows,
    type ConnectionGroup
} from "@/components/model-keys/add-connection";
import indexProviders from "./fixtures/index-providers.json";
import { connectOptions } from "@/lib/agents/connect-options";
import type { ProviderRow } from "@/lib/agents/model-key-providers";
import { signinProviderRows } from "@/lib/agents/agent-signins";
import { assistedSignins } from "@/lib/agents/signin-runtime";
import type { ConnectionOption } from "@/components/model-keys/connection-hub";

function row(slug: string, name: string): ProviderRow {
    return {
        slug,
        name,
        aliases: [],
        apiKeyLabel: null,
        apiKeyHelp: null,
        createUrl: null,
        isGateway: false,
        checkable: false,
        freeTier: null
    };
}

/** The plan sign-ins the providers screen registers. */
const LOGINS: ConnectionOption[] = [
    { method: "login", slug: "xai", name: "SuperGrok", vendor: "SuperGrok" },
    { method: "login", slug: "github-copilot", name: "GitHub Copilot", vendor: "GitHub Copilot" },
    { method: "login", slug: "gitlab", name: "GitLab Duo", vendor: "GitLab Duo" },
    { method: "login", slug: "opencode", name: "OpenCode Zen", vendor: "OpenCode Zen" },
    { method: "login", slug: "opencode-go", name: "OpenCode Go", vendor: "OpenCode Go" }
];

const rows = [
    ...indexProviders.map((one) => row(one.slug, one.name)),
    ...(signinProviderRows() as unknown as ProviderRow[])
];
const homes = assistedSignins();
const options = [...LOGINS, ...connectOptions(homes)];
const groups = groupConnections(options, withoutWayRows(options, rows));

function groupOf(slug: string): ConnectionGroup {
    const found = groups.find((group) => group.ways.some((way) => way.option.slug === slug));
    if (!found) throw new Error(`${slug} is in no group`);
    return found;
}

describe("familyName", () => {
    it.each([
        ["OpenCode Zen", "OpenCode"],
        ["OpenCode Go", "OpenCode"],
        ["MiniMax Token Plan (minimax.cn)", "MiniMax"],
        ["MiniMax Code", "MiniMax"],
        ["Kimi For Coding (kimi.ai)", "Kimi"],
        ["Z.AI Coding Plan", "Z.AI"],
        ["StepFun Step Plan (Global)", "StepFun"],
        ["Volcengine Ark Coding Plan", "Volcengine Ark"],
        ["OpenAI", "OpenAI"],
        ["TokenGo", "TokenGo"],
        ["CommandCode", "CommandCode"]
    ])("%s is %s", (name, family) => {
        expect(familyName(name)).toBe(family);
    });
});

describe("Add connection families over the whole list", () => {
    it("lists every slug exactly once", () => {
        const ways = groups.flatMap((group) =>
            group.ways.map((way) => `${way.option.method}:${way.option.slug}`)
        );
        expect(new Set(ways).size).toBe(ways.length);
        for (const one of indexProviders) expect(ways).toContain(`key:${one.slug}`);
    });

    it.each([
        ["OpenCode", ["opencode", "opencode-go"]],
        ["MiniMax", ["minimax", "minimax-cn", "minimax-coding-plan", "minimax-cn-coding-plan"]],
        ["Kimi", ["kimi-code-plan-cn", "kimi-code-plan-global"]],
        ["Z.AI", ["zai", "zai-coding-plan"]],
        ["Zhipu AI", ["zhipuai", "zhipuai-coding-plan"]],
        [
            "Alibaba",
            [
                "alibaba",
                "alibaba-cn",
                "alibaba-coding-plan",
                "alibaba-coding-plan-cn",
                "alibaba-token-plan",
                "alibaba-token-plan-cn"
            ]
        ],
        [
            "Xiaomi",
            ["xiaomi", "xiaomi-token-plan-cn", "xiaomi-token-plan-sgp", "xiaomi-token-plan-ams"]
        ],
        ["StepFun", ["stepfun", "stepfun-ai", "stepfun-step-plan", "stepfun-ai-step-plan"]],
        ["Volcengine Ark", ["volcengine", "volcengine-coding-plan"]],
        ["Umans AI", ["umans-ai", "umans-ai-coding-plan"]],
        ["Moonshot AI", ["moonshotai", "moonshotai-cn"]]
    ])("puts the %s family in one entry", (name, slugs) => {
        const group = groupOf(slugs[0]!);
        expect(group.name).toBe(name);
        for (const slug of slugs) expect(groupOf(slug)).toBe(group);
    });

    it("keeps OpenCode's two plans as two ways into one OpenCode entry, drawn with its logo", () => {
        const group = groupOf("opencode-go");
        expect(group.logo).toBe("opencode");
        const logins = group.ways
            .filter((way) => way.option.method === "login")
            .map((way) => way.option.slug);
        expect(logins).toEqual(["opencode", "opencode-go"]);
        // Plans come before keys.
        expect(group.ways[0]!.option.method).toBe("login");
    });

    it("puts MiniMax Code's sign-in in the MiniMax entry", () => {
        const minimax = groupOf("minimax");
        const code = options.find((option) => option.name === "MiniMax Code");
        expect(code).toBeDefined();
        expect(groupOf(code!.slug)).toBe(minimax);
    });

    it("never joins providers of different families", () => {
        expect(groupOf("openai")).not.toBe(groupOf("opencode"));
        expect(groupOf("tokengo")).not.toBe(groupOf("opencode-go"));
        expect(groupOf("zenmux")).not.toBe(groupOf("opencode"));
        for (const group of groups) {
            const families = new Set(
                group.ways
                    .filter((way) => way.option.method === "key")
                    .map((way) =>
                        familyName(way.option.name)
                            .replace(/\s+AI$/i, "")
                            .toLowerCase()
                            .replace(/[^a-z0-9]/g, "")
                    )
            );
            // Key rows in one entry share one family, or joined through an
            // agent or vendor account the family names.
            expect(families.size, `${group.name}: ${[...families].join(", ")}`).toBeLessThanOrEqual(
                2
            );
        }
    });

    it("leaves a family of one exactly as it was", () => {
        const alone: ConnectionGroup = { key: "x", name: "Solo (eu)", logo: "x", ways: [] };
        expect(mergeFamilies([alone])).toEqual([alone]);
    });
});
