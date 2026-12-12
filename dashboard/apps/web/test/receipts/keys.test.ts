/**
 * Message receipt keys on the data volume: made by themselves, one per 30-day
 * period, never replaced, kept to open old receipts for a year, then gone.
 */

import { tmpdir } from "node:os";
import { join } from "node:path";
import * as keys from "@/lib/receipts/keys";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { openReceipt, sealReceipt } from "@/lib/receipts/seal";
import { mkdtemp, readdir, readFile, stat, writeFile } from "node:fs/promises";

const root = await mkdtemp(join(tmpdir(), "polaris-receipt-keys-"));
const DAY = 24 * 60 * 60 * 1000;
const now = new Date("2026-12-12T12:00:00Z");

beforeEach(async () => {
    keys.forgetReceiptKeys();
    process.env.POLARIS_RECEIPT_KEY_DIR = await mkdtemp(join(root, "run-"));
});

describe("message receipt keys", () => {
    it("makes this period's key when there is none, and reads it back after", async () => {
        const key = await keys.currentReceiptKey(now);
        expect(key?.kid).toBe(keys.receiptPeriod(now));
        expect(key?.secret).toHaveLength(32);
        keys.forgetReceiptKeys();
        expect((await keys.currentReceiptKey(now))?.secret.equals(key!.secret)).toBe(true);
    });

    it.skipIf(process.platform === "win32")(
        "writes it where only the owner can read it",
        async () => {
            const key = await keys.currentReceiptKey(now);
            expect((await stat(join(keys.receiptKeyDir(), `${key!.kid}.key`))).mode & 0o077).toBe(
                0
            );
        }
    );

    it("gives two dashboards starting together one key", async () => {
        const [first, second] = await Promise.all([
            keys.currentReceiptKey(now),
            keys.currentReceiptKey(now)
        ]);
        keys.forgetReceiptKeys();
        const third = await keys.currentReceiptKey(now);
        expect(first?.secret.equals(second!.secret)).toBe(true);
        expect(first?.secret.equals(third!.secret)).toBe(true);
    });

    it("never replaces a key already on the volume", async () => {
        const kid = keys.receiptPeriod(now);
        const existing = Buffer.alloc(32, 7).toString("base64url");
        await writeFile(join(keys.receiptKeyDir(), `${kid}.key`), `${existing}\n`);
        expect((await keys.currentReceiptKey(now))?.secret.toString("base64url")).toBe(existing);
        expect((await readFile(join(keys.receiptKeyDir(), `${kid}.key`), "utf8")).trim()).toBe(
            existing
        );
    });

    it("rotates to a new key when a period starts and still opens receipts sealed with the old one", async () => {
        const old = (await keys.currentReceiptKey(now))!;
        const token = sealReceipt(old, {
            accountId: "a",
            channel: "sms",
            kind: "two-factor",
            recipient: "+34600112233"
        });
        const later = new Date(now.getTime() + 31 * DAY);
        const fresh = (await keys.currentReceiptKey(later))!;
        expect(fresh.kid).toBe(old.kid + 1);
        expect(fresh.secret.equals(old.secret)).toBe(false);

        keys.forgetReceiptKeys();
        const reopened = await keys.receiptKeyFor(old.kid, later);
        expect(reopened && openReceipt(reopened, token)).not.toBeNull();
    });

    it("has no key for an id nobody made, one from the future, or one past those kept", async () => {
        const current = keys.receiptPeriod(now);
        await keys.currentReceiptKey(now);
        expect(await keys.receiptKeyFor(current - 1, now)).toBeNull();
        expect(await keys.receiptKeyFor(current + 1, now)).toBeNull();
        const far = new Date(now.getTime() + (keys.KEPT_PERIODS + 1) * 30 * DAY);
        expect(await keys.receiptKeyFor(current, far)).toBeNull();
    });

    it("deletes keys past those kept when a new one is made", async () => {
        const current = keys.receiptPeriod(now);
        const stale = current - keys.KEPT_PERIODS - 1;
        await writeFile(
            join(keys.receiptKeyDir(), `${stale}.key`),
            `${Buffer.alloc(32, 1).toString("base64url")}\n`
        );
        await writeFile(
            join(keys.receiptKeyDir(), `${current - 1}.key`),
            `${Buffer.alloc(32, 2).toString("base64url")}\n`
        );
        await keys.currentReceiptKey(now);
        // Pruning runs beside the send, not before it.
        await new Promise((resolve) => setTimeout(resolve, 50));
        const left = await readdir(keys.receiptKeyDir());
        expect(left).not.toContain(`${stale}.key`);
        expect(left).toContain(`${current - 1}.key`);
    });

    it("says so when the key on the volume is not a key", async () => {
        const kid = keys.receiptPeriod(now);
        await writeFile(join(keys.receiptKeyDir(), `${kid}.key`), "not a key\n");
        const logged = vi.spyOn(console, "error").mockImplementation(() => undefined);
        try {
            expect(await keys.currentReceiptKey(now)).toBeNull();
            expect(logged).toHaveBeenCalledWith(
                expect.stringContaining(`message receipt key ${kid} is not a valid key`)
            );
        } finally {
            logged.mockRestore();
        }
    });

    it("waits for a key another dashboard is still writing instead of going without", async () => {
        const kid = keys.receiptPeriod(now);
        const file = join(keys.receiptKeyDir(), `${kid}.key`);
        const secret = Buffer.alloc(32, 9).toString("base64url");
        await writeFile(file, "");
        const filled = new Promise((resolve) => setTimeout(resolve, 10)).then(() =>
            writeFile(file, `${secret}\n`)
        );
        const key = await keys.currentReceiptKey(now);
        await filled;
        expect(key?.secret.toString("base64url")).toBe(secret);
    });

    it("answers no key, and keeps sending, when the volume cannot be written", async () => {
        const blocker = join(keys.receiptKeyDir(), "file");
        await writeFile(blocker, "not a folder");
        process.env.POLARIS_RECEIPT_KEY_DIR = join(blocker, "keys");
        expect(await keys.currentReceiptKey(now)).toBeNull();
    });
});
