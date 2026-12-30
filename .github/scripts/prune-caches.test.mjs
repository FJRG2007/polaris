import { test } from "node:test";
import { stale } from "./prune-caches.mjs";
import * as assert from "node:assert/strict";

const cache = (id, ref, key, createdAt = "2026-01-01T00:00:00Z") => ({ id, ref, key, createdAt, sizeInBytes: 1 });
const world = { branches: new Set(["refs/heads/main", "refs/heads/live"]), tags: new Set(["refs/tags/v1"]), openPulls: new Set([7]) };
const ids = (caches) => stale(caches, world).map((entry) => entry.id);

test("caches of refs that are gone are deleted, live ones kept", () => {
    assert.deepEqual(ids([
        cache(1, "refs/heads/main", "node-cache-a"),
        cache(2, "refs/heads/gone", "node-cache-a"),
        cache(3, "refs/heads/live", "node-cache-a"),
        cache(4, "refs/pull/7/merge", "node-cache-a"),
        cache(5, "refs/pull/8/merge", "node-cache-a"),
        cache(6, "refs/tags/v1", "node-cache-a"),
        cache(7, "refs/tags/v0", "node-cache-a")
    ]), [2, 5, 7]);
});

test("only the newest terminal Rust cache of each job stays", () => {
    const main = "refs/heads/main";
    assert.deepEqual(ids([
        cache(1, main, "v0-rust-terminal-linux-test-Linux-x64-aaaaaaaa-11111111", "2026-01-01T00:00:00Z"),
        cache(2, main, "v0-rust-terminal-linux-test-Linux-x64-bbbbbbbb-22222222", "2026-02-01T00:00:00Z"),
        cache(3, main, "v0-rust-terminal-linux-check-Linux-x64-cccccccc-33333333"),
        cache(4, "refs/heads/live", "v0-rust-terminal-linux-test-Linux-x64-dddddddd-44444444"),
        cache(5, main, "v0-rust-polaris-tunnel-rust-Linux-x64-aaaaaaaa-11111111")
    ]), [1]);
});
