/**
 * Which releases prune-releases.mjs deletes. Run by prune-releases.yml:
 *
 *   node --test .github/scripts/prune-releases.test.mjs
 *
 * The fixture is a trimmed copy of the repository's real release list.
 */

import test from "node:test";
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { PRODUCTS, carries, compareVersions, parseVersion, selectPrunable } from "./prune-releases.mjs";

const RELEASES = JSON.parse(readFileSync(new URL("./fixtures/releases.json", import.meta.url), "utf8"));
const NOW = Date.parse("2026-12-03T00:00:00Z");
const HOUR = 60 * 60 * 1000;

function plan(product, { graceMs = HOUR, latestTag = null, releases = RELEASES } = {}) {
    const { keep, prune, ignored } = selectPrunable(releases, PRODUCTS[product], { now: NOW, graceMs, latestTag });
    return {
        keep: keep.map((entry) => entry.tag),
        prune: prune.map((entry) => entry.tag),
        ignored: ignored.map((entry) => entry.tag),
        why: Object.fromEntries(keep.map((entry) => [entry.tag, entry.reasons]))
    };
}

test("versions compare as numbers, the terminal's dated ones included", () => {
    assert.deepEqual(parseVersion("0.1.163"), [0, 1, 163]);
    assert.deepEqual(parseVersion("0.2026.12.02.19.10.oss_00"), [0, 2026, 12, 2, 19, 10, 0]);
    assert.equal(parseVersion("assets-v1"), null);
    assert.equal(compareVersions([3, 12], [3, 9]), 1);
    assert.equal(compareVersions([0, 1, 10], [0, 1, 9]), 1);
    assert.equal(compareVersions([1, 0], [1, 0, 0]), 0);
});

test("a slot matches the way the Downloads page picks a file", () => {
    const release = { assets: [{ name: "polaris-extension-sources.zip" }, { name: "polaris-extension-chrome.zip" }] };
    assert.equal(carries(release, PRODUCTS.extension.slots[0]), true);
    assert.equal(carries({ assets: [{ name: "polaris-extension-sources.zip" }] }, PRODUCTS.extension.slots[0]), false);
    assert.equal(carries({ assets: [{ name: "Polaris-0.1.162-x64.DMG" }] }, PRODUCTS.desktop.slots[2]), true);
});

test("desktop keeps the newest and the newest Intel Mac build the newest one lacks", () => {
    const desktop = plan("desktop");
    assert.deepEqual(desktop.keep, ["desktop-v0.1.163", "desktop-v0.1.162"]);
    assert.deepEqual(desktop.why["desktop-v0.1.162"], ["newest macos-x64-dmg"]);
    // 0.1.9 was published after the others but is the oldest version: the
    // updater picks by version, so this does too.
    assert.deepEqual(desktop.prune, ["desktop-v0.1.161", "desktop-v0.1.9"]);
});

test("a release superseded inside the grace period stays until a later run", () => {
    const extension = plan("extension");
    assert.deepEqual(extension.keep, ["extension-v0.1.373", "extension-v0.1.364"]);
    assert.match(extension.why["extension-v0.1.364"][0], /^superseded 30 min ago$/);
    assert.deepEqual(extension.prune, ["extension-v0.1.360"]);

    assert.deepEqual(plan("extension", { graceMs: 0 }).prune, ["extension-v0.1.364", "extension-v0.1.360"]);
});

test("prereleases and drafts are never deleted and do not count as the newest", () => {
    const extension = plan("extension", { graceMs: 0 });
    assert.deepEqual(extension.ignored, ["extension-v0.2.0-rc.1"]);

    const terminal = plan("terminal");
    assert.deepEqual(terminal.ignored, ["terminal-v0.2026.12.02.23.30.oss_00"]);
    // The draft still building does not replace the published one it will supersede.
    assert.ok(terminal.keep.includes("terminal-v0.2026.12.02.19.10.oss_00"));
    assert.ok(terminal.keep.includes("terminal-v0.2026.11.30.11.53.oss_00"));
    assert.deepEqual(plan("terminal", { graceMs: 0 }).prune, ["terminal-v0.2026.11.30.11.53.oss_00"]);
});

test("the repository's Latest release is never deleted", () => {
    const desktop = plan("desktop", { latestTag: "desktop-v0.1.161" });
    assert.ok(desktop.keep.includes("desktop-v0.1.161"));
    assert.deepEqual(desktop.why["desktop-v0.1.161"], ["repository's Latest release"]);
});

test("releases that are not versions are never touched, whatever their prefix", () => {
    for (const product of Object.keys(PRODUCTS)) {
        const { keep, prune, ignored } = plan(product, { graceMs: 0 });
        for (const tag of [...keep, ...prune, ...ignored]) {
            assert.ok(!["terminal-assets-v1", "app-catalog", "device-plugins", "device-addons"].includes(tag), `${product} looked at ${tag}`);
        }
    }
});

test("versions order numerically, not as text", () => {
    assert.deepEqual(plan("tv"), { keep: ["tv-v3.12"], prune: ["tv-v3.9"], ignored: [], why: { "tv-v3.12": ["newest"] } });
});

test("android releases go but their tags stay for F-Droid", () => {
    assert.deepEqual(plan("android").prune, ["android-v0.1.18"]);
    assert.equal(PRODUCTS.android.keepTags, true);
    assert.ok(!PRODUCTS.desktop.keepTags);
});

test("a product with one release, or none, deletes nothing", () => {
    assert.deepEqual(plan("cli").prune, []);
    assert.deepEqual(plan("desktop", { releases: [] }), { keep: [], prune: [], ignored: [], why: {} });
    assert.deepEqual(plan("desktop", { releases: RELEASES.slice(0, 1) }).prune, []);
});

test("a release with no publication date is left alone", () => {
    const releases = [...RELEASES, { id: 1, tag_name: "desktop-v0.1.100", draft: false, prerelease: false, published_at: null, assets: [] }];
    assert.ok(plan("desktop", { releases }).ignored.includes("desktop-v0.1.100"));
});
