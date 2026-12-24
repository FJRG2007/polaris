import { resolve } from "node:path";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
    OWN_VOLUME_PARTS,
    classifyVolume,
    ownVolumeKey,
    type VolumeOwnershipInput
} from "@/lib/deploy/volume-ownership";

const base: VolumeOwnershipInput = {
    name: "something",
    project: null,
    declaredKey: null,
    holderProjects: [],
    appKnown: false,
    databaseKnown: false,
    leftByRemovedApp: false
};

describe("whose a volume is", () => {
    it("reads Polaris's own volume the same with or without compose labels", () => {
        const labelled = classifyVolume({
            ...base,
            name: "polaris_polaris-postgres",
            project: "polaris",
            declaredKey: "polaris-postgres"
        });
        const bare = classifyVolume({ ...base, name: "polaris-postgres" });
        const prefixedNoLabels = classifyVolume({ ...base, name: "polaris_polaris-postgres" });
        expect(labelled).toEqual({ kind: "polaris", part: "database" });
        expect(bare).toEqual(labelled);
        expect(prefixedNoLabels).toEqual(labelled);
    });

    it("counts the tunnels' projects as Polaris, exactly", () => {
        expect(classifyVolume({ ...base, project: "polaris-tunnel" }).kind).toBe("polaris");
        // An app's project is `polaris-<hash>`: never a prefix match.
        expect(classifyVolume({ ...base, project: "polaris-dad2fc8a", appKnown: true }).kind).toBe(
            "app"
        );
        expect(classifyVolume({ ...base, project: "polaris-dad2fc8a" }).kind).toBe("unknown");
    });

    it("falls back to being held by a Polaris container, after apps and databases", () => {
        expect(classifyVolume({ ...base, holderProjects: ["polaris"] })).toEqual({
            kind: "polaris",
            part: "other"
        });
        expect(classifyVolume({ ...base, holderProjects: ["polaris"], appKnown: true }).kind).toBe(
            "app"
        );
        expect(
            classifyVolume({ ...base, holderProjects: ["polaris"], databaseKnown: true }).kind
        ).toBe("database");
        expect(classifyVolume({ ...base, holderProjects: ["other", null] }).kind).toBe("unknown");
    });

    it("keeps leftovers of a removed app and unknown volumes apart", () => {
        expect(classifyVolume({ ...base, leftByRemovedApp: true }).kind).toBe("removedApp");
        expect(classifyVolume(base)).toEqual({ kind: "unknown", part: null });
    });

    it("does not read a look-alike name as Polaris's", () => {
        expect(ownVolumeKey("polaris-postgres-old", null)).toBeNull();
        expect(ownVolumeKey("my_polaris-data", null)).toBeNull();
        expect(ownVolumeKey("constructor", null)).toBeNull();
        expect(classifyVolume({ ...base, name: "myproject_polaris-data" }).kind).toBe("unknown");
    });

    it("knows every named volume the stack declares", () => {
        const file = readFileSync(
            resolve(import.meta.dirname, "../../../../docker/docker-compose.yml"),
            "utf8"
        );
        const block = file.split(/^volumes:\s*$/m).pop() ?? "";
        const declared = [...block.matchAll(/^ {2}([a-z0-9][a-z0-9_-]*):\s*$/gm)].map(
            (match) => match[1] as string
        );
        expect(declared.length).toBeGreaterThan(5);
        expect(declared.filter((key) => !(key in OWN_VOLUME_PARTS))).toEqual([]);
    });
});
