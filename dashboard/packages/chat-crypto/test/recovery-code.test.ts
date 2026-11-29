import { LockOpenError } from "../src/locks";
import * as code from "../src/recovery-code";
import { describe, expect, it } from "vitest";
import { generateAccountKey } from "../src/account-key";

const USER = "0190c8a0-0000-7000-8000-000000000001";
const OTHER = "0190c8a0-0000-7000-8000-000000000002";
const FAST = 1_000;

describe("recovery code", () => {
    it("is 160 random bits in 8 groups of 4 Crockford characters", () => {
        const first = code.generateRecoveryCode();
        expect(first).toMatch(/^([0-9A-HJKMNP-TV-Z]{4}-){7}[0-9A-HJKMNP-TV-Z]{4}$/);
        expect(code.generateRecoveryCode()).not.toBe(first);
        expect(code.formatRecoveryCode(new Uint8Array(20))).toBe("0000-0000-0000-0000-0000-0000-0000-0000");
        expect(code.formatRecoveryCode(new Uint8Array(20).fill(255))).toBe("ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ-ZZZZ");
    });

    it("reads a code typed loosely, and refuses anything else", () => {
        const printed = code.generateRecoveryCode();
        expect(code.normalizeRecoveryCode(printed.toLowerCase().replace(/-/g, " "))).toBe(printed);
        expect(code.normalizeRecoveryCode("oooo-llll-iiii-0000-0000-0000-0000-0000")).toBe("0000-1111-1111-0000-0000-0000-0000-0000");
        expect(code.normalizeRecoveryCode(printed.slice(0, -1))).toBeNull();
        expect(code.normalizeRecoveryCode(`${printed}0`)).toBeNull();
        expect(code.normalizeRecoveryCode("UUUU-0000-0000-0000-0000-0000-0000-0000")).toBeNull();
        expect(code.normalizeRecoveryCode("")).toBeNull();
    });

    it("seals the account key so only the same code, account and version open it", async () => {
        const accountKey = generateAccountKey();
        const secret = code.generateRecoveryCode();
        const envelope = await code.sealWithRecoveryCode(accountKey, secret, USER, 1, FAST);
        expect(await code.openWithRecoveryCode(envelope, secret.toLowerCase(), USER, 1, FAST)).toEqual(accountKey);
        await expect(code.openWithRecoveryCode(envelope, code.generateRecoveryCode(), USER, 1, FAST)).rejects.toBeInstanceOf(LockOpenError);
        await expect(code.openWithRecoveryCode(envelope, secret, OTHER, 1, FAST)).rejects.toBeInstanceOf(LockOpenError);
        await expect(code.openWithRecoveryCode(envelope, secret, USER, 2, FAST)).rejects.toBeInstanceOf(LockOpenError);
    });

    it("stretches with the full iteration count by default", async () => {
        const accountKey = generateAccountKey();
        const secret = code.generateRecoveryCode();
        const envelope = await code.sealWithRecoveryCode(accountKey, secret, USER, 1);
        await expect(code.openWithRecoveryCode(envelope, secret, USER, 1, FAST)).rejects.toBeInstanceOf(LockOpenError);
        expect(await code.openWithRecoveryCode(envelope, secret, USER, 1)).toEqual(accountKey);
    });
});
