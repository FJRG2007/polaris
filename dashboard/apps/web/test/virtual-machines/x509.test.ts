import { X509Certificate } from "node:crypto";
import { describe, expect, it, vi } from "vitest";

/** The serial `randomBytes` hands out next. */
let serial = Buffer.alloc(16);

vi.mock("node:crypto", async (original) => ({
    ...(await original<typeof import("node:crypto")>()),
    randomBytes: () => Buffer.from(serial)
}));

const { createClientIdentity } = await import("../../../virtual-machines/src/lib/engine/x509");

/** Sixteen bytes starting with `head`, the rest ones. */
const startingWith = (...head: number[]) => Buffer.from([...head, ...Array(16 - head.length).fill(1)]);

describe("a client certificate's serial number", () => {
    it.each([
        ["a zero byte before a clear high bit", startingWith(0x00, 0x01)],
        ["two zero bytes", startingWith(0x00, 0x00)],
        ["a zero byte before a set high bit", startingWith(0x00, 0x80)],
        ["a set high bit", startingWith(0xff)]
    ])("parses when the random bytes start with %s", (_, bytes) => {
        serial = bytes;
        const { certificatePem } = createClientIdentity("serial-test");
        const parsed = BigInt(`0x${new X509Certificate(certificatePem).serialNumber}`);
        expect(parsed).toBe(BigInt(`0x${bytes.toString("hex")}`));
    });
});
