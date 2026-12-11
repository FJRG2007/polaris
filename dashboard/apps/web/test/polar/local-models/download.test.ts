/**
 * A Hub download's state machine: Ollama's pull stream folded in, what may
 * follow what, the check of what arrived against the Hub's size and SHA-256,
 * and the disk a server must have before it takes one more.
 */

import { describe, expect, it } from "vitest";
import * as machine from "@/lib/polar/local-models/download";

const SHA = "c".repeat(64);
const OTHER = "d".repeat(64);
const SIZE = 2_000_000;
const expected: machine.Expected = { sizeBytes: SIZE, sha256: SHA };

const run = (
    events: machine.DownloadEvent[],
    expect_: machine.Expected = expected,
    from = machine.DOWNLOAD_START
) => events.reduce((state, event) => machine.step(state, event, expect_), from);
const line = (value: unknown): machine.DownloadEvent => ({
    type: "line",
    line: JSON.stringify(value)
});

const layer = (digest: string, total: number, completed: number) =>
    line({ status: `pulling ${digest.slice(7, 19)}`, digest, total, completed });

describe("a download that arrives whole", () => {
    it("goes queued, downloading, verifying, done, with progress over every layer", () => {
        const started = run([{ type: "start" }, line({ status: "pulling manifest" })]);
        expect(started.phase).toBe("downloading");
        const half = run(
            [layer(`sha256:${SHA}`, SIZE, SIZE / 2), layer(`sha256:${OTHER}`, 100, 100)],
            expected,
            started
        );
        expect(machine.progressOf(half)).toEqual({ received: SIZE / 2 + 100, total: SIZE + 100 });
        const verifying = run(
            [layer(`sha256:${SHA}`, SIZE, SIZE), line({ status: "verifying sha256 digest" })],
            expected,
            half
        );
        expect(verifying).toMatchObject({ phase: "verifying", verified: true });
        const done = run(
            [line({ status: "writing manifest" }), line({ status: "success" })],
            expected,
            verifying
        );
        expect(done).toMatchObject({ phase: "done", code: null });
    });

    it("never lets a line move a layer backwards", () => {
        const state = run([layer(`sha256:${SHA}`, SIZE, 1500), layer(`sha256:${SHA}`, SIZE, 10)]);
        expect(state.layers[`sha256:${SHA}`]!.completed).toBe(1500);
    });

    it("skips lines that are not Ollama's, and digests that are not sha256", () => {
        const state = run([
            { type: "line", line: "not json" },
            line({ digest: "md5:abc", total: 10 }),
            line(42)
        ]);
        expect(state.layers).toEqual({});
        expect(state.phase).toBe("queued");
    });
});

describe("what arrived is checked against the Hub", () => {
    it("fails a weights layer with another digest as a checksum mismatch", () => {
        const state = run([layer(`sha256:${OTHER}`, SIZE, SIZE), line({ status: "success" })]);
        expect(state).toMatchObject({ phase: "failed", code: "checksum" });
    });

    it("fails the right digest with the wrong size", () => {
        const state = run([
            layer(`sha256:${SHA}`, SIZE + 1, SIZE + 1),
            line({ status: "success" })
        ]);
        expect(state).toMatchObject({ phase: "failed", code: "size" });
    });

    it("without a published hash, compares the largest layer's size", () => {
        const noHash = { sizeBytes: SIZE, sha256: null };
        expect(
            run(
                [
                    layer(`sha256:${OTHER}`, SIZE, SIZE),
                    layer(`sha256:${SHA}`, 10, 10),
                    line({ status: "success" })
                ],
                noHash
            ).phase
        ).toBe("done");
        expect(
            run([layer(`sha256:${OTHER}`, SIZE - 1, SIZE - 1), line({ status: "success" })], noHash)
        ).toMatchObject({ phase: "failed", code: "size" });
        expect(machine.verifyArrival({ layers: {} }, noHash)).toBe("size");
    });

    it("reads Ollama's own errors", () => {
        expect(
            run([line({ error: "digest mismatch, file must be downloaded again" })])
        ).toMatchObject({ phase: "failed", code: "checksum" });
        expect(run([line({ error: "write /root/.ollama: no space left on device" })]).code).toBe(
            "disk"
        );
        expect(run([line({ error: "pull model manifest: file does not exist" })]).code).toBe(
            "not-found"
        );
        expect(run([line({ error: "something else" })]).code).toBe("registry");
    });
});

