/**
 * Grouping the rows of Account > Sessions under the computer they run on: by a
 * device key or the device on record, which are proof - never by a reported
 * computer name, the browser that approved an extension, or an address, which
 * only look alike.
 */

import { describe, expect, it } from "vitest";
import {
    DEVICE_GROUP_KEY_PATTERN,
    deviceMembers,
    groupByDevice,
    type DeviceRowLists
} from "@/lib/device-sessions/device-groups";

const KEY = "a".repeat(64);
const OTHER_KEY = "b".repeat(64);

function session(id: string, extra: Partial<DeviceRowLists["sessions"][number]> = {}) {
    return {
        id,
        deviceKey: null,
        deviceName: null,
        os: "Windows 11",
        browser: "Brave 158",
        lastSeenAt: "2026-11-22T10:00:00.000Z",
        current: false,
        ...extra
    };
}

function app(
    id: string,
    extra: Partial<NonNullable<DeviceRowLists["deviceSessions"]>[number]> = {}
) {
    return {
        id,
        deviceKey: null,
        hostname: null,
        os: "Windows",
        lastUsedAt: null,
        createdAt: "2026-11-01T10:00:00.000Z",
        ...extra
    };
}

function extension(
    id: string,
    extra: Partial<NonNullable<DeviceRowLists["extensions"]>[number]> = {}
) {
    return {
        id,
        os: "Windows",
        browser: "Brave",
        lastSeenAt: "2026-11-22T11:00:00.000Z",
        approvedBySessionId: null,
        ...extra
    };
}

