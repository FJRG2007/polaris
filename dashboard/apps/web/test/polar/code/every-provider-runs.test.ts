/**
 * Code on every provider, over the whole inventory: each one Chat can call is
 * a source Polaris's own agent runs, the session is handed the same variables
 * whatever the provider (never its key), and the model it is told to use is
 * read back as that provider's.
 */

import { describe, expect, it, vi } from "vitest";
import { POLAR_ROUTING_DEFAULTS } from "@/lib/polar/routing";
import { polarServesProvider } from "@/lib/polar/models";
import { routeFor } from "@/lib/polar/compat/route-model";
import { modelProviders } from "@/lib/agents/agent-providers";
import { polarSourcesFor } from "@/lib/polar/agents/code-sources";
import { NATIVE_ENGINE, engineFor } from "@/lib/polar/native/engine-choice";
import { nativeLaunchEnv, nativeModelId } from "@/lib/agents/native-launch";

vi.mock("@/lib/polar/access", () => ({ polarAccessFor: async () => ({ use: true }) }));

const providers = modelProviders()
    .map((entry) => entry.slug)
    .filter(polarServesProvider);

const HANDED = [
    "POLARIS_EFFORT",
    "POLARIS_MODEL",
    "POLARIS_NATIVE_BUNDLE",
    "POLARIS_PLACE",
    "POLARIS_REPOSITORY",
    "POLARIS_SESSION_ID",
    "POLARIS_SESSION_TOKEN",
    "POLARIS_SUBAGENT_MODELS",
    "POLARIS_URL"
];

describe("Code on every provider", () => {
    it("has providers to check", () => expect(providers.length).toBeGreaterThan(50));

    // The second id starts with the provider's own name, as some providers' do.
    it.each(providers.flatMap((slug) => [[slug, "e2e-chat"] as const, [slug, `${slug}/e2e-chat`] as const]))(
        "%s runs %s on Polaris's own agent",
        (slug, model) => {
            const listed = [
                { provider: slug, model, name: model, reasoning: false, attachment: false, inputs: [], contextTokens: 0 }
            ];
            const [source] = polarSourcesFor(
                [{ provider: slug, name: slug, payers: ["own"], models: listed as never }],
                []
            );
            expect(source).toBeDefined();
            const engine = engineFor({
                source: source!,
                fallback: "claude",
                setting: "codex",
                override: null,
                known: ["claude", "codex"],
                installed: null,
                place: "host"
            });
            expect(engine).toBe(NATIVE_ENGINE);
            const env = nativeLaunchEnv({
                baseUrl: "https://polaris.example.test",
                sessionId: "session",
                token: "token",
                modelChoice: { provider: slug, model },
                effort: null,
                place: "host",
                repoFullName: ""
            });
            expect(Object.keys(env).sort()).toEqual(HANDED);
            const route = routeFor(nativeModelId({ provider: slug, model }), POLAR_ROUTING_DEFAULTS, [
                { provider: slug, models: listed }
            ] as never);
            expect(route).toMatchObject({ choice: { provider: slug, model } });
        }
    );
});
