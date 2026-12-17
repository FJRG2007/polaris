/**
 * Splitting an app's coarse permission into finer ones must not move a single
 * stored grant: a role holding the old key reaches exactly what it reached
 * before - every finer key of that parent and nothing of the other one. Pinned
 * against the real Hospitality manifest, so a remap that crosses parents fails
 * here rather than on a till.
 */

import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
    hasPermission,
    isAppWritePermission,
    isDangerousPermission,
    isLegacyPermission,
    openingPermissions,
    registerAppPermissions,
    retainAppPermissions,
    type AppPermissionDefinition,
    type Permission
} from "./permissions.js";

interface ManifestDefinition extends Omit<AppPermissionDefinition, "label" | "hint"> {
    readonly label: Record<string, string>;
}

interface AssembledPackage {
    polaris: { catalog: { permissionDefs: ManifestDefinition[] } };
}

/** The app's manifest is split across files; the scripts' own reader puts it back together. */
const { readAppPackage } = (await import(
    new URL("../../../scripts/app-package.mjs", import.meta.url).href
)) as {
    readAppPackage: (location: string) => AssembledPackage;
};
const manifest = readAppPackage(
    fileURLToPath(new URL("../../../apps/hospitality/package.json", import.meta.url))
);

const definitions: AppPermissionDefinition[] = manifest.polaris.catalog.permissionDefs.map(
    (definition) => ({
        ...definition,
        label: definition.label["en-US"] ?? definition.key,
        hint: undefined
    })
);

const USE = "hospitality.use";
const MANAGE = "hospitality.manage";
const finer = definitions.filter((definition) => !definition.legacy);
const parentOf = (definition: AppPermissionDefinition) => definition.grantedBy?.[0];
const useChildren = finer
    .filter((definition) => parentOf(definition) === USE)
    .map((definition) => definition.key);
const manageChildren = finer
    .filter((definition) => parentOf(definition) === MANAGE)
    .map((definition) => definition.key);

beforeAll(() => registerAppPermissions("hospitality", "hospitality", definitions));
afterAll(() => retainAppPermissions([]));

describe("hospitality split", () => {
    it("names exactly one coarse parent on every finer key", () => {
        for (const definition of finer) {
            expect(definition.grantedBy, definition.key).toHaveLength(1);
            expect([USE, MANAGE]).toContain(parentOf(definition));
        }
        expect(useChildren.length).toBeGreaterThan(0);
        expect(manageChildren.length).toBeGreaterThan(0);
    });

    it("only implies keys its parent already reaches", () => {
        // Same parent, or a use key from a manage key: manage implies use, so a
        // stored manage grant already held it and gains nothing.
        const parent = new Map(finer.map((definition) => [definition.key, parentOf(definition)]));
        for (const definition of finer) {
            const reach = parentOf(definition) === MANAGE ? [MANAGE, USE] : [USE];
            for (const implied of definition.implies ?? [])
                expect(reach, `${definition.key} -> ${implied}`).toContain(parent.get(implied));
        }
    });

    it("gives a stored use grant every use key and no manage key", () => {
        for (const key of useChildren)
            expect(hasPermission([USE as Permission], key as Permission), key).toBe(true);
        for (const key of manageChildren)
            expect(hasPermission([USE as Permission], key as Permission), key).toBe(false);
    });

    it("gives a stored manage grant every manage key and no use key on its own", () => {
        for (const key of manageChildren)
            expect(hasPermission([MANAGE as Permission], key as Permission), key).toBe(true);
        for (const key of useChildren)
            expect(hasPermission([MANAGE as Permission], key as Permission), key).toBe(false);
    });

    it("does not let a finer key reach its parent or a sibling it does not imply", () => {
        expect(hasPermission(["hospitality.menu.read" as Permission], USE as Permission)).toBe(
            false
        );
        expect(
            hasPermission(
                ["hospitality.menu.read" as Permission],
                "hospitality.orders.write" as Permission
            )
        ).toBe(false);
        expect(hasPermission(["hospitality.menu.write" as Permission], MANAGE as Permission)).toBe(
            false
        );
    });

    it("keeps the coarse keys out of what pickers offer", () => {
        expect(isLegacyPermission(USE)).toBe(true);
        expect(isLegacyPermission(MANAGE)).toBe(true);
        for (const definition of finer)
            expect(isLegacyPermission(definition.key), definition.key).toBe(false);
    });

    it("flags the money and settings keys as dangerous", () => {
        const dangerous = finer
            .filter((definition) => definition.dangerous)
            .map((definition) => definition.key);
        expect(dangerous).toEqual(
            expect.arrayContaining([
                "hospitality.refunds",
                "hospitality.cash.write",
                "hospitality.settings.write"
            ])
        );
    });

    it("answers what pickers ask about a key from its definition", () => {
        for (const definition of finer) {
            expect(isDangerousPermission(definition.key), definition.key).toBe(
                definition.dangerous === true
            );
            expect(isAppWritePermission(definition.key), definition.key).toBe(
                definition.writes === true
            );
        }
        expect(isDangerousPermission("hospitality.menu.read")).toBe(false);
        expect(isAppWritePermission("hospitality.menu.write")).toBe(true);
        expect(isDangerousPermission("calendar.manage")).toBe(false);
        expect(isAppWritePermission("not.a.key")).toBe(false);
    });
});

describe("openingPermissions", () => {
    it("opens the app for the coarse key and every finer key it grants", () => {
        const opening = openingPermissions(USE);
        expect(opening[0]).toBe(USE);
        for (const key of useChildren) expect(opening, key).toContain(key);
    });

    it("counts manage and its children as opening what use gates, when manage implies use", () => {
        const manage = definitions.find((definition) => definition.key === MANAGE);
        const opening = openingPermissions(USE);
        if (manage?.implies?.includes(USE)) {
            expect(opening).toContain(MANAGE);
            for (const key of manageChildren) expect(opening, key).toContain(key);
        }
    });

    it("returns a built-in or unknown permission alone", () => {
        expect(openingPermissions("drive.read")).toEqual(["drive.read"]);
        expect(openingPermissions("nobody.use")).toEqual(["nobody.use"]);
    });
});
