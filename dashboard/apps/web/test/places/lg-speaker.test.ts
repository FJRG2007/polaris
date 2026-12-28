import { createCipheriv } from "node:crypto";
import { createServer, type Server } from "node:net";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const tvControl = vi.hoisted(() => ({
    speakerFound: vi.fn(),
    castRead: vi.fn(),
    castSet: vi.fn()
}));
vi.mock("@polaris/app-host", () => ({ host: { tvControl } }));
// The fake speaker listens on the loopback, which the guard refuses for real.
vi.mock("../../../places/src/lib/integrations/lan-address", () => ({
    forbiddenAddress: () => false,
    forbiddenError: () => new Error("forbidden"),
    guardedLookup: undefined
}));

import {
    encodeLgFrame,
    lgExchange,
    readLgFrames,
    type LgMessage
} from "../../../places/src/lib/integrations/lg-speaker";
import {
    lgChange,
    lgSnapshot,
    lgSpeakerDriver,
    powerTook
} from "../../../places/src/lib/drivers/lg-speaker";

/** A frame as python-temescal's `encrypt_packet` builds one: its key and IV,
 *  PKCS#7 padding by hand, `0x10 00 00 00 <length>`. */
function temescalFrame(payload: string): Buffer {
    const pad = 16 - (payload.length % 16);
    const cipher = createCipheriv(
        "aes-256-cbc",
        Buffer.from("T^&*J%^7tr~4^%^&I(o%^!jIJ__+a0 k"),
        Buffer.from("'%^Ur7gy$~t+f)%@")
    );
    cipher.setAutoPadding(false);
    const body = cipher.update(payload + String.fromCharCode(pad).repeat(pad));
    return Buffer.concat([Buffer.from([0x10, 0, 0, 0, body.length]), body]);
}

const ANSWERS: Record<string, Record<string, unknown>> = {
    SPK_LIST_VIEW_INFO: {
        i_vol: 12,
        i_vol_max: 40,
        b_mute: false,
        b_powerstatus: true,
        s_user_name: "Living room"
    },
    FUNC_VIEW_INFO: { i_curr_func: 0, ai_func_list: [0, 1, 15] },
    EQ_VIEW_INFO: { i_curr_eq: 19, ai_eq_list: [0, 7, 19, 31] },
    SETTING_VIEW_INFO: {},
    PRODUCT_INFO: { s_model_name: "H7" }
};

let server: Server | null = null;
const sent: LgMessage[] = [];

/** A speaker on the loopback, answering each message by name in two halves. */
async function speaker(): Promise<number> {
    server = createServer((socket) => {
        socket.on("data", (chunk) => {
            for (const message of readLgFrames(chunk).messages) {
                sent.push(message);
                const frame = encodeLgFrame({ msg: message.msg, data: ANSWERS[message.msg] });
                socket.write(frame.subarray(0, 7));
                socket.write(frame.subarray(7));
            }
        });
    });
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    return (server.address() as { port: number }).port;
}

beforeEach(() => {
    sent.length = 0;
    vi.resetAllMocks();
});
afterEach(() => {
    server?.close();
    server = null;
});

