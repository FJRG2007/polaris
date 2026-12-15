/**
 * Property and fuzz tests over every sealed format a device parses: a chat
 * message, a chat file, a Drive content blob, a wrapped Drive key, Drive
 * metadata, the hybrid post-quantum envelope and the signed history-key
 * envelope, plus the decoders that read clear bytes out of an opened one.
 *
 * Each property is checked over inputs drawn from a seeded generator, so a
 * failure names its seed and replays exactly:
 *
 * - a sealed value opens to exactly what was sealed, at every size around the
 *   format's chunk and block boundaries;
 * - every single-bit flip, every truncation and every extension is refused
 *   with the format's own error, never answered with bytes and never thrown as
 *   anything else (a TypeError or a RangeError out of a parser is a bug an
 *   attacker can aim at);
 * - a value sealed for one binding (conversation, epoch, message, node,
 *   version, recipient) never opens under another;
 * - random bytes of any length are refused the same way.
 *
 * `FUZZ_RUNS` raises the number of draws for a longer local run.
 */

import { describe, expect, it } from "vitest";
import { readOfferFragment } from "../src/qr-approval";
import { HybridOpenError, openHybrid, sealHybrid } from "../src/hybrid-envelope";
import { FILE_CHUNK_BYTES, FileOpenError, openFile, sealFile } from "../src/file-content";
import { readSupportHandshakeFrame, SupportHandshakeError } from "../src/support-session";
import { accountHpkeKeyPair, accountPublicKeys, generateAccountKey } from "../src/account-key";
import {
    DriveKeyError,
    generateFolderKey,
    openMetadata,
    sealMetadata,
    unwrapKey,
    wrapKey
} from "../src/drive-keys";
import {
    CONTENT_CHUNK_BYTES,
    ContentOpenError,
    generateContentKey,
    openContent,
    sealContent
} from "../src/drive-content";
import * as content from "../src/message-content";

const RUNS = Number(process.env.FUZZ_RUNS ?? "40");
const SEED = Number(process.env.FUZZ_SEED ?? "20261214");

