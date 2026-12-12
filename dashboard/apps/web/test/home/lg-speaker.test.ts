/**
 * The LG speaker driver against a simulated unit: a replaced socket that
 * decrypts what Polaris sends with the protocol's framing and answers the way
 * the reference implementation reads a unit's answers. No real soundbar has
 * been on the other end of this.
 */

import { createCipheriv } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { lgSpeakerDriver, speakerRequest } from "@polaris-app/places/src/lib/drivers/lg-speaker";
import { DriverError } from "@polaris-app/places/src/lib/drivers/contract";
import * as link from "@polaris-app/places/src/lib/integrations/lg-speaker-link";
import * as protocol from "@polaris-app/places/src/lib/integrations/lg-speaker-protocol";

const open = new Set<string>();
vi.mock("@polaris-app/places/src/lib/integrations/lan-unit", async (original) => ({
    ...(await original<object>()),
    subnetTargets: async () => ["192.168.1.50", "192.168.1.60", "192.168.1.70"]
}));
vi.mock("@polaris-app/places/src/lib/discovery", async (original) => ({
    ...(await original<object>()),
    portOpen: async (address: string) => open.has(address)
}));
vi.mock("@polaris-app/places/src/lib/integrations/mac-locate", async (original) => ({
    ...(await original<object>()),
    macsAt: async () => new Map([["192.168.1.50", "AA:BB:CC:DD:EE:01"]])
}));

const ADDRESS = "192.168.1.50";
const CREDENTIALS = { host: ADDRESS, unit: "fixture-uuid-0001" };

interface Unit {
    power: boolean;
    volume: number;
    muted: boolean;
    input: number;
    sound: number;
    /** Never answers anything: something else on the port. */
    silent?: boolean;
}

let units: Map<string, Unit>;
let sent: { address: string; json: unknown }[];
let connects: number;
let pushTo: Map<string, (data: Record<string, unknown>) => void>;

function frameOf(json: unknown): Buffer {
    const plain = Buffer.from(JSON.stringify(json), "utf8");
    const cipher = createCipheriv("aes-256-cbc", protocol.LG_SPEAKER_KEY, protocol.LG_SPEAKER_IV);
    const body = Buffer.concat([cipher.update(plain), cipher.final()]);
    const header = Buffer.alloc(5);
    header[0] = 0x10;
    header.writeUInt32BE(body.length, 1);
    return Buffer.concat([header, body]);
}

function reply(unit: Unit, msg: string): Record<string, unknown> {
    switch (msg) {
        case "SPK_LIST_VIEW_INFO":
            return {
                msg,
                data: {
                    i_vol: unit.volume,
                    i_vol_min: 0,
                    i_vol_max: 40,
                    b_mute: unit.muted,
                    i_curr_func: unit.input,
                    b_powerstatus: unit.power,
                    s_user_name: "Living room"
                }
            };
        case "FUNC_VIEW_INFO":
            return { msg, data: { i_curr_func: unit.input, ai_func_list: [0, 1, 6, 7] } };
        case "EQ_VIEW_INFO":
            return { msg, data: { i_curr_eq: unit.sound, ai_eq_list: [0, 7, 15] } };
        default:
            return { msg, data: { s_uuid: "fixture-uuid-0001" } };
    }
}

const fakeTransport: link.SpeakerTransport = {
    async connect(address, port, _timeout, events) {
        expect(port).toBe(9741);
        const unit = units.get(address);
        if (!unit) throw new Error("ECONNREFUSED");
        connects += 1;
        const reader = new protocol.FrameReader();
        const answer = (json: unknown) => setTimeout(() => events.data(frameOf(json)), 1);
        pushTo.set(address, (data) => answer(data));
        return {
            write(data) {
                for (const outcome of reader.push(data)) {
                    if (!("json" in outcome)) throw new Error("garbled request");
                    const request = outcome.json as {
                        cmd: string;
                        msg: string;
                        data?: Record<string, unknown>;
                    };
                    sent.push({ address, json: request });
                    if (unit.silent) continue;
                    if (request.cmd === "set") {
                        const data = request.data ?? {};
                        if ("i_vol" in data) unit.volume = Number(data.i_vol);
                        if ("b_mute" in data) unit.muted = data.b_mute === true;
                        if ("b_powerkey" in data) unit.power = data.b_powerkey === true;
                        if ("i_curr_func" in data) unit.input = Number(data.i_curr_func);
                        if ("i_curr_eq" in data) unit.sound = Number(data.i_curr_eq);
                        continue;
                    }
                    answer(reply(unit, request.msg));
                }
            },
            close() {
                pushTo.delete(address);
                setTimeout(() => events.closed(), 0);
            }
        };
    }
};

