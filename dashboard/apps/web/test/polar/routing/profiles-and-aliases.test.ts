/**
 * Routing profiles and the model ids that name them: `auto`, `auto:<strategy>`
 * with its synonyms, `auto:<profile>`, in any case; a routing written before
 * profiles reads as one; each profile change keeps the top-level list equal to
 * the default's, refuses a name that would shadow a strategy or repeat one, and
 * a key pinned on any profile is held to the keys its owner may spend.
 */

import { describe, expect, it } from "vitest";
import {
    DEFAULT_PROFILE_ID,
    FALLBACKS_MOST,
    POLAR_ROUTING_DEFAULTS,
    PROFILES_MOST,
    activeProfileOf,
    applyProfileOp,
    parseRouteAlias,
    polarRoutingSchema,
    profileSlug,
    profilesOf,
    reservedProfileName,
    resolveRouteAlias,
    routeAliasList,
    routingOf,
    withProfileChain,
    type PolarRouting,
    type RouteTarget
} from "@/lib/polar/routing";
import { checkRouting, routeTargets, routingRefusalKey } from "@/lib/polar/routing-keys";
import { routeFor } from "@/lib/polar/compat/route-model";
import { seededRandom } from "@/lib/polar/router/scoring";

const KEY = "0190a3c2-7a3e-7000-8000-000000000001";
const FOREIGN = "0190a3c2-7a3e-7000-8000-000000000009";
const target = (model: string, keyId: string | null = null): RouteTarget => ({
    provider: "anthropic",
    model,
    reasoning: "inherit",
    keyId
});

function ok(result: ReturnType<typeof applyProfileOp>): PolarRouting {
    if (!result.ok) throw new Error(`refused: ${result.refusal}`);
    return result.routing;
}

/** A routing with a second profile, "Coding". */
function withCoding(): PolarRouting {
    return ok(applyProfileOp({ ...POLAR_ROUTING_DEFAULTS, fallbacks: [target("claude-a")] }, { type: "add", name: "Coding" }, seededRandom(1)));
}

describe("aliases", () => {
    it("reads auto, the strategies and their synonyms in any case", () => {
        expect(parseRouteAlias("auto")).toEqual({ kind: "active" });
        expect(parseRouteAlias("  AUTO ")).toEqual({ kind: "active" });
        expect(parseRouteAlias("auto:")).toEqual({ kind: "active" });
        expect(parseRouteAlias("auto:FAST")).toEqual({ kind: "strategy", strategy: "fast" });
        expect(parseRouteAlias("auto:fastest")).toEqual({ kind: "strategy", strategy: "fast" });
        expect(parseRouteAlias("auto:speed")).toEqual({ kind: "strategy", strategy: "fast" });
        expect(parseRouteAlias("auto:Smartest")).toEqual({ kind: "strategy", strategy: "smart" });
        expect(parseRouteAlias("auto:cheapest")).toEqual({ kind: "strategy", strategy: "cheap" });
        expect(parseRouteAlias("auto:budget")).toEqual({ kind: "strategy", strategy: "cheap" });
        expect(parseRouteAlias("auto:reliable")).toEqual({ kind: "strategy", strategy: "reliable" });
        expect(parseRouteAlias("auto:balanced")).toEqual({ kind: "strategy", strategy: "balanced" });
    });

    it("reads anything else after auto: as a profile, and a model id as none", () => {
        expect(parseRouteAlias("auto:My Coding")).toEqual({ kind: "profile", slug: "my-coding" });
        expect(parseRouteAlias("anthropic/claude-a")).toBeNull();
        expect(parseRouteAlias("automatic")).toBeNull();
        expect(parseRouteAlias(`auto:${"x".repeat(80)}`)).toBeNull();
    });

    it("lands on the active profile, a strategy over it, or a named profile", () => {
        const routing = withCoding();
        const coding = profilesOf(routing).find((profile) => profile.name === "Coding")!;
        expect(resolveRouteAlias(routing, { kind: "active" })?.profile.id).toBe(DEFAULT_PROFILE_ID);
        expect(resolveRouteAlias(routing, { kind: "strategy", strategy: "fast" })).toMatchObject({
            profile: { id: DEFAULT_PROFILE_ID },
            strategy: "fast"
        });
        expect(resolveRouteAlias(routing, parseRouteAlias("auto:CODING")!)?.profile.id).toBe(coding.id);
        expect(resolveRouteAlias(routing, parseRouteAlias(`auto:${coding.id}`)!)?.profile.id).toBe(coding.id);
        expect(resolveRouteAlias(routing, parseRouteAlias("auto:nope")!)).toBeNull();
    });

    it("lists auto, every strategy and every named profile", () => {
        expect(routeAliasList(POLAR_ROUTING_DEFAULTS).map((entry) => entry.id)).toEqual([
            "auto",
            "auto:fast",
            "auto:smart",
            "auto:reliable",
            "auto:balanced",
            "auto:cheap"
        ]);
        expect(routeAliasList(withCoding()).at(-1)).toEqual({ id: "auto:coding", kind: "profile", name: "Coding" });
    });

    it("routes an alias on the compatible API, and refuses a profile nobody has", () => {
        const options = [{ provider: "anthropic", models: [{ model: "claude-a" }] }];
        const route = routeFor("Auto:Fast", POLAR_ROUTING_DEFAULTS, options);
        expect(route).toMatchObject({ via: "alias", choice: { provider: "auto", model: "auto:fast" } });
        expect(routeFor("auto:ghost", POLAR_ROUTING_DEFAULTS, options)).toBe("unknown_profile");
        expect(routeFor("claude-3-freecc-no-thinking/auto", POLAR_ROUTING_DEFAULTS, options)).toMatchObject({
            via: "alias",
            forceOff: true
        });
        // A real model still routes as one.
        expect(routeFor("anthropic/claude-a", POLAR_ROUTING_DEFAULTS, options)).toMatchObject({ via: "direct" });
    });
});