describe("groupByDevice", () => {
    it("never joins an old terminal or deck to the desktop app by its name alone", () => {
        const groups = groupByDevice(
            deviceMembers({
                sessions: [
                    session("desktop", { deviceKey: KEY, deviceName: "DRAGON", browser: "Polaris" })
                ],
                deviceSessions: [
                    app("cli", { hostname: "DRAGON", lastUsedAt: "2026-11-08T10:00:00.000Z" }),
                    app("deck", { hostname: "dragon", os: "Windows 10" })
                ]
            })
        );
        expect(groups).toHaveLength(1);
        expect(groups[0]).toMatchObject({
            key: KEY,
            name: "DRAGON",
            memberIds: ["desktop"],
            deviceKeys: [KEY],
            lastSeenAt: "2026-11-22T10:00:00.000Z"
        });
    });

    it("joins sessions the registry placed on one device, and nothing else", () => {
        const groups = groupByDevice(
            deviceMembers({
                sessions: [
                    session("tab-a", { deviceId: "device-1", current: true }),
                    session("tab-b", { deviceId: "device-1", host: "lan" } as never),
                    session("twin", { deviceId: "device-2" })
                ]
            })
        );
        expect(groups).toHaveLength(1);
        expect(groups[0]).toMatchObject({
            key: "row:tab-a",
            here: true,
            memberIds: ["tab-a", "tab-b"]
        });
    });

    it("joins rows that share a device key whatever they are named", () => {
        const groups = groupByDevice(
            deviceMembers({
                sessions: [session("desktop", { deviceKey: KEY, deviceName: "DRAGON" })],
                deviceSessions: [app("cli", { deviceKey: KEY, hostname: "renamed" })]
            })
        );
        expect(groups.map((group) => group.memberIds)).toEqual([["desktop", "cli"]]);
    });

    it("does not take the browser that approved an extension for the extension's own", () => {
        const groups = groupByDevice(
            deviceMembers({
                sessions: [session("brave", { current: true })],
                extensions: [extension("ext", { approvedBySessionId: "brave" })]
            })
        );
        expect(groups).toEqual([]);
    });

    it("hands back a key a press can name", () => {
        const groups = groupByDevice(
            deviceMembers({
                sessions: [session("a", { deviceId: "d" }), session("b", { deviceId: "d" })]
            })
        );
        expect(DEVICE_GROUP_KEY_PATTERN.test(groups[0]!.key)).toBe(true);
    });

    it("does not follow an approval made from another system or browser", () => {
        const fromPhone = groupByDevice(
            deviceMembers({
                sessions: [session("phone", { os: "Android 15", browser: "Chrome 140" })],
                extensions: [extension("ext", { approvedBySessionId: "phone" })]
            })
        );
        expect(fromPhone).toEqual([]);
        const otherBrowser = groupByDevice(
            deviceMembers({
                sessions: [session("edge", { browser: "Edge 140" })],
                extensions: [extension("ext", { approvedBySessionId: "edge" })]
            })
        );
        expect(otherBrowser).toEqual([]);
    });

    it("keeps two computers behind one address apart", () => {
        // The member shape has no address at all: two browsers on the same system
        // and the same network, with nothing else in common, stay on their own.
        const groups = groupByDevice(
            deviceMembers({
                sessions: [session("mine"), session("theirs")],
                deviceSessions: [
                    app("cli-a", { hostname: "DRAGON" }),
                    app("cli-b", { hostname: "WILLOW" })
                ]
            })
        );
        expect(groups).toEqual([]);
    });

    it("keeps the same name on different systems apart", () => {
        const groups = groupByDevice(
            deviceMembers({
                sessions: [],
                deviceSessions: [
                    app("win", { hostname: "studio", os: "Windows" }),
                    app("mac", { hostname: "studio", os: "macOS 15" })
                ]
            })
        );
        expect(groups).toEqual([]);
    });

    it("does not join on an unknown system", () => {
        const groups = groupByDevice(
            deviceMembers({
                sessions: [],
                deviceSessions: [
                    app("a", { hostname: "DRAGON", os: "Unknown OS" }),
                    app("b", { hostname: "DRAGON", os: "Unknown OS" })
                ]
            })
        );
        expect(groups).toEqual([]);
    });

    it("lists a lone keyed row as its device, as before, and leaves a lone unkeyed one alone", () => {
        const groups = groupByDevice(
            deviceMembers({
                sessions: [session("desktop", { deviceKey: KEY, deviceName: "DRAGON" })],
                deviceSessions: [app("cli", { hostname: "LAPTOP" })]
            })
        );
        expect(groups.map((group) => group.memberIds)).toEqual([["desktop"]]);
    });

    it("carries every key of a machine whose id changed, and says where the reader is", () => {
        const groups = groupByDevice(
            deviceMembers({
                sessions: [
                    // Proven one machine by the registry (the same browser mark in
                    // the desktop app's own window), not by the shared name.
                    session("desktop", {
                        deviceKey: KEY,
                        deviceName: "DRAGON",
                        deviceId: "d",
                        current: true
                    }),
                    session("desktop-old", {
                        deviceKey: OTHER_KEY,
                        deviceName: "DRAGON",
                        deviceId: "d"
                    })
                ]
            })
        );
        expect(groups).toHaveLength(1);
        expect(groups[0]!.deviceKeys).toEqual([KEY, OTHER_KEY]);
        expect(groups[0]!.here).toBe(true);
    });

    it("orders devices by their newest activity", () => {
        const groups = groupByDevice(
            deviceMembers({
                sessions: [
                    session("old", {
                        deviceKey: OTHER_KEY,
                        lastSeenAt: "2026-11-01T00:00:00.000Z"
                    }),
                    session("new", { deviceKey: KEY, lastSeenAt: "2026-11-20T00:00:00.000Z" })
                ]
            })
        );
        expect(groups.map((group) => group.key)).toEqual([KEY, OTHER_KEY]);
    });
});
describe("an extension paired with Polaris Desktop", () => {
    const lists: DeviceRowLists = {
        sessions: [
            {
                id: "desktop",
                deviceKey: KEY,
                deviceName: "DRAGON",
                os: "Windows 11",
                browser: "Polaris Desktop",
                lastSeenAt: "2026-11-23T10:00:00Z",
                current: false
            },
            {
                id: "brave",
                deviceKey: null,
                deviceName: null,
                os: "Windows 11",
                browser: "Brave",
                lastSeenAt: "2026-11-23T10:01:00Z",
                current: true
            }
        ],
        extensions: [
            {
                id: "ext",
                os: "Windows",
                browser: "Brave",
                lastSeenAt: "2026-11-23T10:00:30Z",
                approvedBySessionId: "brave",
                deviceKey: KEY
            }
        ]
    };

    it("joins the desktop's device; the browser that let it in only by its own proof", () => {
        const groups = groupByDevice(deviceMembers(lists));
        expect(groups).toHaveLength(1);
        expect(groups[0]!.key).toBe(KEY);
        expect(groups[0]!.name).toBe("DRAGON");
        expect(groups[0]!.here).toBe(false);
        expect([...groups[0]!.memberIds].sort()).toEqual(["desktop", "ext"]);
    });

    it("stays apart from the desktop while it is not paired", () => {
        const unpaired = {
            ...lists,
            extensions: lists.extensions!.map((row) => ({ ...row, deviceKey: null }))
        };
        const desktop = groupByDevice(deviceMembers(unpaired)).find((group) =>
            group.memberIds.includes("desktop")
        )!;
        expect(desktop.memberIds).not.toContain("ext");
        expect(desktop.memberIds).not.toContain("brave");
    });
});
