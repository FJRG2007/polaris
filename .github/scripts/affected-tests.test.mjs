// node --test .github/scripts/affected-tests.test.mjs
//
// The selector against a small repository written to a temp folder: each case
// is a change and the test files it must (and must not) choose.

import * as fs from "node:fs";
import * as os from "node:os";
import { test } from "node:test";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import * as assert from "node:assert/strict";

const here = path.dirname(fileURLToPath(import.meta.url));
// The dashboard's own TypeScript, as CI installs it.
process.env.AFFECTED_TESTS_TYPESCRIPT ??= path.resolve(here, "../../dashboard");
const { buildIndex, select, plan, scopes, standaloneDirs, reachesStandalone } = await import("./affected-tests.mjs");

const WEB = "dashboard/apps/web";
const FILES = {
    [`${WEB}/package.json`]: JSON.stringify({ name: "@polaris/web", dependencies: { "@polaris/core": "*" } }),
    [`${WEB}/tsconfig.json`]: `{ "compilerOptions": { "paths": { "@/*": ["./src/*"] } } }`,
    [`${WEB}/vitest.config.ts`]: `export default { test: { setupFiles: ["./test/setup/polls.ts", "./test/setup/apps.ts"] } };`,
    // The setup: one eager import, one module mocked with a lazy factory, a read of every app's manifest.
    [`${WEB}/test/setup/polls.ts`]: [
        `import { vi } from "vitest";`,
        `import "@/lib/boot";`,
        `vi.mock("@/lib/polls", () => ({ poll: async () => (await import("@/lib/heavy")).heavy() }));`
    ].join("\n"),
    [`${WEB}/test/setup/apps.ts`]: [
        `import { join } from "node:path";`,
        `import { readdirSync, readFileSync } from "node:fs";`,
        `const APPS = join(__dirname, "../../..");`,
        `for (const name of readdirSync(APPS)) readFileSync(join(APPS, name, "package.json"), "utf8");`
    ].join("\n"),
    [`${WEB}/src/lib/boot.ts`]: `export const booted = true;`,
    [`${WEB}/src/lib/polls.ts`]: `export const poll = () => 1;`,
    [`${WEB}/src/lib/heavy.ts`]: `export const heavy = () => 2;`,
    [`${WEB}/src/lib/chat/send.ts`]: `import { format } from "./format";\nexport const send = () => format();`,
    [`${WEB}/src/lib/chat/format.ts`]: `export const format = () => "x";`,
    [`${WEB}/src/lib/mail/inbox.ts`]: `import type { Shape } from "../chat/format-types";\nexport const inbox = (s: Shape) => s;`,
    [`${WEB}/src/lib/chat/format-types.ts`]: `export type Shape = string;`,
    [`${WEB}/src/app/page.tsx`]: `export default function Page() { return null; }`,
    [`${WEB}/src/app/(app)/mail/view.tsx`]: `export const View = 1;`,
    [`${WEB}/src/components/a/one.tsx`]: `export const one = 1;`,
    [`${WEB}/src/components/b/two.tsx`]: `export const two = 2;`,
    [`${WEB}/test/chat/send.test.ts`]: `import { send } from "@/lib/chat/send";\nsend();`,
    [`${WEB}/test/mail/inbox.test.ts`]: `import { inbox } from "@/lib/mail/inbox";\ninbox("a");`,
    [`${WEB}/test/polls/poll.test.ts`]: `import { poll } from "@/lib/polls";\npoll();`,
    [`${WEB}/test/core/core.test.ts`]: `import { core } from "@polaris/core";\ncore();`,
    [`${WEB}/test/core/sdk.test.ts`]: `import { sdk } from "@polaris/sdk/client";\nsdk();`,
    // Source read by path, three ways.
    [`${WEB}/test/source/page-source.test.ts`]: [
        `import { readFileSync } from "node:fs";`,
        `import { join } from "node:path";`,
        `readFileSync(join(process.cwd(), "src/app/page.tsx"), "utf8");`
    ].join("\n"),
    [`${WEB}/test/source/mail-source.test.ts`]: [
        `import { readFile } from "node:fs/promises";`,
        `const SRC = new URL("../../src/", import.meta.url).pathname;`,
        "await readFile(`${SRC}app/(app)/mail/view.tsx`, \"utf8\");"
    ].join("\n"),
    [`${WEB}/test/source/every-component.test.ts`]: [
        `import { readdirSync, readFileSync, statSync } from "node:fs";`,
        `import { join } from "node:path";`,
        `const ROOT = join(process.cwd(), "src/components");`,
        `function walk(dir: string): string[] {`,
        `    return readdirSync(dir).flatMap((name) => {`,
        `        const full = join(dir, name);`,
        `        return statSync(full).isDirectory() ? walk(full) : [full];`,
        `    });`,
        `}`,
        `for (const file of walk(ROOT)) readFileSync(file, "utf8");`
    ].join("\n"),
    [`${WEB}/test/source/listing.test.ts`]: [
        `import { readdirSync } from "node:fs";`,
        `import { join } from "node:path";`,
        `readdirSync(join(process.cwd(), "src/components"));`
    ].join("\n"),
    // A read nothing can be folded from: always runs.
    [`${WEB}/test/source/opaque.test.ts`]: [
        `import { readFileSync } from "node:fs";`,
        `export const read = (file: string) => readFileSync(file, "utf8");`
    ].join("\n"),
    "dashboard/packages/core/package.json": JSON.stringify({ name: "@polaris/core", version: "1.0.0" }),
    "dashboard/packages/core/src/index.ts": `export const core = () => 1;`,
    "dashboard/packages/core/test/index.test.ts": `import "../src/index";`,
    "dashboard/packages/core/README.md": "# core",
    "dashboard/packages/sdk/package.json": JSON.stringify({ name: "@polaris/sdk", dependencies: { "@polaris/core": "*" } }),
    "dashboard/packages/sdk/src/client.ts": `export const sdk = () => 1;`,
    "dashboard/packages/other/package.json": JSON.stringify({ name: "@polaris/other" }),
    "dashboard/packages/other/src/index.ts": `export const other = 1;`,
    "dashboard/apps/extension/package.json": JSON.stringify({ name: "@polaris/extension", version: "1.0.0" }),
    "dashboard/apps/extension/src/popup.ts": `export const popup = 1;`
};

