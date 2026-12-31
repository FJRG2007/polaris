/**
 * Guards and publishes `runner/circleci.yml`, the file every install's CircleCI
 * project runs from this repository.
 *
 *   node --experimental-strip-types .github/scripts/circleci-runner.mjs check
 *   node .github/scripts/circleci-runner.mjs tag
 *
 * `check` fails unless the file is exactly the generator's output and still only
 * decrypts and boots. `tag` creates the immutable tag the dashboard names
 * (lib/runners/backends/circleci.ts) and refuses one holding other content.
 */

import * as url from "node:url";
import * as path from "node:path";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";

const root = path.resolve(path.dirname(url.fileURLToPath(import.meta.url)), "..", "..");
export const FILE = "runner/circleci.yml";
const BACKENDS = "dashboard/apps/web/src/lib/runners/backends";
const DECRYPT =
    "openssl enc -d -aes-256-cbc -pbkdf2 -iter 100000 -md sha256 -a -A -pass env:POLARIS_RUNNER_KEY | gunzip | bash";
/** Keys that would let the file do more than boot the sealed script. */
const FORBIDDEN = /^\s*(?:-\s*)?(orbs|checkout|context|setup|docker|environment|add_ssh_keys|filters|triggers)\b/m;

export const tagName = (content) => `circleci-runner-${createHash("sha256").update(content).digest("hex").slice(0, 16)}`;

/** What is wrong with the file. The shape is held here as well as against the
 *  generator, so changing the generator alone cannot widen what the file does. */
export function problems(content, rendered) {
    const found = [];
    if (content !== rendered) found.push(`${FILE} is not what the generator renders`);
    const key = content.match(FORBIDDEN);
    if (key) found.push(`${FILE} may not use "${key[1]}"`);
    if ((content.match(/^\s*- run\b/gm) ?? []).length !== 1) found.push(`${FILE} must have exactly one run step`);
    const command = content.match(/command: \|\n((?: {12}.*\n)+)/)?.[1] ?? "";
    const lines = command.split("\n").filter(Boolean);
    const boot = /^ {12}printf '%s' "(?:<< pipeline\.parameters\.p\d+ >>)+" \| (.*)$/;
    if (lines.length !== 1 || lines[0].match(boot)?.[1] !== DECRYPT)
        found.push(`${FILE} may only decrypt the sealed script and run it`);
    return found;
}

const read = () => readFileSync(path.join(root, FILE), "utf8").replace(/\r\n/g, "\n");

async function check() {
    const load = (name) => import(url.pathToFileURL(path.join(root, BACKENDS, name)).href);
    const [{ renderCircleciConfig }, { PAYLOAD_DECRYPT }] = await Promise.all([
        load("circleci-config.ts"),
        load("payload.ts")
    ]);
    const found = problems(read(), renderCircleciConfig(PAYLOAD_DECRYPT));
    for (const problem of found) console.error(`::error::${problem}`);
    if (found.length > 0) process.exit(1);
}

/** Create the tag at this commit, or confirm the one there holds this content. */
export function publishTag({ content, repo, sha, gh }) {
    const tag = tagName(content);
    const held = () => {
        try {
            const at = `repos/${repo}/contents/${FILE}?ref=refs/tags/${tag}`;
            return gh(["api", "-H", "Accept: application/vnd.github.raw", at]);
        } catch (caught) {
            if (String(caught.stderr ?? "").includes("HTTP 404")) return null;
            throw caught;
        }
    };
    const before = held();
    if (before === null) gh(["api", `repos/${repo}/git/refs`, "-f", `ref=refs/tags/${tag}`, "-f", `sha=${sha}`]);
    else if (before !== content) throw new Error(`the tag ${tag} holds another ${FILE}: it must never move`);
    return { tag, created: before === null };
}

async function main(command) {
    if (command === "check") return check();
    if (command !== "tag") throw new Error("expected check or tag");
    const { GITHUB_REPOSITORY: repo, GITHUB_SHA: sha } = process.env;
    if (!repo || !sha) throw new Error("GITHUB_REPOSITORY and GITHUB_SHA are required");
    const gh = (args) => execFileSync("gh", args, { windowsHide: true, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    const { tag, created } = publishTag({ content: read(), repo, sha, gh });
    console.log(`${tag} ${created ? "created" : "already published"}`);
}

if (process.argv[1] && import.meta.url === url.pathToFileURL(process.argv[1]).href) {
    main(process.argv[2]).catch((error) => {
        console.error(`::error::${error.message}`);
        process.exit(1);
    });
}
