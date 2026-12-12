/**
 * The LG Wi-Fi speaker protocol against frames produced outside Polaris
 * (`fixtures/lg-speaker-vectors.json`): every request Polaris sends is the
 * same bytes the reference framing sends, and every reply it is handed reads
 * back to the same state. No real unit has been on the other end of this.
 */

import { describe, expect, it } from "vitest";
import vectors from "./fixtures/lg-speaker-vectors.json";
import * as protocol from "@polaris-app/places/src/lib/integrations/lg-speaker-protocol";

const hex = (value: string) => Buffer.from(value, "hex");

const REQUESTS: readonly protocol.LgRequest[] = [
    protocol.getRequest("SPK_LIST_VIEW_INFO"),
    protocol.getRequest("FUNC_VIEW_INFO"),
    protocol.getRequest("EQ_VIEW_INFO"),
    protocol.getRequest("PRODUCT_INFO"),
    protocol.volumeRequest(12),
    protocol.muteRequest(true),
    protocol.powerRequest(false),
    protocol.inputRequest(6),
    protocol.soundRequest(15)
];

/** Every reply frame, joined, as one stream. */
function replyStream(): Buffer {
    return Buffer.concat(vectors.replies.map((reply) => hex(reply.frame)));
}

function readAll(reader: protocol.FrameReader, stream: Buffer, chunk: number) {
    const out: protocol.FrameOutcome[] = [];
    for (let at = 0; at < stream.length; at += chunk)
        out.push(...reader.push(stream.subarray(at, at + chunk)));
    return out;
}

describe("the shared key", () => {
    it("is the one the vectors were made with", () => {
        expect(protocol.LG_SPEAKER_KEY.toString("latin1")).toBe(vectors.key);
        expect(protocol.LG_SPEAKER_IV.toString("latin1")).toBe(vectors.iv);
        expect(protocol.LG_SPEAKER_KEY).toHaveLength(32);
        expect(protocol.LG_SPEAKER_IV).toHaveLength(16);
    });
});

describe("requests", () => {
    it.each(REQUESTS.map((request, index) => [index, request] as const))(
        "request %i is written as the reference writes it",
        (index, request) => {
            const vector = vectors.requests[index]!;
            expect(protocol.speakerJson(request)).toBe(vector.json);
            expect(protocol.encodeFrame(request).toString("hex")).toBe(vector.frame);
        }
    );

    it("escapes everything past ASCII, so the padding counts bytes", () => {
        expect(protocol.speakerJson({ s_user_name: "Salón" })).toBe(
            '{"s_user_name": "Sal\\u00f3n"}'
        );
        expect(protocol.speakerJson({ a: [1, true] })).toBe('{"a": [1, true]}');
    });

    it("writes the length as four bytes, big-endian", () => {
        const frame = protocol.encodeFrame(protocol.getRequest("SPK_LIST_VIEW_INFO"));
        expect(frame[0]).toBe(0x10);
        expect(frame.readUInt32BE(1)).toBe(frame.length - 5);
    });
});

describe("replies", () => {
    it("reads every reply whatever way the stream splits it", () => {
        for (const chunk of [1, 3, 7, 64, 4096]) {
            const outcomes = readAll(new protocol.FrameReader(), replyStream(), chunk);
            expect(outcomes).toEqual(
                vectors.replies.map((reply) => ({ json: JSON.parse(reply.json) }))
            );
        }
    });

    it("skips bytes before a frame mark", () => {
        const stream = Buffer.concat([Buffer.from([0x00, 0xff, 0x42]), replyStream()]);
        expect(new protocol.FrameReader().push(stream)).toHaveLength(vectors.replies.length);
    });

    it("folds the replies into the unit's state", () => {
        let state = protocol.EMPTY_SPEAKER_STATE;
        for (const outcome of new protocol.FrameReader().push(replyStream())) {
            const message = "json" in outcome ? protocol.parseSpeakerMessage(outcome.json) : null;
            expect(message).not.toBeNull();
            state = protocol.mergeSpeakerState(state, message!);
        }
        expect(state).toEqual({
            id: "fixture-uuid-0001",
            name: "Fixture Soundbar",
            power: true,
            volume: 9,
            volumeMin: 0,
            volumeMax: 40,
            muted: false,
            input: 6,
            inputs: [0, 1, 4, 6, 7],
            sound: 15,
            sounds: [0, 6, 7, 8, 15, 19]
        });
    });

    it("calls a frame that does not decrypt garbled, and keeps reading", () => {
        const junk = Buffer.concat([
            Buffer.from([0x10, 0, 0, 0, 32]),
            Buffer.alloc(32, 7),
            hex(vectors.replies[0]!.frame)
        ]);
        const outcomes = new protocol.FrameReader().push(junk);
        expect(outcomes[0]).toEqual({ garbled: true });
        expect(outcomes[1]).toEqual({ json: JSON.parse(vectors.replies[0]!.json) });
    });

    it("calls a body that is not whole blocks garbled", () => {
        const odd = Buffer.concat([Buffer.from([0x10, 0, 0, 0, 5]), Buffer.alloc(5, 1)]);
        expect(new protocol.FrameReader().push(odd)).toEqual([{ garbled: true }]);
    });

    it("refuses a length no message has, rather than buffering it", () => {
        const huge = Buffer.from([0x10, 0x7f, 0xff, 0xff, 0xff]);
        expect(() => new protocol.FrameReader().push(huge)).toThrow();
    });

    it("drops a field of the wrong type and keeps the rest", () => {
        const message = protocol.parseSpeakerMessage({
            msg: "SPK_LIST_VIEW_INFO",
            data: { i_vol: "loud", b_mute: true, i_curr_func: -1, s_user_name: 4 }
        });
        expect(message).toEqual({
            msg: "SPK_LIST_VIEW_INFO",
            data: {
                i_vol: undefined,
                i_vol_min: undefined,
                i_vol_max: undefined,
                b_mute: true,
                i_curr_func: undefined,
                b_powerstatus: undefined,
                s_user_name: undefined
            }
        });
    });

    it("reads anything without the envelope as nothing", () => {
        expect(protocol.parseSpeakerMessage([1, 2])).toBeNull();
        expect(protocol.parseSpeakerMessage({ data: {} })).toBeNull();
        expect(protocol.parseSpeakerMessage({ msg: "UPDATE_VIEW_INFO" })).toEqual({ msg: "other" });
    });
});

describe("words", () => {
    it("names inputs and modes, and keeps unknown numbers reachable", () => {
        expect(protocol.inputWord(6)).toBe("hdmi");
        expect(protocol.inputWord(20)).toBe("earc");
        expect(protocol.inputWord(23)).toBe("input-23");
        expect(protocol.inputIndex("input-23")).toBe(23);
        expect(protocol.inputIndex("arc")).toBe(7);
        expect(protocol.inputIndex("nothing")).toBeNull();
        expect(protocol.inputIndex("input-999")).toBeNull();
        expect(protocol.soundWord(15)).toBe("atmos");
        expect(protocol.soundWord(40)).toBe("mode-40");
        expect(protocol.soundIndex("mode-40")).toBe(40);
    });
});