const root = fs.mkdtempSync(path.join(os.tmpdir(), "affected-tests-"));
for (const [file, text] of Object.entries(FILES)) {
    fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
    fs.writeFileSync(path.join(root, file), `${text}\n`);
}
const index = buildIndex(root, { files: Object.keys(FILES) });
const t = (name) => `${WEB}/test/${name}`;
/** The tests a change selects, minus the ones that always run. */
const chosen = (changed, options = {}) => {
    const result = select(index, changed, { addedOrRemoved: [], ...options });
    return { mode: result.mode, tests: result.tests.filter((each) => !index.unresolvedTests.includes(each)).sort() };
};

test("a chat change selects only the tests that import the chat", () => {
    assert.deepEqual(chosen([`${WEB}/src/lib/chat/format.ts`]), { mode: "selected", tests: [t("chat/send.test.ts")] });
});

test("a type-only import is not a dependency", () => {
    assert.deepEqual(chosen([`${WEB}/src/lib/chat/format-types.ts`]).tests, []);
});

test("a workspace package change selects its importers and its dependents' importers", () => {
    assert.deepEqual(chosen(["dashboard/packages/core/src/index.ts"]).tests, [t("core/core.test.ts"), t("core/sdk.test.ts")]);
    assert.deepEqual(chosen(["dashboard/packages/sdk/src/client.ts"]).tests, [t("core/sdk.test.ts")]);
    assert.deepEqual(chosen(["dashboard/packages/other/src/index.ts"]).tests, []);
});

test("a package's own tests and docs reach nobody who imports it", () => {
    assert.deepEqual(chosen(["dashboard/packages/core/test/index.test.ts", "dashboard/packages/core/README.md"]).tests, []);
});

test("a file a test reads by path selects that test", () => {
    assert.deepEqual(chosen([`${WEB}/src/app/page.tsx`]).tests, [t("source/page-source.test.ts")]);
    assert.deepEqual(chosen([`${WEB}/src/app/(app)/mail/view.tsx`]).tests, [t("source/mail-source.test.ts")]);
});

