import { inflateSync } from "node:zlib";
import { solidPng } from "./media-insert";
import { describe, expect, it } from "vitest";

describe("solidPng", () => {
    it("writes pixels a decompressor reads back", () => {
        const png = solidPng(3, 2, [10, 20, 30]);
        const at = png.indexOf("IDAT");
        const length = png.readUInt32BE(at - 4);
        const raw = inflateSync(png.subarray(at + 4, at + 4 + length));
        expect([...raw]).toEqual([0, 10, 20, 30, 10, 20, 30, 10, 20, 30, 0, 10, 20, 30, 10, 20, 30, 10, 20, 30]);
    });
});
