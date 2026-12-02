// @vitest-environment jsdom
/**
 * The nodes an app's extension runs are worded and drawn from its manifest
 * (BUG-0231 part 4): Places, CRM and Game servers declare each node's type,
 * kind, icon and label, the run errors those nodes store and what a CRM
 * automation acts on, in every language they ship. The types are the ones
 * saved graphs and past runs store, so nothing is migrated; a node of an app
 * that is not installed still reads in words, and is offered nowhere.
 */

import { renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@polaris/db", () => ({ prisma: {} }));

import * as core from "@polaris/core";
import { MessagesWrapper } from "../setup/i18n";
import { APP_ICONS } from "@/lib/apps/bundled-apps";
import { useRunError } from "@/app/(app)/automations/shared";
import { catalogGroups } from "@/app/(app)/automations/[id]/node-catalog";
import { CRM_NODE_TYPES } from "@polaris-app/crm/src/model/automation-nodes";
import { PLACES_NODE_TYPES } from "@polaris-app/places/src/lib/automation-nodes";
import { deliverApps, deliverManifests, manifestEntry } from "../helpers/app-manifests";
import { COMMAND_NODE_TYPE, POWER_NODE_TYPE } from "@polaris-app/game-servers/src/lib/automation-node-types";

const FOLDERS = ["places", "crm", "game-servers"];

/** Every app node type core used to word itself, as saved graphs store them. */
const STORED_TYPES = [
    ...["time", "interval", "change", "stays", "threshold", "sun"].map((kind) => `home.trigger.${kind}`),
    "home.condition.check",
    ...["device", "wait", "notify", "run", "privacy"].map((kind) => `home.action.${kind}`),
    "game-servers.action.power",
    "game-servers.action.command",
    "crm.trigger.record",
    "crm.condition.match",
    ...["updateRecord", "createRecord", "createTask", "notify", "sendEmail", "sendChat", "httpRequest", "forEach", "waitFor"].map(
        (kind) => `crm.action.${kind}`
    )
];

const MOVED_ERRORS = ["privacyFailed", "camerasGone", "gameServerForbidden", "gameServerFailed", "crmRunner", "crmForbidden", "crmActionFailed"];

afterEach(() => deliverApps([]));

describe("an app's extension nodes come from its manifest", () => {
    it("declares every type saved graphs store, with a known icon and words in each language", () => {
        for (const locale of ["en-US", "es-ES"]) {
            deliverManifests(FOLDERS, locale);
            for (const type of STORED_TYPES) {
                const node = core.appNode(type);
                expect(node, type).not.toBeNull();
                expect(node!.label.length).toBeGreaterThan(0);
                expect(Object.hasOwn(APP_ICONS, node!.icon ?? ""), `${type} icon`).toBe(true);
                expect(type.split(".")[1]).toBe(node!.kind);
            }
        }
        deliverManifests(FOLDERS, "es-ES");
        expect(core.appNode("home.trigger.change")?.label).toBe("Lugares: cambia un equipo");
        deliverManifests(FOLDERS, "en-US");
        expect(core.appNode("home.trigger.change")?.label).toBe("Places: a device changes");
        expect(core.appNode("home.action.notify")?.notice).toBe(true);
        expect(core.appNode("crm.action.notify")?.notice).toBeUndefined();
    });

    it("declares exactly the nodes each app's extension runs", () => {
        deliverManifests(FOLDERS);
        const declared = (app: string) => core.appNodesOf([app]).map((node) => node.type).sort();
        expect(declared("home")).toEqual([...PLACES_NODE_TYPES].sort());
        expect(declared("crm")).toEqual([...CRM_NODE_TYPES].sort());
        expect(declared("game-servers")).toEqual([POWER_NODE_TYPE, COMMAND_NODE_TYPE].sort());
    });

    it("words the run errors those nodes store, and what a CRM automation acts on", () => {
        deliverManifests(FOLDERS, "es-ES");
        expect(core.appRunError("crmForbidden")).toBe("La cuenta con la que se ejecuta no puede cambiar esos registros");
        deliverManifests(FOLDERS);
        for (const code of MOVED_ERRORS) expect(core.appRunError(code), code).not.toBeNull();
        expect(core.appRunError("camerasGone")).toBe("Those cameras are no longer here");
        expect(core.appOriginRef("crm", "people")).toBe("People");
        expect(core.appOriginRef("crm", "somethingElse")).toBeNull();
        expect(core.appOriginRef("home", "people")).toBeNull();

        const { result } = renderHook(() => useRunError(), { wrapper: MessagesWrapper });
        expect(result.current("gameServerFailed")).toBe("The server did not do it");
        expect(result.current("finally:privacyFailed")).toBe("A camera did not switch privacy");
        expect(result.current("timeout")).not.toBe(result.current("gameServerFailed"));
    });

    it("offers an app's nodes only where it is installed, and keeps their words while it is away", () => {
        deliverManifests(FOLDERS);
        const ids = (apps: string[]) => catalogGroups({ triggers: true, apps }).map((group) => group.id);
        expect(ids([])).not.toContain("home");
        expect(ids(["home"])).toContain("home");
        expect(ids(["home"])).not.toContain("crm");
        // Not installed: offered nowhere, still named on the screens that show a saved graph.
        expect(core.appNode("crm.trigger.record")?.label).toBe("When a CRM record changes");
        // The manifest no longer listed: the words go with it, and the screens fall back to "unknown".
        deliverManifests(["places"]);
        expect(core.appNode("crm.trigger.record")).toBeNull();
        expect(core.appRunError("crmRunner")).toBeNull();
    });

    it("refuses a node outside the app's id or one whose type does not say its kind", () => {
        core.registerAppNodes("bakery", "Bakery", {
            nodes: [
                { type: "bakery.trigger.oven", kind: "trigger", label: "Oven ready" },
                { type: "bakery.action.oven", kind: "trigger", label: "Wrong kind" },
                { type: "crm.action.notify", kind: "action", label: "Not its own" },
                { type: "bakery.trigger.oven", kind: "trigger", label: "Twice" }
            ],
            runErrors: { ovenCold: "The oven is cold", "Bad Code": "x" },
            originRefs: {}
        });
        expect(core.appNodesOf(["bakery"]).map((node) => [node.type, node.label])).toEqual([["bakery.trigger.oven", "Oven ready"]]);
        expect(core.appRunError("ovenCold")).toBe("The oven is cold");
        expect(core.appRunError("Bad Code")).toBeNull();
        core.retainAppNodes([]);
        expect(core.appNode("bakery.trigger.oven")).toBeNull();
    });

    it("keeps a manifest without the new fields readable, as an older one is", () => {
        const { automationNodes: _nodes, automationRunErrors: _errors, automationOriginRefs: _refs, ...older } = manifestEntry("crm");
        expect(() => deliverApps([older])).not.toThrow();
        expect(core.appNode("crm.trigger.record")).toBeNull();
    });
});
