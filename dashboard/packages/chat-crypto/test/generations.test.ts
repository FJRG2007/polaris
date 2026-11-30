/**
 * Account key generations (VULN-0058): the newer generation opens the older
 * one, never the reverse, and an envelope opens only for the account and the
 * version it was sealed for.
 */

import * as locks from "../src/locks";
import { describe, expect, it } from "vitest";
import * as account from "../src/account-key";
import * as generations from "../src/generations";

const ADA = "11111111-1111-4111-8111-111111111111";

describe("account key generations", () => {
    it("opens the previous generation from the next one, and a chain of them", async () => {
        const first = account.generateAccountKey();
        const second = account.generateAccountKey();
        const third = account.generateAccountKey();
        const oneUnderTwo = await generations.sealPreviousGeneration(second, first, ADA, 1);
        const twoUnderThree = await generations.sealPreviousGeneration(third, second, ADA, 2);
        expect(oneUnderTwo.length).toBe(locks.LOCK_ENVELOPE_BYTES);
        const openedTwo = await generations.openPreviousGeneration(third, twoUnderThree, ADA, 2);
        expect(openedTwo).toEqual(second);
        expect(await generations.openPreviousGeneration(openedTwo, oneUnderTwo, ADA, 1)).toEqual(first);
    });

    it("does not open with the older generation, another account, or another version", async () => {
        const first = account.generateAccountKey();
        const second = account.generateAccountKey();
        const sealed = await generations.sealPreviousGeneration(second, first, ADA, 1);
        await expect(generations.openPreviousGeneration(first, sealed, ADA, 1)).rejects.toBeInstanceOf(locks.LockOpenError);
        await expect(generations.openPreviousGeneration(second, sealed, "22222222-2222-4222-8222-222222222222", 1)).rejects.toBeInstanceOf(locks.LockOpenError);
        await expect(generations.openPreviousGeneration(second, sealed, ADA, 2)).rejects.toBeInstanceOf(locks.LockOpenError);
    });

    it("binds a hand-over statement to one step forward and the new public keys", async () => {
        const next = await account.accountPublicKeys(account.generateAccountKey());
        const other = await account.accountPublicKeys(account.generateAccountKey());
        const statement = generations.rotationStatement({ userId: ADA, fromVersion: 1, toVersion: 2, next });
        expect(statement).toEqual(generations.rotationStatement({ userId: ADA, fromVersion: 1, toVersion: 2, next }));
        expect(statement).not.toEqual(generations.rotationStatement({ userId: ADA, fromVersion: 1, toVersion: 2, next: other }));
        expect(() => generations.rotationStatement({ userId: ADA, fromVersion: 1, toVersion: 3, next })).toThrow(RangeError);
    });
});