describe("profiles", () => {
    it("reads a routing written before profiles as its one default profile", () => {
        const routing = routingOf({ fallbacks: [target("claude-a")] });
        expect(routing.profiles).toEqual([]);
        expect(profilesOf(routing)).toEqual([
            { id: DEFAULT_PROFILE_ID, name: "", strategy: "balanced", pool: "automatic", fallbacks: [target("claude-a")] }
        ]);
        expect(activeProfileOf(routing).fallbacks).toEqual([target("claude-a")]);
        expect(routing.stickyMinutes).toBe(30);
        expect(routing.handoffNote).toBe(true);
        expect(routing.taskShare).toBe(0.3);
    });

    it("adds, renames, reorders, activates, configures and removes, keeping the mirror in step", () => {
        let routing = withCoding();
        const coding = profilesOf(routing)[1]!;
        expect(coding).toMatchObject({ name: "Coding", strategy: "balanced", pool: "automatic", fallbacks: [] });
        expect(routing.activeProfile).toBe(DEFAULT_PROFILE_ID);
        expect(routing.fallbacks).toEqual([target("claude-a")]);

        routing = ok(applyProfileOp(routing, { type: "rename", id: coding.id, name: "Code work" }));
        expect(profilesOf(routing)[1]!.name).toBe("Code work");

        routing = withProfileChain(routing, coding.id, [target("claude-b")]);
        routing = ok(applyProfileOp(routing, { type: "configure", id: coding.id, strategy: "fast", pool: "chain" }));
        routing = ok(applyProfileOp(routing, { type: "activate", id: coding.id }));
        // The top level reads the default profile now.
        expect(routing).toMatchObject({ activeProfile: coding.id, fallbacks: [target("claude-b")], strategy: "fast", pool: "chain" });

        routing = ok(applyProfileOp(routing, { type: "reorder", ids: [coding.id, DEFAULT_PROFILE_ID] }));
        expect(profilesOf(routing).map((profile) => profile.id)).toEqual([coding.id, DEFAULT_PROFILE_ID]);

        routing = ok(applyProfileOp(routing, { type: "remove", id: coding.id }));
        expect(profilesOf(routing).map((profile) => profile.id)).toEqual([DEFAULT_PROFILE_ID]);
        // Removing the default makes the first left the default.
        expect(routing.activeProfile).toBe(DEFAULT_PROFILE_ID);
        expect(routing.fallbacks).toEqual([target("claude-a")]);
        expect(polarRoutingSchema.safeParse(routing).success).toBe(true);
    });

    it("refuses names that shadow a strategy, repeat one, or are empty", () => {
        const routing = withCoding();
        const refusal = (name: string) => {
            const result = applyProfileOp(routing, { type: "add", name });
            return result.ok ? null : result.refusal;
        };
        expect(refusal("fast")).toBe("profileName");
        expect(refusal("Cheapest")).toBe("profileName");
        expect(refusal("auto")).toBe("profileName");
        expect(refusal("!!!")).toBe("profileName");
        expect(refusal("coding")).toBe("duplicateProfile");
        expect(refusal("default")).toBe("duplicateProfile");
        expect(reservedProfileName("Speed")).toBe(true);
        expect(profileSlug("Café  Rápido")).toBe("cafe-rapido");
    });

    it("refuses a profile past the most, the last one's removal, and unknown ids", () => {
        let routing = POLAR_ROUTING_DEFAULTS;
        for (let index = 1; index < PROFILES_MOST; index++) {
            routing = ok(applyProfileOp(routing, { type: "add", name: `p${index}` }));
        }
        expect(applyProfileOp(routing, { type: "add", name: "one more" })).toEqual({ ok: false, refusal: "tooManyProfiles" });
        expect(applyProfileOp(POLAR_ROUTING_DEFAULTS, { type: "remove", id: DEFAULT_PROFILE_ID })).toEqual({
            ok: false,
            refusal: "lastProfile"
        });
        expect(applyProfileOp(routing, { type: "rename", id: "ghost", name: "x1" })).toEqual({ ok: false, refusal: "unknownProfile" });
        expect(applyProfileOp(routing, { type: "reorder", ids: ["default"] })).toEqual({ ok: false, refusal: "unknownProfile" });
    });

    it("keeps a routing that is still one chain as one chain when its list changes", () => {
        const next = withProfileChain(POLAR_ROUTING_DEFAULTS, DEFAULT_PROFILE_ID, [target("claude-a")]);
        expect(next.profiles).toEqual([]);
        expect(next.fallbacks).toEqual([target("claude-a")]);
    });
});

