/**
 * The Manage window's plugin rows, from the snapshot the main process answers.
 */

import { describe, expect, it } from "vitest";
import { readPlugins } from "@/renderer/manage-view";

const manifest = {
    name: "Mixer",
    summary: "Knobs for app volumes.",
    permissions: ["usb"],
    requires: { "win32-x64": [{ key: "driver", label: { "en-US": "Install its driver" } }] }
};

describe("plugin rows", () => {
    it("lists installed ones first, then what this computer can install, with what each asks", () => {
        const rows = readPlugins({
            platform: "win32-x64",
            installing: {},
            installed: [{ id: "mixer", version: "1.0.0", enabled: false, manifest, update: null, run: { state: "disabled" } }],
            catalog: {
                plugins: [
                    { ...manifest, id: "mixer", version: "1.0.0", packages: { "win32-x64": {} } },
                    { ...manifest, id: "deck", name: "Deck", version: "2.0.0", packages: { "win32-x64": {} } },
                    { ...manifest, id: "mac-only", version: "1.0.0", packages: { "darwin-arm64": {} } }
                ]
            }
        });
        expect(rows?.map((row) => [row.id, row.installed, row.status])).toEqual([
            ["mixer", true, "disabled"],
            ["deck", false, "Not installed"]
        ]);
        expect(rows?.[1]?.permissions).toEqual(["usb"]);
        expect(rows?.[1]?.requires).toEqual(["driver"]);
        expect(rows?.[1]?.asks).toEqual(["talk to the USB devices it supports", "Install its driver"]);
    });

    it("says there is no snapshot rather than showing an empty list", () => {
        expect(readPlugins(null)).toBeNull();
    });
});