/** mulberry32: small, fast and seeded, so a failing draw replays from its seed. */
function generator(seed: number) {
    let state = seed >>> 0;
    const next = (): number => {
        state = (state + 0x6d2b79f5) >>> 0;
        let t = state;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
    const int = (max: number): number => Math.floor(next() * max);
    const bytes = (length: number): Uint8Array => Uint8Array.from({ length }, () => int(256));
    const text = (length: number): string =>
        String.fromCharCode(...Array.from({ length }, () => int(0x7f)));
    return { next, int, bytes, text };
}

type Gen = ReturnType<typeof generator>;

/** Resolves when `open` refuses with `kind`; fails the test when it answers or throws anything else. */
async function refused(
    open: () => Promise<unknown>,
    kind: new (...args: never[]) => Error,
    what: string
): Promise<void> {
    let answered: unknown;
    try {
        answered = await open();
    } catch (error) {
        if (!(error instanceof kind))
            throw new Error(
                `${what}: threw ${(error as Error)?.name}: ${(error as Error)?.message} instead of ${kind.name}`
            );
        return;
    }
    throw new Error(
        `${what}: answered ${answered instanceof Uint8Array ? `${answered.length} bytes` : typeof answered} instead of refusing`
    );
}

/** One mutation of `sealed`: a bit flipped, the tail cut, bytes appended, or a byte range replaced. */
function mutate(gen: Gen, sealed: Uint8Array): { bytes: Uint8Array; how: string } {
    const choice = gen.int(4);
    if (choice === 0 || sealed.length === 0) {
        const out = sealed.length === 0 ? gen.bytes(1) : sealed.slice();
        const at = gen.int(out.length);
        out[at] ^= 1 << gen.int(8);
        return { bytes: out, how: `bit flip at ${at}` };
    }
    if (choice === 1) {
        const keep = gen.int(sealed.length);
        return { bytes: sealed.slice(0, keep), how: `cut to ${keep}` };
    }
    if (choice === 2) {
        const extra = 1 + gen.int(64);
        const out = new Uint8Array(sealed.length + extra);
        out.set(sealed);
        out.set(gen.bytes(extra), sealed.length);
        return { bytes: out, how: `${extra} bytes appended` };
    }
    const out = sealed.slice();
    const at = gen.int(out.length);
    const length = Math.min(out.length - at, 1 + gen.int(32));
    const fresh = gen.bytes(length);
    // A replacement that happens to equal what was there is no mutation.
    if (fresh.every((value, index) => value === out[at + index])) fresh[0] ^= 0xff;
    out.set(fresh, at);
    return { bytes: out, how: `${length} bytes replaced at ${at}` };
}

const same = (a: Uint8Array, b: Uint8Array): boolean =>
    a.length === b.length && a.every((value, index) => value === b[index]);

function messageBinding(gen: Gen): content.MessageBinding {
    return {
        conversationId: `c-${gen.int(1e9)}`,
        epoch: BigInt(gen.int(1e6)),
        messageId: `m-${gen.int(1e9)}`,
        senderLeaf: gen.int(64)
    };
}

describe("sealed chat messages", () => {
    it("open to what was sealed, at sizes from empty to several KiB", async () => {
        const gen = generator(SEED);
        for (let run = 0; run < RUNS; run++) {
            const key = gen.bytes(32);
            const binding = messageBinding(gen);
            const plain = gen.bytes(gen.int(run % 5 === 0 ? 9000 : 300));
            const opened = await content.openMessage(
                key,
                binding,
                await content.sealMessage(key, binding, plain)
            );
            expect(same(opened, plain), `seed ${SEED} run ${run}`).toBe(true);
        }
    });

    it("refuse every mutation, random bytes, another key and another binding", async () => {
        const gen = generator(SEED + 1);
        for (let run = 0; run < RUNS; run++) {
            const key = gen.bytes(32);
            const binding = messageBinding(gen);
            const sealed = await content.sealMessage(key, binding, gen.bytes(gen.int(200)));
            const { bytes, how } = mutate(gen, sealed);
            await refused(
                () => content.openMessage(key, binding, bytes),
                content.MessageOpenError,
                `message ${how} (seed ${SEED + 1} run ${run})`
            );
            await refused(
                () => content.openMessage(key, binding, gen.bytes(gen.int(400))),
                content.MessageOpenError,
                `random message bytes, run ${run}`
            );
            await refused(
                () => content.openMessage(gen.bytes(32), binding, sealed),
                content.MessageOpenError,
                `another key, run ${run}`
            );
            const fields = ["conversationId", "epoch", "messageId", "senderLeaf"] as const;
            const field = fields[run % fields.length];
            const moved: content.MessageBinding = {
                ...binding,
                [field]:
                    field === "epoch"
                        ? BigInt(binding.epoch) + 1n
                        : field === "senderLeaf"
                          ? binding.senderLeaf + 1
                          : `${binding[field]}x`
            };
            await refused(
                () => content.openMessage(key, moved, sealed),
                content.MessageOpenError,
                `binding with another ${field}, run ${run}`
            );
        }
    });
});

describe("sealed chat files", () => {
    it("open to what was sealed around the chunk boundary, and refuse every mutation", async () => {
        const gen = generator(SEED + 2);
        const sizes = [
            0,
            1,
            FILE_CHUNK_BYTES - 1,
            FILE_CHUNK_BYTES,
            FILE_CHUNK_BYTES + 1,
            2 * FILE_CHUNK_BYTES + 7
        ];
        for (const [run, size] of sizes.entries()) {
            const plain = gen.bytes(size);
            const file = await sealFile(plain);
            expect(
                same(await openFile(file.key, file.sealed, file.digest), plain),
                `size ${size}`
            ).toBe(true);
            for (let draw = 0; draw < Math.max(4, RUNS / 4); draw++) {
                const { bytes, how } = mutate(gen, file.sealed);
                await refused(
                    () => openFile(file.key, bytes, file.digest),
                    FileOpenError,
                    `file of ${size} bytes, ${how} (run ${run})`
                );
            }
            const digest = file.digest.slice();
            digest[gen.int(digest.length)] ^= 1;
            await refused(
                () => openFile(file.key, file.sealed, digest),
                FileOpenError,
                `file of ${size} bytes under another digest`
            );
            await refused(
                () => openFile(gen.bytes(32), file.sealed, file.digest),
                FileOpenError,
                `file of ${size} bytes under another key`
            );
        }
    });
});

describe("Drive content", () => {
    it("opens to what was sealed around the chunk boundary, padded and exact", async () => {
        const gen = generator(SEED + 3);
        const sizes = [
            0,
            1,
            17,
            CONTENT_CHUNK_BYTES - 1,
            CONTENT_CHUNK_BYTES,
            CONTENT_CHUNK_BYTES + 1,
            3 * CONTENT_CHUNK_BYTES + 11
        ];
        for (const size of sizes) {
            for (const padded of [true, false]) {
                const key = generateContentKey();
                const binding = { nodeId: `n-${gen.int(1e9)}`, versionId: `v-${gen.int(1e9)}` };
                const plain = gen.bytes(size);
                const sealed = await sealContent(key, binding, plain, padded);
                expect(
                    same(await openContent(key, binding, sealed, size), plain),
                    `size ${size} padded ${padded}`
                ).toBe(true);
            }
        }
    });

    it("refuses every mutation, another node, another version, another key and a size past the end", async () => {
        const gen = generator(SEED + 4);
        for (let run = 0; run < RUNS; run++) {
            const key = generateContentKey();
            const binding = { nodeId: `n-${gen.int(1e9)}`, versionId: `v-${gen.int(1e9)}` };
            const size = run % 7 === 0 ? CONTENT_CHUNK_BYTES + gen.int(2000) : gen.int(3000);
            const sealed = await sealContent(key, binding, gen.bytes(size), run % 2 === 0);
            const { bytes, how } = mutate(gen, sealed);
            await refused(
                () => openContent(key, binding, bytes, size),
                ContentOpenError,
                `content ${how} (seed ${SEED + 4} run ${run})`
            );
            await refused(
                () => openContent(key, { ...binding, nodeId: `${binding.nodeId}x` }, sealed, size),
                ContentOpenError,
                `another node, run ${run}`
            );
            await refused(
                () =>
                    openContent(
                        key,
                        { ...binding, versionId: `${binding.versionId}x` },
                        sealed,
                        size
                    ),
                ContentOpenError,
                `another version, run ${run}`
            );
            await refused(
                () => openContent(generateContentKey(), binding, sealed, size),
                ContentOpenError,
                `another key, run ${run}`
            );
            await refused(
                () => openContent(key, binding, gen.bytes(gen.int(5000)), size),
                ContentOpenError,
                `random content bytes, run ${run}`
            );
        }
        const key = generateContentKey();
        const binding = { nodeId: "n", versionId: "v" };
        const sealed = await sealContent(key, binding, new Uint8Array(10), false);
        for (const size of [11, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])
            await refused(
                () => openContent(key, binding, sealed, size),
                ContentOpenError,
                `plain size ${size}`
            );
    });
});

describe("wrapped Drive keys and metadata", () => {
    it("a wrapped key opens only under its wrapping key, purpose and binding", async () => {
        const gen = generator(SEED + 5);
        const purposes = ["folder", "content"] as const;
        for (let run = 0; run < RUNS; run++) {
            const wrapping = generateFolderKey();
            const key = generateFolderKey();
            const purpose = purposes[run % purposes.length];
            const binding = [`n-${gen.int(1e9)}`, `p-${gen.int(1e9)}`, gen.int(9)];
            const wrapped = await wrapKey(wrapping, key, purpose, binding);
            expect(same(await unwrapKey(wrapping, wrapped, purpose, binding), key)).toBe(true);
            const { bytes, how } = mutate(gen, wrapped);
            await refused(
                () => unwrapKey(wrapping, bytes, purpose, binding),
                DriveKeyError,
                `wrapped key ${how}, run ${run}`
            );
            await refused(
                () => unwrapKey(wrapping, wrapped, purposes[(run + 1) % purposes.length], binding),
                DriveKeyError,
                `another purpose, run ${run}`
            );
            await refused(
                () =>
                    unwrapKey(wrapping, wrapped, purpose, [
                        ...binding.slice(0, 2),
                        Number(binding[2]) + 1
                    ]),
                DriveKeyError,
                `another key version, run ${run}`
            );
            await refused(
                () => unwrapKey(generateFolderKey(), wrapped, purpose, binding),
                DriveKeyError,
                `another wrapping key, run ${run}`
            );
        }
    });

    it("sealed metadata opens only for its node, and no name is in the clear", async () => {
        const gen = generator(SEED + 6);
        for (let run = 0; run < RUNS / 2; run++) {
            const parent = generateFolderKey();
            const name = `fuzz-name-${gen.text(12).replace(/[^a-z0-9]/gi, "q")}.txt`;
            const sealed = await sealMetadata(parent, `n-${run}`, {
                name,
                mimeType: "text/plain",
                size: gen.int(1e9),
                modifiedAt: 1_700_000_000_000
            });
            expect(Buffer.from(sealed).includes(Buffer.from(name)), "a name in the clear").toBe(
                false
            );
            expect((await openMetadata(parent, `n-${run}`, sealed)).name).toBe(name);
            const { bytes, how } = mutate(gen, sealed);
            await refused(
                () => openMetadata(parent, `n-${run}`, bytes),
                DriveKeyError,
                `metadata ${how}, run ${run}`
            );
            await refused(
                () => openMetadata(parent, `n-${run}x`, sealed),
                DriveKeyError,
                `metadata for another node, run ${run}`
            );
        }
    });
});

describe("hybrid post-quantum envelopes", () => {
    it("open only for their recipient, purpose and binding, and refuse every mutation", async () => {
        const gen = generator(SEED + 7);
        const accountKey = generateAccountKey();
        const { hpkePublicKey } = await accountPublicKeys(accountKey);
        const { privateKey } = await accountHpkeKeyPair(accountKey);
        const other = (await accountHpkeKeyPair(generateAccountKey())).privateKey;
        for (let run = 0; run < Math.max(8, RUNS / 2); run++) {
            const plain = gen.bytes(gen.int(96));
            const binding = [`a-${gen.int(1e9)}`, gen.int(1e6)];
            const envelope = await sealHybrid(hpkePublicKey, plain, "fuzz", binding);
            expect(same(await openHybrid(privateKey, envelope, "fuzz", binding), plain)).toBe(true);
            const { bytes, how } = mutate(gen, envelope);
            await refused(
                () => openHybrid(privateKey, bytes, "fuzz", binding),
                HybridOpenError,
                `envelope ${how}, run ${run}`
            );
            await refused(
                () => openHybrid(privateKey, envelope, "fuzz-other", binding),
                HybridOpenError,
                `another purpose, run ${run}`
            );
            await refused(
                () =>
                    openHybrid(privateKey, envelope, "fuzz", [binding[0], Number(binding[1]) + 1]),
                HybridOpenError,
                `another binding, run ${run}`
            );
            await refused(
                () => openHybrid(other, envelope, "fuzz", binding),
                HybridOpenError,
                `another recipient, run ${run}`
            );
            await refused(
                () => openHybrid(privateKey, gen.bytes(gen.int(1300)), "fuzz", binding),
                HybridOpenError,
                `random envelope bytes, run ${run}`
            );
        }
    });

    it("a signed history-key envelope refuses every mutation of its signer, signature or body", async () => {
        const gen = generator(SEED + 8);
        const accountKey = generateAccountKey();
        const { hpkePublicKey } = await accountPublicKeys(accountKey);
        const { privateKey } = await accountHpkeKeyPair(accountKey);
        const signing = (await crypto.subtle.generateKey("Ed25519", true, [
            "sign",
            "verify"
        ])) as CryptoKeyPair;
        const signatureKey = new Uint8Array(
            await crypto.subtle.exportKey("raw", signing.publicKey)
        );
        const signer = {
            address: "device-fuzz",
            signatureKey,
            // The binding's signContent: the content-signature label, then the payload.
            sign: async (payload: Uint8Array) => {
                const label = new TextEncoder().encode(
                    "polaris/chat-e2ee/content-signature/v1\u0000"
                );
                const signed = new Uint8Array(label.length + payload.length);
                signed.set(label);
                signed.set(payload, label.length);
                return new Uint8Array(
                    await crypto.subtle.sign("Ed25519", signing.privateKey, signed)
                );
            }
        };
        const binding = { recipient: "acct", conversationId: "c", epoch: 3n };
        const historyKey = gen.bytes(32);
        const envelope = await content.sealSignedHistoryKey(
            hpkePublicKey,
            historyKey,
            binding,
            signer
        );
        const opened = await content.openHistoryKeyEnvelope(privateKey, envelope, binding);
        expect(same(opened.key, historyKey)).toBe(true);
        for (let run = 0; run < Math.max(8, RUNS / 2); run++) {
            const { bytes, how } = mutate(gen, envelope);
            let answered: Uint8Array | null = null;
            try {
                answered = (await content.openHistoryKeyEnvelope(privateKey, bytes, binding)).key;
            } catch (error) {
                expect(
                    error instanceof content.MessageOpenError || error instanceof HybridOpenError,
                    `${how}: ${(error as Error).name}`
                ).toBe(true);
            }
            expect(answered, `signed envelope ${how} opened`).toBeNull();
        }
        await expect(
            content.openHistoryKeyEnvelope(privateKey, envelope, { ...binding, epoch: 4n })
        ).rejects.toBeInstanceOf(Error);
    });
});

describe("decoders of opened bytes", () => {
    it("ballots and reactions: any bytes decode to null or a value that encodes back to the same bytes", () => {
        const gen = generator(SEED + 9);
        for (let run = 0; run < RUNS * 25; run++) {
            const bytes = gen.bytes(gen.int(48));
            const ballot = content.decodeBallot(bytes);
            if (ballot !== null)
                expect(same(content.encodeBallot(ballot), bytes), `ballot run ${run}`).toBe(true);
            const reactions = content.decodeReactions(bytes);
            if (reactions !== null)
                expect(
                    content.decodeReactions(content.encodeReactions(reactions)),
                    `reactions run ${run}`
                ).toEqual(reactions);
        }
        expect(content.decodeBallot(content.encodeBallot([0, 3, 7]))).toEqual([0, 3, 7]);
        expect(content.decodeReactions(content.encodeReactions(["a", "b"]))).toEqual(["a", "b"]);
    });

    it("a device-approval link fragment: any text reads as null or a whole offer, never throws", () => {
        const gen = generator(SEED + 10);
        for (let run = 0; run < RUNS * 25; run++) {
            const fragment = run % 3 === 0 ? `#${gen.text(gen.int(160))}` : gen.text(gen.int(200));
            const offer = readOfferFragment(fragment);
            if (offer !== null) {
                expect(offer.commitment.length).toBeGreaterThan(0);
                expect(offer.newDeviceId.length).toBeGreaterThan(0);
            }
        }
    });

    it("a support handshake frame: any bytes are the handshake or `malformed`, never another error", () => {
        const gen = generator(SEED + 11);
        for (let run = 0; run < RUNS * 25; run++) {
            try {
                readSupportHandshakeFrame(gen.bytes(gen.int(200)));
            } catch (error) {
                expect(error, `run ${run}`).toBeInstanceOf(SupportHandshakeError);
            }
        }
    });
});
