/**
 * What the Places tools name on an approval card: only devices the person
 * behind the call sees, whatever id it was handed.
 */

import { describe, expect, it, vi } from "vitest";

const SEEN = "11111111-1111-4111-8111-111111111111";
const HIDDEN = "22222222-2222-4222-8222-222222222222";

vi.mock("@polaris/app-host", () => {
    const deep: unknown = new Proxy(function () {}, {
        get: (_target, key) => (key === "then" ? undefined : deep),
        apply: () => deep,
        construct: () => deep as object
    });
    const mcp = {
        defineTool: (tool: unknown) => tool,
        actingUser: async () => ({ id: "user-1" }),
        McpRefusal: Error
    };
    return {
        host: new Proxy({}, { get: (_target, key) => (key === "mcp" ? mcp : deep) }),
        provideAppHost: () => {}
    };
});
vi.mock("@polaris-app/places/src/lib/access", () => ({
    homeInstall: async () => ({ id: "install-1" })
}));
vi.mock("@polaris-app/places/src/lib/devices", async (original) => ({
    ...(await original<object>()),
    getDevices: async () => [
        { id: SEEN, name: "Hall lamp" },
        { id: HIDDEN, name: "Neighbor lock" }
    ],
    listDevices: async () => [{ id: SEEN }, { id: HIDDEN }]
}));
vi.mock("@polaris-app/places/src/lib/sharing", async (original) => ({
    ...(await original<object>()),
    placesReach: async () => ({
        everything: false,
        devices: new Map([[SEEN, "place-1"]]),
        cameras: new Map()
    }),
    onlyReachable: (things: { id: string }[], allowed: Map<string, string> | true) =>
        allowed === true ? things : things.filter((thing) => allowed.has(thing.id))
}));
vi.mock("@polaris-app/places/src/lib/light-groups", async (original) => ({
    ...(await original<object>()),
    findLightGroup: async () => ({ id: "group-1", name: "Their lights", memberIds: [HIDDEN] })
}));

const { placesMcpTools } = await import("@polaris-app/places/src/lib/mcp-tools");

async function target(name: string, input: unknown) {
    const tool = placesMcpTools().find((entry) => entry.name === name)!;
    return tool.target!(input as never, { userId: "user-1" } as never);
}

describe("Places tool targets", () => {
    it("names only the devices this person sees", async () => {
        const named = await target("places_devices_switch", {
            deviceIds: [SEEN, HIDDEN],
            action: "turn-off"
        });
        expect(named?.name).toBe("Hall lamp");
    });

    it("names no light group none of whose lights they see", async () => {
        expect(
            await target("places_light_group_control", { group: "group-1", action: "turn-off" })
        ).toBeNull();
    });
});
