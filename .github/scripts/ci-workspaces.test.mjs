import * as url from "node:url";
import { test } from "node:test";
import * as path from "node:path";
import * as assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { select, asArguments } from "./ci-workspaces.mjs";

const script = path.join(path.dirname(url.fileURLToPath(import.meta.url)), "ci-workspaces.mjs");

const workspaces = [
    { name: "@polaris/web", scripts: { test: "vitest run", typecheck: "tsc" } },
    { name: "@polaris/core", scripts: { test: "vitest run", typecheck: "tsc" } },
    { name: "@polaris/extension", scripts: { test: "vitest run", typecheck: "tsc" } },
    { name: "@polaris-app/places", scripts: {} }
];

function run(args, input) {
    return spawnSync(process.execPath, [script, ...args], { windowsHide: true, input: JSON.stringify(input), encoding: "utf8" });
}

test("only keeps the named workspaces that have the script", () => {
    assert.deepEqual(select(workspaces, "test", "only", ["@polaris/extension", "@polaris-app/places"]), ["@polaris/extension"]);
});

test("except keeps every other workspace that has the script", () => {
    assert.deepEqual(select(workspaces, "test", "except", ["@polaris/web", "@polaris/extension"]), ["@polaris/core"]);
});

test("a workspace without the script is never selected", () => {
    assert.deepEqual(select(workspaces, "lint", "except", []), []);
});

test("arguments are in the form npm takes", () => {
    assert.equal(asArguments(["@polaris/core", "@polaris/web"]), "-w @polaris/core -w @polaris/web");
    assert.equal(asArguments([]), "");
});

test("the script prints the selection", () => {
    const result = run(["typecheck", "except", "@polaris/extension"], workspaces);
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.stdout, "-w @polaris/web -w @polaris/core");
});

test("a name that matches no workspace fails instead of selecting the wrong set", () => {
    const result = run(["test", "except", "@polaris/renamed"], workspaces);
    assert.equal(result.status, 1);
    assert.match(result.stderr, /no workspace is called @polaris\/renamed/);
});

test("a bad mode is refused", () => {
    assert.equal(run(["test", "sometimes"], workspaces).status, 2);
});
