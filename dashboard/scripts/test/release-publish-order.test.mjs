import { test } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { readFileSync, readdirSync } from "node:fs";

/**
 * A GitHub release is public, and the newest one, from the moment it is
 * published - whatever is attached to it yet. The terminal's installers were
 * built by a matrix whose every job published the release as it finished, so
 * `terminal-v0.2026.11.29.23.49.oss_00` was the newest release on the Downloads
 * page and in the in-app updater with no Windows installer on it
 * (docs/bugs/BUG-0135). These hold the order: draft, upload everything, check,
 * publish - and never from inside a matrix.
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

/** The jobs of a workflow, by id, as the text of each one's block. */
function jobs(source) {
    const lines = source.split("\n");
    const start = lines.findIndex((line) => /^jobs:\s*$/.test(line));
    const found = new Map();
    let id = null;
    for (const line of lines.slice(start + 1)) {
        const header = /^ {2}([A-Za-z0-9_-]+):\s*$/.exec(line);
        if (header) {
            id = header[1];
            found.set(id, "");
        } else if (/^\S/.test(line)) {
            break;
        } else if (id) {
            found.set(id, `${found.get(id)}${line}\n`);
        }
    }
    return found;
}

/** Whether a block of workflow text publishes a release as it runs: the
 *  release action (which publishes once its files are up), a `gh release
 *  create` that is not a draft, or a `gh release edit --draft=false`. */
function publishes(block) {
    if (/uses:\s*softprops\/action-gh-release/.test(block) && !/draft:\s*true/.test(block)) {
        return true;
    }
    const create = block.match(/gh release create[^\n]*(?:\\\n[^\n]*)*/g) ?? [];
    if (create.some((command) => !command.includes("--draft"))) return true;
    return /gh release edit[^\n]*--draft=false/.test(block);
}

test("no matrix job publishes a release, in any workflow", () => {
    for (const name of readdirSync(workflows).filter((file) => /\.ya?ml$/.test(file))) {
        for (const [id, block] of jobs(read(name))) {
            if (!/^\s+matrix:/m.test(block)) continue;
            assert.equal(
                publishes(block),
                false,
                `${name}: job "${id}" is a matrix and publishes a release, so the first platform to finish makes it public without the others`
            );
        }
    }
});

const terminal = jobs(read("terminal-release.yml"));

test("the terminal release starts as a draft, never marked latest", () => {
    const draft = terminal.get("draft");
    assert.ok(draft, "a job creates the release before any platform builds");
    assert.match(draft, /gh release create "\$TAG" --draft/);
    assert.match(draft, /--latest=false/);
    assert.match(terminal.get("build") ?? "", /needs: draft/);
});

test("each platform uploads to the draft and publishes nothing", () => {
    const build = terminal.get("build") ?? "";
    assert.match(build, /gh release upload "\$TAG" "\$FILE" --clobber/);
    assert.equal(publishes(build), false);
});

test("the release is published last, only with every installer on it", () => {
    const publish = terminal.get("publish") ?? "";
    assert.match(publish, /needs: \[draft, build\]/);
    assert.match(publish, /!cancelled\(\)/);
    for (const installer of [
        "PolarisTerminalSetup.exe",
        "PolarisTerminal.dmg",
        "PolarisTerminal-x86_64.AppImage"
    ]) {
        assert.ok(publish.includes(installer), `${installer} is checked before publishing`);
    }
    // Missing one fails before the edit, unless a person asked for it by hand.
    const check = publish.indexOf('if [ "$PARTIAL" != "true" ]');
    const edit = publish.indexOf("gh release edit");
    assert.ok(check > 0 && edit > check, "the check runs before the publish");
    assert.match(publish, /gh release edit "\$TAG" --draft=false --latest=false/);
});
