/**
 * Add connection built from the real registry: every agent sign-in the page
 * hands the dialog, as a provider row and as an option, must end up inside its
 * maker's group exactly once - never as a loose entry beside it.
 */

import { describe, expect, it } from "vitest";
import {
    groupConnections,
    matchesConnection,
    withoutWayRows
} from "@/components/model-keys/add-connection";
import { agentSignins, signinProviderRows } from "@/lib/agents/agent-signins";
import { connectOptions } from "@/lib/agents/connect-options";
import type { ProviderRow } from "@/lib/agents/model-key-providers";

const rows = signinProviderRows() as unknown as ProviderRow[];

function build(assisted: ReturnType<typeof agentSignins>) {
    const options = connectOptions(assisted);
    return { options, groups: groupConnections(options, withoutWayRows(options, rows)) };
}

describe.each([
    ["no machine logins", []],
    [
        "every credential a machine login",
        agentSignins().map((signin) => ({ ...signin, home: true }))
    ]
])("Add connection grouping (%s)", (_name, assisted) => {
    const { options, groups } = build(assisted);

    it("lists every sign-in once, inside a group", () => {
        const slugs = groups.flatMap((group) => group.ways.map((way) => way.option.slug));
        expect(new Set(slugs).size).toBe(slugs.length);
        for (const signin of agentSignins())
            expect(slugs.filter((slug) => slug === signin.slug)).toHaveLength(1);
    });

    it("leaves no sign-in as a loose key entry", () => {
        const loose = groups.filter((group) =>
            group.ways.every(
                (way) => way.option.method === "key" && way.option.slug.startsWith("agent-signin-")
            )
        );
        expect(loose).toEqual([]);
    });

    it("keeps a maker's credentials together", () => {
        const byVendor = new Map<string, Set<string>>();
        for (const option of options) {
            for (const group of groups)
                if (group.ways.some((way) => way.option.slug === option.slug)) {
                    const keys =
                        byVendor.get(option.vendor.trim().toLowerCase()) ?? new Set<string>();
                    keys.add(group.key);
                    byVendor.set(option.vendor.trim().toLowerCase(), keys);
                }
        }
        for (const [vendor, keys] of byVendor)
            expect({ vendor, groups: keys.size }).toEqual({ vendor, groups: 1 });
    });

    it("still finds a credential by its own words, inside its group", () => {
        for (const signin of agentSignins()) {
            const option = options.find((one) => one.slug === signin.slug)!;
            expect(matchesConnection(option, signin.label)).toBe(true);
            expect(
                groups.some((group) => group.ways.some((way) => way.option.slug === signin.slug))
            ).toBe(true);
        }
    });
});

describe("Add connection grouping with the catalog's providers", () => {
    const provider = (slug: string, name: string) =>
        ({ slug, name, aliases: [] }) as unknown as ProviderRow;

    it("puts GitHub's Copilot account beside the GitHub Copilot provider, not on a GitHub card of its own", () => {
        const options = connectOptions([]);
        const copilot = options.find((one) => one.vendor === "GitHub");
        expect(copilot).toBeDefined();
        const groups = groupConnections(options, [
            ...withoutWayRows(options, rows),
            provider("github-copilot", "GitHub Copilot")
        ]);
        const holding = groups.filter((group) =>
            group.ways.some((way) => way.option.slug === copilot!.slug)
        );
        expect(holding.map((group) => group.key)).toEqual(["github-copilot"]);
        expect(groups.some((group) => group.key === "vendor:github")).toBe(false);
    });

    it("matches a maker named with a trailing AI to the provider named without it, and never cuts OpenAI", () => {
        const options = connectOptions([]);
        const mistral = options.find((one) => one.vendor === "Mistral AI");
        const groups = groupConnections(options, [
            ...withoutWayRows(options, rows),
            provider("mistral", "Mistral"),
            provider("open", "Open")
        ]);
        if (mistral)
            expect(
                groups.find((group) => group.ways.some((way) => way.option.slug === mistral.slug))
                    ?.key
            ).toBe("mistral");
        expect(groups.find((group) => group.key === "open")?.ways).toHaveLength(1);
    });
});