describe("the LG speaker protocol", () => {
    it("frames a command byte for byte as temescal does", () => {
        const message: LgMessage = { cmd: "get", msg: "SPK_LIST_VIEW_INFO" };
        expect(encodeLgFrame(message)).toEqual(temescalFrame(JSON.stringify(message)));
    });

    it("reads whole frames, keeps a partial one and skips what it cannot read", () => {
        const frame = temescalFrame('{"msg": "EQ_VIEW_INFO", "data": {"i_curr_eq": 1}}');
        const junk = Buffer.concat([Buffer.from([0x10, 0, 0, 0, 16]), Buffer.alloc(16, 1)]);
        const read = readLgFrames(Buffer.concat([junk, frame, frame.subarray(0, 9)]));
        expect(read.messages).toEqual([{ msg: "EQ_VIEW_INFO", data: { i_curr_eq: 1 } }]);
        expect(read.rest).toEqual(frame.subarray(0, 9));
    });

    it("collects the answers over one connection", async () => {
        const port = await speaker();
        const answers = await lgExchange(
            "127.0.0.1",
            Object.keys(ANSWERS).map((msg) => ({ cmd: "get", msg })),
            "SPK_LIST_VIEW_INFO",
            port
        );
        const device = lgSnapshot(answers);
        expect(device).toMatchObject({
            kind: "speaker",
            name: "Living room",
            model: "H7",
            state: "on"
        });
        const values = Object.fromEntries(
            device.profile!.properties.map((entry) => [entry.id, entry.value])
        );
        expect(values).toEqual({
            power: "POWER_ON",
            volume: 12,
            muted: false,
            source: "INPUT_WIFI",
            sound_mode: "MODE_AI_SOUND_PRO"
        });
        // A mode no table names stays selectable by its number.
        expect(device.profile!.properties.at(-1)!.choices).toContain("MODE_31");
    });
});

describe("the LG speaker driver", () => {
    it("turns a change into temescal's set messages", () => {
        expect(lgChange("volume", 7)).toEqual({
            cmd: "set",
            msg: "SPK_LIST_VIEW_INFO",
            data: { i_vol: 7 }
        });
        expect(lgChange("source", "INPUT_BLUETOOTH")?.data).toEqual({ i_curr_func: 1 });
        expect(lgChange("sound_mode", "MODE_31")?.data).toEqual({ i_curr_eq: 31 });
        expect(lgChange("power", "POWER_OFF")?.data).toEqual({ b_powerkey: false });
        expect(lgChange("volume", "loud")).toBeNull();
    });

    it("takes a power change as done only once the speaker reports it", () => {
        const said = (power: unknown) => new Map([["SPK_LIST_VIEW_INFO", { b_powerstatus: power }]]);
        expect(powerTook(said(false), false)).toBe(true);
        expect(powerTook(said(true), false)).toBe(false);
        expect(powerTook(said(true), true)).toBe(true);
        expect(powerTook(said(undefined), false)).toBe(true);
        expect(powerTook(new Map(), false)).toBe(true);
    });

    it("offers no power where the speaker reports none", () => {
        const device = lgSnapshot(new Map([["SPK_LIST_VIEW_INFO", { i_vol: 3 }]]));
        expect(device.state).toBe("unknown");
        expect(device.profile!.power).toBeNull();
        expect(device.profile!.properties.map((entry) => entry.id)).toEqual(["volume"]);
    });

    it("falls back to Cast where nothing listens on 9741", async () => {
        tvControl.castRead.mockResolvedValue({
            name: "Kitchen",
            model: "M5",
            volume: 30,
            muted: false,
            playing: true
        });
        // Nothing listens on this address's speaker port.
        const credentials = { host: "127.0.0.1" };
        const [device] = await lgSpeakerDriver.list(credentials);
        expect(device).toMatchObject({ kind: "speaker", name: "Kitchen", model: "M5" });
        await lgSpeakerDriver.act(
            credentials,
            { externalId: "speaker", kind: "speaker" },
            "set-option",
            { action: "set-option", setting: "profile", property: "playback", value: "PAUSE" }
        );
        expect(tvControl.castSet).toHaveBeenCalledWith("127.0.0.1", { playback: "pause" });
        await expect(
            lgSpeakerDriver.act(credentials, { externalId: "speaker", kind: "speaker" }, "turn-off")
        ).rejects.toThrow("cannot be switched on or off");
    });

    it("offers what the dashboard's scan found, and nothing on an older one", async () => {
        tvControl.speakerFound.mockResolvedValue([
            { address: "192.168.1.60", name: "Living room", model: "H7" }
        ]);
        await expect(lgSpeakerDriver.discover!()).resolves.toEqual([
            { address: "192.168.1.60", name: "Living room", model: "H7", mac: null }
        ]);
        tvControl.speakerFound.mockResolvedValue(undefined);
        await expect(lgSpeakerDriver.discover!()).resolves.toEqual([]);
    });
});