describe("pause, resume, cancel and a broken stream", () => {
    const halfway = run([layer(`sha256:${SHA}`, SIZE, SIZE / 2)]);

    it("pauses and resumes keeping what arrived", () => {
        const paused = machine.step(halfway, { type: "pause" }, expected);
        expect(paused.phase).toBe("paused");
        // A line still in flight after the pause changes nothing.
        expect(machine.step(paused, layer(`sha256:${SHA}`, SIZE, SIZE), expected)).toBe(paused);
        const resumed = machine.step(paused, { type: "resume" }, expected);
        expect(resumed.phase).toBe("queued");
        expect(machine.progressOf(resumed).received).toBe(SIZE / 2);
    });

    it("a stream that ends without success is failed offline, and resumes from what it had", () => {
        const broken = machine.step(halfway, { type: "ended" }, expected);
        expect(broken).toMatchObject({ phase: "failed", code: "offline" });
        expect(
            machine.progressOf(machine.step(broken, { type: "resume" }, expected)).received
        ).toBe(SIZE / 2);
    });

    it("a download whose bytes were wrong resumes from nothing", () => {
        const wrong = run([layer(`sha256:${OTHER}`, SIZE, SIZE), line({ status: "success" })]);
        expect(machine.step(wrong, { type: "resume" }, expected).layers).toEqual({});
    });

    it("cancels anything but a finished download, and ignores steps that do not apply", () => {
        expect(machine.step(halfway, { type: "cancel" }, expected).phase).toBe("canceled");
        const done = run([layer(`sha256:${SHA}`, SIZE, SIZE), line({ status: "success" })]);
        expect(machine.step(done, { type: "cancel" }, expected)).toBe(done);
        expect(machine.step(done, { type: "pause" }, expected)).toBe(done);
        expect(machine.step(halfway, { type: "resume" }, expected)).toBe(halfway);
        expect(
            machine.step(
                machine.step(halfway, { type: "cancel" }, expected),
                { type: "ended" },
                expected
            ).phase
        ).toBe("canceled");
    });
});

describe("admitDownload", () => {
    const GIB = 1024 ** 3;

    it("takes a download the free disk holds with what is under way and a margin", () => {
        expect(
            machine.admitDownload({
                freeDiskBytes: 20 * GIB,
                sizeBytes: 5 * GIB,
                pendingBytes: 5 * GIB
            })
        ).toBeNull();
        expect(
            machine.admitDownload({
                freeDiskBytes: 10 * GIB,
                sizeBytes: 5 * GIB,
                pendingBytes: 5 * GIB
            })
        ).toBe("disk");
        expect(
            machine.admitDownload({ freeDiskBytes: 5.5 * GIB, sizeBytes: 5 * GIB, pendingBytes: 0 })
        ).toBe("disk");
    });

    it("leaves an unknown disk to Ollama", () => {
        expect(
            machine.admitDownload({
                freeDiskBytes: undefined,
                sizeBytes: 500 * GIB,
                pendingBytes: 0
            })
        ).toBeNull();
    });

    it("counts only what downloads under way still have to write", () => {
        const pending = machine.pendingBytes([
            { state: run([layer(`sha256:${SHA}`, SIZE, SIZE / 4)]), expected },
            { state: { ...machine.DOWNLOAD_START, phase: "done" }, expected },
            { state: { ...machine.DOWNLOAD_START, phase: "canceled" }, expected }
        ]);
        expect(pending).toBe(SIZE * 0.75);
    });
});

describe("nextRetry", () => {
    it("waits longer after each try that brings nothing, and starts over after one that does", () => {
        const first = machine.nextRetry(machine.RETRY_START, false)!;
        expect(first.waitMs).toBe(machine.FIRST_RETRY_MS);
        const second = machine.nextRetry(first.state, false)!;
        expect(second.waitMs).toBe(machine.FIRST_RETRY_MS * 3);
        const moved = machine.nextRetry(second.state, true)!;
        expect(moved).toEqual({
            waitMs: machine.FIRST_RETRY_MS,
            state: { misses: 0, waitMs: machine.FIRST_RETRY_MS * 3 }
        });
    });

    it("never waits more than a minute, and gives up after enough tries without a byte", () => {
        let state = machine.RETRY_START;
        let tries = 0;
        for (
            let next = machine.nextRetry(state, false);
            next;
            next = machine.nextRetry(state, false)
        ) {
            expect(next.waitMs).toBeLessThanOrEqual(machine.LONGEST_RETRY_MS);
            state = next.state;
            tries++;
        }
        expect(tries).toBe(machine.RETRIES_WITHOUT_PROGRESS - 1);
    });
});
