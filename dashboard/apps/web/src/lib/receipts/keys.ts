/**
 * The keys message receipts are sealed with, on the data volume.
 *
 * Every dashboard that runs - two of them at once during an update - mounts
 * the same volume, so the keys are files there and not `.env` values, which an
 * install updated from the button never receives. They are made at startup and
 * on first use, each one exclusively: two dashboards racing the first write
 * both end up with whichever file landed, never with two different keys under
 * one id.
 *
 * Rotated by the calendar: the key id is the 30-day period a receipt was
 * issued in, so a new key is made when a period starts and nothing has to
 * agree on when to rotate. Old keys stay on disk, used only to open receipts,
 * for a little over a year; past that they are deleted and their receipts read
 * the same as a forged one.
 *
 * Written 0600, like every other key the dashboard keeps on a volume.
 *
 * Server-only.
 */

import { join } from "node:path";
import type { ReceiptKey } from "./seal";
import { randomBytes } from "node:crypto";
import { loadEnv } from "@polaris/config";
import { coalescer } from "@/lib/coalesce";
import { chmod, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";

const PERIOD_MS = 30 * 24 * 60 * 60 * 1000;
/** How many periods back a key still opens receipts: thirteen, a little over a year. */
export const KEPT_PERIODS = 13;

/** How long a failure stands before the volume is tried again, so a dev run with no volume logs once. */
const RETRY_AFTER_MS = 30_000;

/** Where the keys live. Overridable for tests. */
export function receiptKeyDir(): string {
    return process.env.POLARIS_RECEIPT_KEY_DIR ?? join(loadEnv().POLARIS_DATA_DIR, "receipt-keys");
}

/** The key id of the period `at` falls in. */
export function receiptPeriod(at: Date = new Date()): number {
    return Math.floor(at.getTime() / PERIOD_MS);
}

const cache = new Map<string, ReceiptKey>();
let missed: { dir: string; at: number } | null = null;
const inflight = coalescer<ReceiptKey | null>();

/** Throw every cached key away. For tests. */
export function forgetReceiptKeys(): void {
    cache.clear();
    missed = null;
    inflight.forget();
}

function fileFor(dir: string, kid: number): string {
    return join(dir, `${kid}.key`);
}

function parse(kid: number, raw: string): ReceiptKey | null {
    const secret = Buffer.from(raw.trim(), "base64url");
    if (secret.length === 32) return { kid, secret };
    if (raw.length > 0)
        console.error(
            `polaris: message receipt key ${kid} is not a valid key; receipts stay off until it is replaced`
        );
    return null;
}

async function read(dir: string, kid: number): Promise<ReceiptKey | null> {
    try {
        return parse(kid, await readFile(fileFor(dir, kid), "utf8"));
    } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") {
            console.error(
                "polaris: could not read a message receipt key:",
                error instanceof Error ? error.message : error
            );
        }
        return null;
    }
}

/** Make the period's key unless another process just did, then read back what is there. */
async function mint(dir: string, kid: number): Promise<ReceiptKey | null> {
    try {
        await mkdir(dir, { recursive: true, mode: 0o700 });
        await writeFile(fileFor(dir, kid), `${randomBytes(32).toString("base64url")}\n`, {
            encoding: "utf8",
            mode: 0o600,
            flag: "wx"
        });
        await chmod(fileFor(dir, kid), 0o600).catch(() => undefined);
        void prune(dir, kid);
    } catch (error) {
        if ((error as NodeJS.ErrnoException)?.code !== "EEXIST") {
            console.error(
                "polaris: could not write a message receipt key:",
                error instanceof Error ? error.message : error
            );
            return null;
        }
        return (await read(dir, kid)) ?? (await settled(dir, kid));
    }
    return read(dir, kid);
}

/** How long a key another process is still writing is waited for before reading it again. */
const SETTLE_MS = 50;

/** The key another process created but had not filled yet when it was first read. */
async function settled(dir: string, kid: number): Promise<ReceiptKey | null> {
    await new Promise((resolve) => setTimeout(resolve, SETTLE_MS));
    return read(dir, kid);
}

/** Delete keys older than the ones kept. Never throws. */
async function prune(dir: string, current: number): Promise<void> {
    try {
        for (const name of await readdir(dir)) {
            const match = /^(\d+)\.key$/.exec(name);
            if (match && Number(match[1]) < current - KEPT_PERIODS)
                await rm(join(dir, name), { force: true });
        }
    } catch {
        // A key left behind only opens receipts nobody can be told about any more.
    }
}

/**
 * The key receipts are sealed with now, made if this period has none yet.
 * Null when the volume cannot be written - a dev run outside compose - and
 * then messages go out without a receipt rather than not at all.
 */
export async function currentReceiptKey(now: Date = new Date()): Promise<ReceiptKey | null> {
    const dir = receiptKeyDir();
    const kid = receiptPeriod(now);
    const id = `${dir}\0${kid}`;
    const hit = cache.get(id);
    if (hit) return hit;
    if (missed?.dir === dir && Date.now() - missed.at < RETRY_AFTER_MS) return null;
    return inflight.run(id, async () => {
        const key = (await read(dir, kid)) ?? (await mint(dir, kid));
        if (key) cache.set(id, key);
        else missed = { dir, at: Date.now() };
        return key;
    });
}

/**
 * The key a receipt names, for opening it. Only ever an existing one: a kid
 * from the future or past the kept ones is null, the same as a kid nobody made.
 */
export async function receiptKeyFor(
    kid: number,
    now: Date = new Date()
): Promise<ReceiptKey | null> {
    const current = receiptPeriod(now);
    if (kid > current || kid < current - KEPT_PERIODS) return null;
    const dir = receiptKeyDir();
    const id = `${dir}\0${kid}`;
    const hit = cache.get(id);
    if (hit) return hit;
    const key = await read(dir, kid);
    if (key) cache.set(id, key);
    return key;
}
