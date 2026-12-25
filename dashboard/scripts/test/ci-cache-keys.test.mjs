import { test } from "node:test";
import { readFileSync, readdirSync } from "node:fs";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

/**
 * Dashboard CI restores the built packages that dashboard-cache.yml saves on
 * main, and a cache is only found by its exact key. The packages key lives once,
 * in .github/actions/workspace-packages; one written anywhere else is a cache
 * nobody ever hits, so CI quietly goes back to building everything. These fail
 * first.
 *
 * No web build in CI carries webpack's compile cache (BUG-0308): holding and
 * serializing it took the compile worker to 14 GB on a 16 GB runner.
 */

const workflows = join(
    dirname(fileURLToPath(import.meta.url)),
    "..",
    "..",
    "..",
    ".github",
    "workflows"
);
const read = (name) => readFileSync(join(workflows, name), "utf8");

/** Every `key:` line of a workflow whose value starts with `prefix`. */
function keys(source, prefix) {
    return source
        .split("\n")
        .map((line) => /^\s*key:\s*(.+)$/.exec(line)?.[1].trim())
        .filter((key) => key?.startsWith(prefix));
}

const ci = read("dashboard-ci.yml");
const warm = read("dashboard-cache.yml");

test("every workflow takes the built packages from the one shared action", () => {
    const uses = /uses:\s*\.\/\.github\/actions\/workspace-packages/g;
    assert.equal(
        ci.match(uses)?.length,
        5,
        "the checks job, the standalone apps, the web test shards, the MLS devices job and the app build"
    );
    assert.equal(warm.match(uses)?.length, 1, "the warming build");
    for (const name of readdirSync(workflows).filter((file) => file.endsWith(".yml")))
        assert.deepEqual(keys(read(name), "packages-"), [], `${name} writes its own packages key`);
});

test("the packages key leaves out everything the build writes, and is saved as restored", () => {
    const action = readFileSync(join(workflows, "..", "actions", "workspace-packages", "action.yml"), "utf8");
    const [key] = keys(action, "packages-");
    assert.ok(key, "the action defines the packages key");
    for (const output of ["dist", "node_modules", "db/generated"])
        assert.match(key, new RegExp(`'!dashboard/packages/[^']*${output}/\\*\\*'`), output);
    assert.match(action, /key:\s*\$\{\{\s*steps\.restore\.outputs\.cache-primary-key\s*\}\}/);
    assert.match(action, /if:\s*steps\.build\.outcome == 'success'/, "saved only after a build that passed");
});

test("every web build in CI runs without the compile cache, and none restores one", () => {
    let builds = 0;
    for (const name of readdirSync(workflows).filter((file) => file.endsWith(".yml"))) {
        const source = read(name);
        assert.doesNotMatch(source, /path:\s*dashboard\/apps\/web\/\.next\/cache/, `${name} carries a Next cache`);
        assert.deepEqual(keys(source, "next-"), [], `${name} keys a Next cache`);
        // Each `npm run build -w @polaris/web` step, up to the next step.
        for (const step of source.split(/\n\s*- /).filter((part) => /npm run build -w @polaris\/web/.test(part))) {
            builds++;
            assert.match(step, /POLARIS_BUILD_COMPILE_CACHE:\s*"off"/, `${name} builds the web app with the compile cache`);
        }
    }
    assert.equal(builds, 4, "dashboard-ci.yml, chat-e2ee-e2e.yml, polar-code-e2e.yml and notes-e2e.yml");
});