beforeEach(() => {
    units = new Map([[ADDRESS, { power: true, volume: 9, muted: false, input: 6, sound: 15 }]]);
    sent = [];
    connects = 0;
    pushTo = new Map();
    open.clear();
    link.setSpeakerTransport(fakeTransport);
});

afterEach(() => {
    link.setSpeakerTransport();
});

const sets = () =>
    sent
        .filter((entry) => (entry.json as { cmd: string }).cmd === "set")
        .map((entry) => entry.json);

describe("verify and list", () => {
    it("keeps the unit's own id, and reads it as a speaker", async () => {
        const stored = await lgSpeakerDriver.verify({ host: ADDRESS });
        expect(stored).toEqual({ host: ADDRESS, unit: "fixture-uuid-0001" });
        const [row] = await lgSpeakerDriver.list(CREDENTIALS);
        expect(row).toMatchObject({
            externalId: "fixture-uuid-0001",
            kind: "speaker",
            name: "Living room",
            state: "on",
            online: true,
            speaker: {
                volume: 9,
                min: 0,
                max: 40,
                muted: false,
                input: "hdmi",
                inputs: ["wifi", "bluetooth", "hdmi", "arc"],
                sound: "atmos",
                sounds: ["standard", "cinema", "atmos"]
            }
        });
    });

    it("reads a unit in standby as off", async () => {
        units.get(ADDRESS)!.power = false;
        const [row] = await lgSpeakerDriver.list(CREDENTIALS);
        expect(row!.state).toBe("off");
    });

    it("shares one connection between a read and a press", async () => {
        await lgSpeakerDriver.list(CREDENTIALS);
        await lgSpeakerDriver.act(CREDENTIALS, { externalId: "x", kind: "speaker" }, "turn-off");
        expect(connects).toBe(1);
    });

    it("says a unit that is not there did not answer", async () => {
        await expect(lgSpeakerDriver.list({ host: "192.168.1.99" })).rejects.toMatchObject({
            kind: "unreachable",
            message: expect.stringContaining("The speaker at 192.168.1.99 did not answer")
        });
    });

    it("says something that never answers is not an LG speaker", async () => {
        units.set("192.168.1.61", {
            power: true,
            volume: 0,
            muted: false,
            input: 0,
            sound: 0,
            silent: true
        });
        const caught = await lgSpeakerDriver
            .verify({ host: "192.168.1.61" })
            .catch((error) => error);
        expect(caught).toBeInstanceOf(DriverError);
        expect(caught.kind).toBe("refused");
        expect(caught.message).toContain("did not answer as an LG speaker");
    }, 10_000);

    it("refuses an address no speaker is ever at", async () => {
        await expect(lgSpeakerDriver.list({ host: "127.0.0.1" })).rejects.toBeInstanceOf(
            DriverError
        );
        expect(connects).toBe(0);
    });
});

