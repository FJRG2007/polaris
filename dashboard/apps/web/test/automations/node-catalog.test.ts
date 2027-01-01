/**
 * The node picker's catalog: every entry is a node the engine runs, nothing the
 * old flat palette offered is lost, presets carry settings the server accepts,
 * and Places shows up only where it is installed, from its manifest.
 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ prisma: {} }));
vi.mock("@/app/(app)/account/step-up-actions", () => ({ proveStepUpAction: vi.fn() }));
vi.mock("@/app/(app)/automations/alert-actions", () => ({}));
vi.mock("@/app/(app)/automations/actions", () => ({}));
import * as core from "@polaris/core";
import * as nodes from "@polaris-app/places/src/lib/automation-nodes";
import { matchesSearch } from "../../../../packages/ui/src/automation/add-dialog";
import { dayNightOf, withDayNight } from "../../../places/src/lib/automation-day-night";
import * as catalog from "@/app/(app)/automations/[id]/node-catalog";
import { STEP_TYPES, TRIGGER_TYPES } from "@/app/(app)/automations/[id]/node-fields";
import { deliverApps, deliverManifests } from "../helpers/app-manifests";

/** The app id Places runs its nodes under. */
const PLACES_APP = "home";

// The nodes Places, CRM and Game servers run come from their manifests, as the dashboard reads them.
beforeAll(() => deliverManifests(["places", "crm", "game-servers"]));
afterAll(() => deliverApps([]));

const types = (groups: catalog.CatalogGroup[]) =>
    groups.flatMap((group) => group.items.map((item) => item.type));

describe("the node catalog", () => {
    it("offers every core trigger and step the editor knows", () => {
        const offered = new Set(types(catalog.catalogGroups({ triggers: true, apps: [] })));
        for (const type of [...TRIGGER_TYPES, ...STEP_TYPES]) expect(offered).toContain(type);
    });

    it("offers only real node types", () => {
        const all = types(catalog.catalogGroups({ triggers: true, apps: [PLACES_APP] }));
        for (const type of all)
            expect(core.isCoreNodeType(type) || nodes.PLACES_NODE_TYPES.includes(type)).toBe(true);
    });

    it("leaves steps out where only a trigger fits", () => {
        const triggers = types(
            catalog.catalogGroups({
                triggers: true,
                steps: false,
                apps: [PLACES_APP, ...core.APP_EVENT_APPS]
            })
        );
        expect(triggers.length).toBeGreaterThan(0);
        expect(triggers.every((type) => catalog.isTriggerType(type))).toBe(true);
    });

    it("leaves triggers out where only a step fits", () => {
        const steps = types(catalog.catalogGroups({ triggers: false, apps: [PLACES_APP] }));
        expect(steps.some((type) => catalog.isTriggerType(type))).toBe(false);
        expect(steps).toContain("core.run");
        expect(steps).toContain(nodes.CONDITION_NODE_TYPE);
    });

    it("shows Places only where it is installed, as one group", () => {
        const without = catalog.catalogGroups({ triggers: true, apps: [] });
        expect(without.some((group) => group.id === PLACES_APP)).toBe(false);
        const withPlaces = catalog.catalogGroups({ triggers: true, apps: [PLACES_APP] });
        const places = withPlaces.filter((group) => group.id === PLACES_APP);
        expect(places).toHaveLength(1);
        expect(places[0]!.items.map((item) => item.type).sort()).toEqual(
            [...nodes.PLACES_NODE_TYPES].sort()
        );
    });

    it("never lists a group id twice", () => {
        const ids = catalog
            .catalogGroups({ triggers: true, apps: [PLACES_APP] })
            .map((group) => group.id);
        expect(new Set(ids).size).toBe(ids.length);
    });

    it("hands back presets with settings the On event trigger accepts", () => {
        const presets = catalog
            .catalogGroups({ triggers: true, apps: [...core.APP_EVENT_APPS] })
            .flatMap((group) => group.items)
            .filter((item) => item.preset);
        expect(presets.length).toBe(Object.keys(catalog.EVENT_PRESETS).length);
        for (const item of presets) {
            const picked = catalog.pickedNode(item.value);
            expect(picked?.type).toBe("core.onEvent");
            expect(core.CORE_NODE_CONFIGS["core.onEvent"].safeParse(picked?.config).success).toBe(
                true
            );
        }
    });

    it("names only events Polaris sends", () => {
        const sent = new Set<string>([
            ...core.NAS_EVENT_NAMES,
            core.PUBLIC_IP_CHANGED_EVENT,
            core.AUTOMATION_FINISHED_EVENT,
            ...core.APP_EVENT_NAMES
        ]);
        for (const preset of Object.values(catalog.EVENT_PRESETS))
            expect(sent).toContain(preset.name);
    });

    it("offers the schedules people ask for by name in Basics, each one the server accepts", () => {
        const basics = catalog
            .catalogGroups({ triggers: true, apps: [] })
            .find((group) => group.id === "basics")!;
        const schedules = basics.items.filter((item) => item.schedule);
        expect(schedules.map((item) => item.schedule)).toEqual(
            Object.keys(catalog.SCHEDULE_PRESETS)
        );
        for (const item of schedules) {
            const picked = catalog.pickedNode(item.value, new Date("2026-11-10T09:15:00Z"));
            expect(picked?.type).toBe("core.schedule");
            expect(core.scheduleConfigSchema.safeParse(picked?.config).success).toBe(true);
        }
        const once = catalog.pickedNode("core.schedule#once", new Date("2026-11-10T09:15:00Z"));
        const at = (once?.config as { at: string }).at;
        // An hour from now on this device's clock, on the hour.
        expect(at).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:00$/);
        expect(catalog.pickedNode("core.schedule#nope")).toBeNull();
    });

    it("hands each schedule preset its own copy of the settings", () => {
        const a = catalog.pickedNode("core.schedule#daily")?.config as { times: string[] };
        a.times.push("09:00");
        const b = catalog.pickedNode("core.schedule#daily")?.config as { times: string[] };
        expect(b.times).toEqual(["08:00"]);
    });

    it("refuses a preset it does not know, and passes a plain type through", () => {
        expect(catalog.pickedNode("core.onEvent#nope")).toBeNull();
        expect(catalog.pickedNode("core.http#publicIpChanged")).toBeNull();
        expect(catalog.pickedNode("core.http")).toEqual({ type: "core.http" });
    });
});