test("a folder walk is every file under the folder it is handed", () => {
    assert.deepEqual(chosen([`${WEB}/src/components/b/two.tsx`]).tests, [t("source/every-component.test.ts")]);
});

test("a listing changes only when an entry of the folder is added or removed", () => {
    assert.deepEqual(chosen([`${WEB}/src/components/a/one.tsx`]).tests, [t("source/every-component.test.ts")]);
    const added = `${WEB}/src/components/c.tsx`;
    assert.deepEqual(chosen([added], { addedOrRemoved: [added] }).tests, [t("source/every-component.test.ts"), t("source/listing.test.ts")]);
});

test("a test whose read cannot be tied to any path always runs", () => {
    assert.deepEqual(index.unresolvedTests, [t("source/opaque.test.ts")]);
    assert.ok(select(index, [`${WEB}/src/lib/chat/format.ts`]).tests.includes(t("source/opaque.test.ts")));
});

test("what every test loads runs the whole suite", () => {
    for (const file of [`${WEB}/vitest.config.ts`, `${WEB}/test/setup/polls.ts`, `${WEB}/src/lib/boot.ts`, "dashboard/package.json", "dashboard/.npmrc",
        ".github/workflows/dashboard-ci.yml", ".github/actions/workspace-packages/action.yml"]) {
        const result = select(index, [file]);
        assert.equal(result.mode, "full", file);
        assert.equal(result.tests.length, index.tests.length, file);
    }
    assert.equal(select(index, [`${WEB}/src/lib/chat/format.ts`], { lockReaches: true }).mode, "full");
});

test("what the setup loads lazily counts only for tests that load its owner", () => {
    assert.deepEqual(chosen([`${WEB}/src/lib/heavy.ts`]), { mode: "selected", tests: [t("polls/poll.test.ts")] });
});

test("the setup reads each app's manifest, so a real manifest change is global and a version bump is not", () => {
    assert.equal(select(index, ["dashboard/apps/extension/package.json"]).mode, "full");
    assert.notEqual(select(index, ["dashboard/apps/extension/package.json"], { versionOnly: ["dashboard/apps/extension/package.json"] }).mode, "full");
});

test("a change nothing reaches selects nothing but the tests that always run", () => {
    const result = select(index, ["dashboard/apps/extension/src/popup.ts"], { addedOrRemoved: [] });
    assert.equal(result.mode, "selected");
    assert.deepEqual(result.tests, index.unresolvedTests);
});

test("a changed snapshot selects the test it belongs to", () => {
    assert.deepEqual(chosen([t("mail/__snapshots__/inbox.test.ts.snap")]).tests, [t("mail/inbox.test.ts")]);
});

test("a changed test file selects itself", () => {
    assert.deepEqual(chosen([t("mail/inbox.test.ts")]).tests, [t("mail/inbox.test.ts")]);
});

test("a small selection is one job, a large one up to eight, most of the suite is the whole suite", () => {
    const tests = (count, prefix = "test/a/") => Array.from({ length: count }, (_, at) => `${prefix}${at}.test.ts`);
    assert.deepEqual(plan({ mode: "selected", reason: "r", tests: tests(12), total: 4000 }), { mode: "selected", reason: "r", shards: "[1]", shard_total: "1", mls: "false" });
    assert.equal(plan({ mode: "selected", reason: "r", tests: tests(2000), total: 4000 }).shard_total, "5");
    assert.equal(plan({ mode: "selected", reason: "r", tests: tests(3000), total: 4000 }).mode, "full");
    assert.equal(plan({ mode: "full", reason: "r", tests: [], total: 4000 }).shard_total, "8");
    assert.equal(plan({ mode: "none", reason: "r", tests: [], total: 4000 }).shard_total, "0");
    assert.equal(plan({ mode: "selected", reason: "r", tests: tests(1, "test/chat/e2ee/"), total: 4000 }).mls, "true");
});

