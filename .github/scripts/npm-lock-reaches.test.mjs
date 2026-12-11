import { test } from "node:test";
import * as assert from "node:assert/strict";
import { reaches, closure } from "./npm-lock-reaches.mjs";

/** A small workspace lockfile: a root with dev tools, two workspaces and a linked one. */
function lock() {
    return {
        name: "polaris-dashboard",
        version: "0.4.6",
        lockfileVersion: 3,
        packages: {
            "": { name: "polaris-dashboard", version: "0.4.6", workspaces: ["packages/*", "apps/*"], devDependencies: { vitest: "4.1.11" } },
            "apps/extension": { name: "@polaris/extension", version: "0.1.364", dependencies: { "@polaris/core": "0.1.0", "left-pad": "1.3.0" } },
            "apps/web": { name: "@polaris/web", version: "0.4.6", dependencies: { "@polaris/core": "0.1.0", htmlparser2: "8.0.2", zod: "4.0.0" } },
            "packages/core": { name: "@polaris/core", version: "0.1.0", dependencies: { zod: "3.25.0" } },
            "packages/core-rs": { name: "@polaris/core-rs", version: "0.1.0", devDependencies: { tsup: "8.3.5" } },
            "node_modules/@polaris/core": { resolved: "packages/core", link: true },
            "node_modules/@polaris/extension": { resolved: "apps/extension", link: true },
            "node_modules/@polaris/web": { resolved: "apps/web", link: true },
            "node_modules/@polaris/core-rs": { resolved: "packages/core-rs", link: true },
            "node_modules/vitest": { version: "4.1.11", integrity: "sha512-v", dependencies: { tinyspy: "^4" } },
            "node_modules/tinyspy": { version: "4.0.0", integrity: "sha512-t" },
            "node_modules/tsup": { version: "8.3.5", integrity: "sha512-s" },
            "node_modules/zod": { version: "3.25.0", integrity: "sha512-z" },
            "node_modules/left-pad": { version: "1.3.0", integrity: "sha512-l" },
            "node_modules/htmlparser2": { version: "8.0.2", integrity: "sha512-h" },
            "apps/web/node_modules/zod": { version: "4.0.0", integrity: "sha512-z4" }
        }
    };
}

function edit(change) {
    const next = lock();
    change(next.packages, next);
    return next;
}

test("a workspace version bump alone changes nothing", () => {
    const after = edit((packages, whole) => {
        packages["apps/extension"].version = "0.1.373";
        packages[""].version = "0.4.7";
        whole.version = "0.4.7";
    });
    assert.equal(reaches(lock(), after), false);
    assert.equal(reaches(lock(), after, ["", "packages/core-rs"]), false);
    assert.equal(reaches(lock(), after, ["apps/extension"]), false);
});

test("identical lockfiles change nothing", () => {
    assert.equal(reaches(lock(), lock()), false);
});

test("an installed package moving to another version is a change", () => {
    const after = edit((packages) => {
        packages["node_modules/tinyspy"] = { version: "4.0.1", integrity: "sha512-t2" };
    });
    assert.equal(reaches(lock(), after), true);
    // vitest is a root dev tool, so the core-rs install reaches it through vitest.
    assert.equal(reaches(lock(), after, ["", "packages/core-rs"]), true);
});

test("a package added to the tree is a change", () => {
    const after = edit((packages) => {
        packages["node_modules/new-dep"] = { version: "1.0.0", integrity: "sha512-n" };
        packages["apps/web"].dependencies["new-dep"] = "1.0.0";
    });
    assert.equal(reaches(lock(), after), true);
    assert.equal(reaches(lock(), after, ["apps/web"]), true);
});

test("a dependency outside the named workspaces is not a change for them", () => {
    const after = edit((packages) => {
        packages["node_modules/left-pad"] = { version: "1.3.1", integrity: "sha512-l2" };
    });
    assert.equal(reaches(lock(), after, ["", "packages/core-rs"]), false);
    assert.equal(reaches(lock(), after, ["apps/extension"]), true);
});

test("declaring a package that is already installed changes the declaring workspace only", () => {
    const after = edit((packages) => {
        packages["apps/extension"].dependencies.htmlparser2 = "8.0.2";
    });
    assert.equal(reaches(lock(), after), false);
    assert.equal(reaches(lock(), after, ["", "packages/core-rs"]), false);
    assert.equal(reaches(lock(), after, ["apps/extension"]), true);
});

test("a dependency reached through a linked workspace is followed", () => {
    const after = edit((packages) => {
        packages["node_modules/zod"] = { version: "3.25.1", integrity: "sha512-z2" };
    });
    assert.equal(reaches(lock(), after, ["apps/extension"]), true);
});

test("a changed install script or integrity is a change", () => {
    const after = edit((packages) => {
        packages["node_modules/tsup"].integrity = "sha512-other";
    });
    assert.equal(reaches(lock(), after), true);
    assert.equal(reaches(lock(), after, ["packages/core-rs"]), true);
});

test("a lockfile it cannot read, or of another format, answers true", () => {
    assert.equal(reaches(null, lock()), true);
    assert.equal(reaches(lock(), {}), true);
    assert.equal(reaches(lock(), edit((packages, whole) => { whole.lockfileVersion = 4; })), true);
});

test("a nested copy is resolved before the hoisted one", () => {
    const reached = closure(lock(), ["apps/web"]);
    assert.ok("apps/web/node_modules/zod" in reached);
    // ...while the core package it links to still reaches the hoisted copy.
    assert.ok("node_modules/zod" in reached);
});