describe("the home cases in Basics", () => {
    const appNodes = [
        { app: "home", type: "home.trigger.change", kind: "trigger" },
        { app: "home", type: "home.condition.check", kind: "condition" }
    ] as const;
    const groups = (stepsOnly = false) =>
        catalog.catalogGroups({ triggers: !stepsOnly, apps: ["home"], appNodes });
    const basics = (stepsOnly = false) =>
        groups(stepsOnly)
            .find((group) => group.id === "basics")
            ?.items.map((item) => item.value) ?? [];

    it("lists a device changing and day or night, only where Places is", () => {
        expect(basics()).toContain("home.trigger.change#device");
        expect(basics()).toContain("home.condition.check#dayNight");
        expect(basics(true)).toEqual(["home.condition.check#dayNight"]);
        const without = catalog.catalogGroups({ triggers: true, apps: [] });
        expect(without.flatMap((group) => group.items).some((item) => item.home)).toBe(false);
    });

    it("finds them by either language's words", () => {
        const found = (term: string) =>
            groups()
                .flatMap((group) => group.items)
                .filter((item) => matchesSearch(term, catalog.searchWords(item)))
                .map((item) => item.value);
        for (const term of ["door", "puerta"])
            expect(found(term)).toContain("home.trigger.change#device");
        for (const term of ["night", "noche", "d\u00eda", "sunset"])
            expect(found(term)).toContain("home.condition.check#dayNight");
    });

    it("picks the night as a condition the sun reads", () => {
        expect(catalog.pickedNode("home.trigger.change#device")).toEqual({
            type: "home.trigger.change"
        });
        const picked = catalog.pickedNode("home.condition.check#dayNight")!;
        const config = picked.config as Record<string, unknown>;
        expect(dayNightOf(config)).toBe("night");
        const placed = { ...config, placeId: "11111111-1111-4111-8111-111111111111" };
        expect(nodes.conditionNodeConfig.safeParse(placed).success).toBe(true);
        expect(dayNightOf(withDayNight(placed, "day"))).toBe("day");
    });
});
