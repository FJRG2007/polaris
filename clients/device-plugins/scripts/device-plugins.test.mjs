// node --test scripts/device-plugins/ - run by .github/workflows/device-plugins.yml before publishing.
import test from "node:test";
import { join } from "node:path";
import { asciiJson } from "./json.mjs";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { packagedPath, staleVersions } from "./version-guard.mjs";

const repo = fileURLToPath(new URL("../../../", import.meta.url));

test("the catalog's bytes are ASCII and read back to the same Spanish text", () => {
    const value = { label: { "es-ES": "Lo que hace cada botón", other: "Cómo giran \u{1F39B}" } };
    const text = asciiJson(value);
    assert.match(text, /^[\x20-\x7e]*$/);
    assert.deepEqual(JSON.parse(text), value);
    // Read as Latin-1, the way a reader without a charset does: still the same text.
    assert.deepEqual(JSON.parse(Buffer.from(text, "utf8").toString("latin1")), value);
});

test("every repository plugin's manifest is UTF-8 with no double-encoded text", () => {
    for (const id of readdirSync(join(repo, "clients", "device-plugins"), { withFileTypes: true }).filter((item) => item.isDirectory() && existsSync(join(repo, "clients", "device-plugins", item.name, "manifest.json"))).map((item) => item.name)) {
        const text = readFileSync(join(repo, "clients", "device-plugins", id, "manifest.json"), "utf8");
        assert.doesNotMatch(text, /Ã[\u0080-¿]|�/, `${id}/manifest.json holds double-encoded text`);
    }
});

test("only packaged files count as a change of the package", () => {
    assert.equal(packagedPath("hercules-stream100", "clients/device-plugins/hercules-stream100/any/main.cjs"), true);
    assert.equal(packagedPath("hercules-stream100", "clients/device-plugins/hercules-stream100/manifest.json"), true);
    assert.equal(packagedPath("hercules-stream100", "crates/polaris-stream100/src/plugin.rs"), true);
    assert.equal(packagedPath("hercules-stream100", "clients/device-plugins/hercules-stream100/listing.json"), false);
    assert.equal(packagedPath("hercules-stream100", "clients/device-plugins/hercules-stream100/picture.webp"), false);
    assert.equal(packagedPath("hercules-stream100", "crates/polaris-stream100/tests/integration.rs"), false);
    assert.equal(packagedPath("hercules-stream100", "clients/device-plugins/other/any/main.cjs"), false);
});

test("what cargo never compiles into the module is not a change of the package", () => {
    assert.equal(packagedPath("hercules-stream100", "crates/polaris-stream100/examples/manifest.rs"), false);
    assert.equal(packagedPath("hercules-stream100", "crates/polaris-stream100/benches/decode.rs"), false);
    assert.equal(packagedPath("hercules-stream100", "crates/polaris-stream100/README.md"), false);
    assert.equal(packagedPath("hercules-stream100", "crates/polaris-stream100-node/build.rs"), true);
    assert.equal(packagedPath("hercules-stream100", "crates/polaris-stream100/Cargo.toml"), true);
});

test("a package changed under a published version is refused; a raised version passes", () => {
    const published = [{ id: "hercules-stream100", version: "0.1.4" }];
    const changed = ["clients/device-plugins/hercules-stream100/any/main.cjs", "docs/device-plugins.md"];
    assert.deepEqual(staleVersions([{ id: "hercules-stream100", version: "0.1.4" }], published, changed), [
        { id: "hercules-stream100", version: "0.1.4", touched: ["clients/device-plugins/hercules-stream100/any/main.cjs"] }
    ]);
    assert.deepEqual(staleVersions([{ id: "hercules-stream100", version: "0.1.5" }], published, changed), []);
    assert.deepEqual(staleVersions([{ id: "hercules-stream100", version: "0.1.4" }], published, ["docs/device-plugins.md"]), []);
    assert.deepEqual(staleVersions([{ id: "new-one", version: "0.1.0" }], published, ["clients/device-plugins/new-one/any/main.cjs"]), []);
});

test("the Stream 100 keeps its knobs' levels beside its version folders and hands them to new apps every second", async () => {
    const { createRequire } = await import("node:module");
    const { posix, win32 } = await import("node:path");
    const entry = createRequire(import.meta.url)(join(repo, "clients", "device-plugins", "hercules-stream100", "any", "main.cjs"));
    assert.equal(entry.levelsFileFor("/home/a/.config/Polaris/plugins/packages/hercules-stream100/0.1.32", posix), "/home/a/.config/Polaris/plugins/packages/hercules-stream100/.state/knob-levels.json");
    assert.equal(entry.levelsFileFor(win32.join("C:", "Users", "a", "AppData", "Roaming", "Polaris", "plugins", "packages", "hercules-stream100", "0.1.32"), win32), win32.join("C:", "Users", "a", "AppData", "Roaming", "Polaris", "plugins", "packages", "hercules-stream100", ".state", "knob-levels.json"));
    // A checkout is not an install: nothing is written into it.
    assert.equal(entry.levelsFileFor("/src/polaris/clients/device-plugins/hercules-stream100/any", posix), null);

    const remembered = [];
    let keeps = 0;
    let failing = false;
    const noTick = () => {};
    let tick = noTick;
    const logs = [];
    const native = {
        Reader: class {
            next() {
                return new Promise(() => {});
            }
            close() {}
        },
        Controller: class {
            feed() {
                return [];
            }
            setSettings() {}
            reset() {}
            setLocale() {}
            remember(path) {
                remembered.push(path);
            }
            keep() {
                keeps += 1;
                if (failing) throw new Error("denied");
                return 0;
            }
        },
        settingsFromPlugin: (values) => values,
        ownershipJson: () => "{}"
    };
    let listener = () => {};
    entry.run({
        port: { postMessage: (message) => message.type === "log" && logs.push(message.text), on: (_, next) => (listener = next) },
        native,
        // The watcher is the first timer `start` sets; later ones (the hold tick) are not the one under test.
        every: (next) => (tick === noTick && (tick = next), 1),
        stopEvery: () => {},
        exit: () => {},
        levelsFile: "/plugins/packages/hercules-stream100/.state/knob-levels.json"
    });
    listener({ data: { type: "start", settings: { display: "mixer" }, locale: "en-US" } });
    assert.deepEqual(remembered, ["/plugins/packages/hercules-stream100/.state/knob-levels.json"]);
    assert.equal(keeps, 1);
    tick();
    assert.equal(keeps, 2);
    failing = true;
    tick();
    tick();
    assert.equal(logs.filter((text) => text.includes("knob's level")).length, 1);
});