describe("act", () => {
    const device = { externalId: "fixture-uuid-0001", kind: "speaker" };

    it("sends power, volume, mute, input and sound mode as the protocol writes them", async () => {
        await lgSpeakerDriver.act(CREDENTIALS, device, "turn-off");
        await lgSpeakerDriver.act(CREDENTIALS, device, "set-volume", {
            action: "set-volume",
            volume: 20
        });
        await lgSpeakerDriver.act(CREDENTIALS, device, "set-mute", {
            action: "set-mute",
            on: true
        });
        await lgSpeakerDriver.act(CREDENTIALS, device, "set-input", {
            action: "set-input",
            input: "arc"
        });
        await lgSpeakerDriver.act(CREDENTIALS, device, "set-sound", {
            action: "set-sound",
            sound: "cinema"
        });
        expect(sets()).toEqual([
            { cmd: "set", data: { b_powerkey: false }, msg: "SPK_LIST_VIEW_INFO" },
            { cmd: "set", data: { i_vol: 20 }, msg: "SPK_LIST_VIEW_INFO" },
            { cmd: "set", data: { b_mute: true }, msg: "SPK_LIST_VIEW_INFO" },
            { cmd: "set", data: { i_curr_func: 7 }, msg: "FUNC_VIEW_INFO" },
            { cmd: "set", data: { i_curr_eq: 7 }, msg: "EQ_VIEW_INFO" }
        ]);
        const [row] = await lgSpeakerDriver.list(CREDENTIALS);
        expect(row).toMatchObject({
            state: "off",
            speaker: { volume: 20, muted: true, input: "arc", sound: "cinema" }
        });
    });

    it("refuses what the unit does not have before anything is sent", async () => {
        await expect(
            lgSpeakerDriver.act(CREDENTIALS, device, "set-volume", {
                action: "set-volume",
                volume: 41
            })
        ).rejects.toMatchObject({ message: "That volume is not one this speaker accepts" });
        await expect(
            lgSpeakerDriver.act(CREDENTIALS, device, "set-input", {
                action: "set-input",
                input: "usb"
            })
        ).rejects.toMatchObject({ message: "That input is not one this speaker has" });
        await expect(
            lgSpeakerDriver.act(CREDENTIALS, device, "set-mode", {
                action: "set-mode",
                mode: "cool"
            })
        ).rejects.toMatchObject({ message: "A speaker cannot do that." });
        expect(sets()).toEqual([]);
    });

    it("builds a request for an input this build has no name for", () => {
        const state = { ...protocol.EMPTY_SPEAKER_STATE, input: 23, inputs: [6, 23] };
        expect(
            speakerRequest(state, "set-input", { action: "set-input", input: "input-23" })
        ).toEqual(protocol.inputRequest(23));
    });
});

describe("listen", () => {
    it("hears the unit change without being asked, until told to stop", async () => {
        const changed = vi.fn();
        const controller = new AbortController();
        const listening = lgSpeakerDriver.listen!(CREDENTIALS, changed, controller.signal);
        await vi.waitFor(() => expect(pushTo.has(ADDRESS)).toBe(true));
        await vi.waitFor(() => expect(sent.length).toBeGreaterThanOrEqual(4));
        changed.mockClear();
        pushTo.get(ADDRESS)!({ msg: "SPK_LIST_VIEW_INFO", data: { i_vol: 30 } });
        await vi.waitFor(() => expect(changed).toHaveBeenCalledWith([]));
        controller.abort();
        await expect(listening).resolves.toBeUndefined();
    });

    it("ends when the unit closes the connection, for the caller to open again", async () => {
        const controller = new AbortController();
        const listening = lgSpeakerDriver.listen!(CREDENTIALS, () => undefined, controller.signal);
        await vi.waitFor(() => expect(sent.length).toBeGreaterThanOrEqual(4));
        link.dropSpeakers();
        await expect(listening).resolves.toBeUndefined();
    });
});

describe("discover", () => {
    it("lists the units that answer, and says which only opened the port", async () => {
        open.add("192.168.1.50");
        open.add("192.168.1.60");
        units.set("192.168.1.60", {
            power: true,
            volume: 0,
            muted: false,
            input: 0,
            sound: 0,
            silent: true
        });
        const found = await lgSpeakerDriver.discover!();
        expect(found).toEqual([
            { name: "Living room", model: "", mac: "AA:BB:CC:DD:EE:01", address: "192.168.1.50" },
            { name: "", model: "", mac: null, address: "192.168.1.60", silent: true }
        ]);
    }, 10_000);
});
