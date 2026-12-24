/**
 * The parts of the two TV remote protocols a full remote needs: text into a
 * focused field, and which Roku keys a box without a screen lacks.
 */

import { describe, expect, it } from "vitest";
import { TV_KEYS } from "@polaris-app/places/src/lib/tv-kinds";
import {
    decode,
    enc,
    firstBytes,
    firstString,
    firstUint,
    splitDelimited
} from "@/lib/cast/protobuf";
import { ANDROID_KEYS, readRemoteEvent, remoteMessage } from "@/lib/cast/android-tv";
import { parseDeviceInfo, ROKU_KEYS, ROKU_TV_ONLY } from "@/lib/cast/roku";

const body = (framed: Buffer): Uint8Array => splitDelimited(framed).messages[0]!;

describe("android tv text", () => {
    it("builds a batch edit with the field's counters", () => {
        const batch = decode(firstBytes(decode(body(remoteMessage.text("hola", 3, 5))), 21)!);
        expect(firstUint(batch, 1)).toBe(3);
        expect(firstUint(batch, 2)).toBe(5);
        const edit = decode(firstBytes(batch, 3)!);
        expect(firstUint(edit, 1)).toBe(1);
        const value = decode(firstBytes(edit, 2)!);
        expect(firstUint(value, 2)).toBe(4);
        expect(firstString(value, 3)).toBe("hola");
    });

    it("reads the counters the TV reports", () => {
        const inject = Buffer.from(
            enc.message(20, [
                ...enc.message(1, [...enc.uint(1, 7), ...enc.string(12, "com.app")]),
                ...enc.message(2, enc.uint(1, 9))
            ])
        );
        expect(readRemoteEvent(inject)).toEqual({
            type: "app",
            app: "com.app",
            imeCounter: 7,
            fieldCounter: 9
        });
        const show = Buffer.from(enc.message(22, enc.message(2, enc.uint(1, 4))));
        expect(readRemoteEvent(show)).toEqual({ type: "ime", imeCounter: null, fieldCounter: 4 });
    });
});

describe("the key maps", () => {
    it("send only keys the remote knows", () => {
        const known = new Set<string>(TV_KEYS);
        for (const key of [...Object.keys(ANDROID_KEYS), ...Object.keys(ROKU_KEYS)]) {
            if (!key.startsWith("power_")) expect(known.has(key), key).toBe(true);
        }
    });

    it("give every remote key to at least one make", () => {
        for (const key of TV_KEYS) expect(key in ANDROID_KEYS || key in ROKU_KEYS, key).toBe(true);
    });

    it("know what only a Roku TV has", () => {
        for (const key of ROKU_TV_ONLY) expect(key in ROKU_KEYS, key).toBe(true);
        expect(
            parseDeviceInfo(
                "<device-info><supports-find-remote>true</supports-find-remote></device-info>"
            )?.findRemote
        ).toBe(true);
    });
});