// BUG-0277: a change to a release workflow and its script alone skipped the
// script tests that read the workflows, and main went red.
test("a change to any workflow, CI script, action or dependabot.yml runs the script tests", () => {
    for (const file of [".github/workflows/terminal-release.yml", ".github/scripts/terminal-publish.sh", ".github/actions/workspace-packages/action.yml",
        ".github/dependabot.yml", "dashboard/scripts/release-version.mjs", "dashboard/scripts/test/release-publish-order.test.mjs"]) {
        assert.equal(scopes([file]).scripts, true, file);
    }
    assert.equal(scopes(["dashboard/apps/web/src/lib/chat/send.ts", "docs/bugs/README.md"]).scripts, false);
    assert.deepEqual(scopes(null), { ci_only: false, scripts: true });
});

test("only CI files skip the dashboard's own jobs, unless they are what those jobs run", () => {
    assert.deepEqual(scopes([".github/workflows/terminal-release.yml", ".github/scripts/terminal-publish.sh"]), { ci_only: true, scripts: true });
    for (const file of [".github/workflows/dashboard-ci.yml", ".github/workflows/chat-e2ee-e2e.yml", ".github/actions/workspace-packages/action.yml",
        ".github/scripts/ci-workspaces.mjs", ".github/scripts/npm-lock-reaches.mjs", ".github/scripts/affected-tests.mjs", ".github/scripts/ci-tree-pass.mjs"]) {
        assert.equal(scopes([".github/workflows/terminal-release.yml", file]).ci_only, false, file);
    }
    assert.equal(scopes([".github/workflows/terminal-release.yml", "dashboard/package.json"]).ci_only, false);
    assert.equal(scopes([]).ci_only, false);
});

test("the standalone apps run only for changes that reach them (BUG-0384)", () => {
    const workspaces = new Map([
        ["@polaris/extension", { dir: "dashboard/apps/extension", deps: ["@polaris/core", "@polaris/ui"] }],
        ["@polaris/site", { dir: "dashboard/apps/site", deps: ["@polaris/ui"] }],
        ["@polaris/companion", { dir: "dashboard/apps/companion", deps: [] }],
        ["@polaris/streamdeck", { dir: "dashboard/apps/streamdeck", deps: [] }],
        ["@polaris/ui", { dir: "dashboard/packages/ui", deps: ["@polaris/config", "@polaris/core"] }],
        ["@polaris/core", { dir: "dashboard/packages/core", deps: [] }],
        ["@polaris/config", { dir: "dashboard/packages/config", deps: [] }],
        ["@polaris/auth", { dir: "dashboard/packages/auth", deps: ["@polaris/core"] }],
        ["@polaris/web", { dir: "dashboard/apps/web", deps: ["@polaris/auth", "@polaris/ui"] }]
    ]);
    const dirs = standaloneDirs(workspaces);
    assert.deepEqual(dirs, [
        "dashboard/apps/companion",
        "dashboard/apps/extension",
        "dashboard/apps/site",
        "dashboard/apps/streamdeck",
        "dashboard/packages/config",
        "dashboard/packages/core",
        "dashboard/packages/ui"
    ]);
    const never = () => assert.fail("the lockfile was not changed");
    // The web app and a package only it uses: nothing for the standalone apps.
    assert.equal(reachesStandalone(["dashboard/apps/web/src/app/page.tsx", "dashboard/packages/auth/src/auth.ts"], dirs, never), false);
    assert.equal(reachesStandalone(["docs/bugs/calls/BUG-0001-x.md"], dirs, never), false);
    // Their own code, what they depend on, the root config and this job's own files.
    for (const file of [
        "dashboard/apps/extension/src/background.ts",
        "dashboard/packages/ui/src/button.tsx",
        "dashboard/packages/config/eslint.js",
        "dashboard/package.json",
        "dashboard/tsconfig.base.json",
        "dashboard/patches/wxt+0.0.0.patch",
        ".github/workflows/dashboard-ci.yml",
        ".github/scripts/affected-tests.mjs"
    ]) {
        assert.equal(reachesStandalone([file], dirs, never), true, file);
    }
    // The lockfile counts only when it changes what they install.
    assert.equal(reachesStandalone(["dashboard/package-lock.json"], dirs, () => false), false);
    assert.equal(reachesStandalone(["dashboard/package-lock.json"], dirs, () => true), true);
    // A diff that cannot be read runs them.
    assert.equal(reachesStandalone(null, dirs, never), true);
});
