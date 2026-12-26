// @vitest-environment node
/** The helped screen's decoder: replaced when it fails, reported when it cannot work. */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createSupportPicture } from "../../../remote-desktops/src/screens/support-picture";

interface Callbacks {
    output(frame: { close(): void }): void;
    error(caught: Error): void;
}

class FakeDecoder {
    static made: FakeDecoder[] = [];
    static supported = true;
    static isConfigSupported = async () => ({ supported: FakeDecoder.supported });
    state: "unconfigured" | "configured" | "closed" = "unconfigured";
    decodeQueueSize = 0;
    decoded: string[] = [];

    constructor(readonly callbacks: Callbacks) {
        FakeDecoder.made.push(this);
    }

    configure() {
        this.state = "configured";
    }

    decode(chunk: { type: string }) {
        this.decoded.push(chunk.type);
    }

    close() {
        this.state = "closed";
    }

    /** The browser closes a decoder before it says why. */
    fail() {
        this.state = "closed";
        this.callbacks.error(new Error("fixture"));
    }
}

const chunk = (keyframe: boolean) => ({ keyframe, timestamp: 1, data: new Uint8Array(1) });

function picture() {
    const events = { draw: vi.fn(), needKeyframe: vi.fn(), undecodable: vi.fn() };
    return { ...events, picture: createSupportPicture(events) };
}

beforeEach(() => {
    FakeDecoder.made = [];
    FakeDecoder.supported = true;
    vi.stubGlobal("VideoDecoder", FakeDecoder);
    vi.stubGlobal(
        "EncodedVideoChunk",
        class {
            type: string;
            constructor(init: { type: string }) {
                this.type = init.type;
            }
        }
    );
});
afterEach(() => vi.unstubAllGlobals());

describe("the helped screen's picture", () => {
    it("replaces a failed decoder and goes on from a keyframe", () => {
        const h = picture();
        h.picture.format("avc1.42e01f");
        h.picture.chunk(chunk(true));
        FakeDecoder.made[0]!.fail();
        expect(FakeDecoder.made).toHaveLength(2);
        expect(h.needKeyframe).toHaveBeenCalledOnce();
        h.picture.chunk(chunk(false));
        h.picture.chunk(chunk(true));
        h.picture.chunk(chunk(false));
        expect(FakeDecoder.made[1]!.decoded).toEqual(["key", "delta"]);
        expect(h.undecodable).not.toHaveBeenCalledWith(true);
    });

    it("gives up after failing in a row, but not when pictures came between", () => {
        const h = picture();
        h.picture.format("avc1.42e01f");
        for (let round = 0; round < 5; round += 1) {
            const now = FakeDecoder.made.at(-1)!;
            now.callbacks.output({ close: vi.fn() });
            now.fail();
        }
        expect(h.draw).toHaveBeenCalledTimes(5);
        expect(h.undecodable).not.toHaveBeenCalledWith(true);
        FakeDecoder.made.at(-1)!.fail();
        FakeDecoder.made.at(-1)!.fail();
        expect(h.undecodable).toHaveBeenLastCalledWith(true);
        const made = FakeDecoder.made.length;
        h.picture.chunk(chunk(true));
        expect(FakeDecoder.made).toHaveLength(made);
    });

    it("says so when this browser lacks the codec, until another format works", async () => {
        const h = picture();
        FakeDecoder.supported = false;
        h.picture.format("avc1.42e01f");
        await vi.waitFor(() => expect(h.undecodable).toHaveBeenLastCalledWith(true));
        FakeDecoder.supported = true;
        h.picture.format("vp8");
        await Promise.resolve();
        expect(h.undecodable).toHaveBeenLastCalledWith(false);
    });

    it("drops deltas once it falls behind", () => {
        const h = picture();
        h.picture.format("vp8");
        h.picture.chunk(chunk(true));
        FakeDecoder.made[0]!.decodeQueueSize = 9;
        h.picture.chunk(chunk(false));
        expect(h.needKeyframe).toHaveBeenCalledOnce();
        expect(FakeDecoder.made[0]!.decoded).toEqual(["key"]);
    });

    it("says so where there is no decoder at all", () => {
        vi.stubGlobal("VideoDecoder", undefined);
        const h = picture();
        h.picture.format("vp8");
        expect(h.undecodable).toHaveBeenLastCalledWith(true);
    });
});
