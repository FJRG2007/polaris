import { describe, expect, it } from "vitest";
import { appendToZip } from "@/lib/vscode/bundle";

/** An empty zip: the end record alone. */
const empty = () => {
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    return end;
};

describe("adding the instance's address to the extension", () => {
    it("keeps what was there and counts the new file", () => {
        const zip = appendToZip(appendToZip(empty(), "a", Buffer.from("1")), "extension/instance.json", Buffer.from("{}"));
        const end = zip.length - 22;
        expect(zip.readUInt16LE(end + 10)).toBe(2);
        const directory = zip.subarray(zip.readUInt32LE(end + 16), end);
        expect(directory.length).toBe(zip.readUInt32LE(end + 12));
        expect(directory.toString("latin1")).toContain("extension/instance.json");
    });

    it("refuses what is not a zip", () => {
        expect(() => appendToZip(Buffer.from("nope"), "a", Buffer.alloc(0))).toThrow();
    });
});