describe("the save check", () => {
    const keys = [{ id: KEY, provider: "anthropic", name: "Mine", source: "own" as const }];

    it("holds a key pinned on any profile to the owner's keys", () => {
        const routing = withProfileChain(withCoding(), profilesOf(withCoding())[1]!.id, [target("claude-b", FOREIGN)]);
        expect(routeTargets(routing).some((entry) => entry.keyId === FOREIGN)).toBe(true);
        expect(checkRouting(routing, keys, new Set())).toEqual({ ok: false, refusal: "key" });
        const mine = withProfileChain(withCoding(), profilesOf(withCoding())[1]!.id, [target("claude-b", KEY)]);
        expect(checkRouting(mine, keys, new Set()).ok).toBe(true);
    });

    it("refuses a reserved name, a repeated name and too many profiles or models", () => {
        const routing = withCoding();
        const named = (name: string) => ({
            ...routing,
            profiles: [...routing.profiles, { id: "p-x", name, strategy: "balanced", pool: "automatic", fallbacks: [] }]
        });
        expect(checkRouting(named("cheap"), keys, new Set())).toEqual({ ok: false, refusal: "profileName" });
        expect(checkRouting(named("CODING"), keys, new Set())).toEqual({ ok: false, refusal: "duplicateProfile" });
        const many = {
            ...routing,
            profiles: Array.from({ length: PROFILES_MOST + 1 }, (_, index) => ({ id: `p-${index}`, name: `n${index}` }))
        };
        expect(checkRouting(many, keys, new Set())).toEqual({ ok: false, refusal: "tooManyProfiles" });
        const long = {
            ...routing,
            profiles: [
                {
                    id: "p-long",
                    name: "Long",
                    fallbacks: Array.from({ length: FALLBACKS_MOST + 1 }, (_, index) => target(`m-${index}`))
                }
            ]
        };
        expect(checkRouting(long, keys, new Set())).toEqual({ ok: false, refusal: "tooMany" });
    });

    it("words the profile refusals in the gateway routing block", () => {
        expect(routingRefusalKey("profileName")).toBe("gatewayRouting.errors.profileName");
        expect(routingRefusalKey("lastProfile")).toBe("gatewayRouting.errors.lastProfile");
        expect(routingRefusalKey("duplicate")).toBe("routing.errors.duplicate");
    });
});
