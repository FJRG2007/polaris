/**
 * Give the image's install step the same input whenever only a workspace's own
 * `version` moved.
 *
 * Most lockfile changes on main are nothing but a member raising its version (the
 * browser extension, the CLI), and each of them reran `npm ci` in the image build
 * and wrote a new multi-gigabyte dependency layer to the registry cache - minutes
 * of every publish spent installing and exporting exactly what was there before.
 * Run in the Dockerfile's `manifests` stage, over the copied manifests and lockfile
 * only: this sets those versions to one constant there, so the `deps` layer keys on
 * the dependencies alone. The builder's `COPY . .` puts the real files back.
 *
 * A workspace another member pins to an exact version keeps its own, since
 * changing it would break that pin; those move together with a real manifest
 * change anyway. One named with "*" is free to move.
 *
 *   node neutral-versions.mjs   (in the directory holding package-lock.json)
 */

import { join } from "node:path";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const NEUTRAL = "0.0.0";
const FIELDS = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const writeJson = (path, value) => writeFileSync(path, `${JSON.stringify(value, null, 2)}\n`);

const lock = readJson("package-lock.json");
// Workspace entries are keyed by their directory; installed packages by node_modules/.
const members = Object.entries(lock.packages).filter(
    ([key]) => key !== "" && !key.includes("node_modules/")
);
const names = new Set(members.map(([, entry]) => entry.name));

const pinned = new Set();
for (const [, entry] of [["", lock.packages[""]], ...members]) {
    for (const field of FIELDS) {
        for (const [name, spec] of Object.entries(entry[field] ?? {})) {
            if (names.has(name) && spec !== "*") pinned.add(name);
        }
    }
}

const neutralize = (directory, entry) => {
    entry.version = NEUTRAL;
    const manifest = join(directory || ".", "package.json");
    // Only some members' manifests are copied into the image; the rest exist in the
    // lockfile alone, which is all `npm ci` reads of them.
    if (!existsSync(manifest)) return;
    const contents = readJson(manifest);
    contents.version = NEUTRAL;
    writeJson(manifest, contents);
};

lock.version = NEUTRAL;
neutralize("", lock.packages[""]);
for (const [directory, entry] of members) {
    if (!pinned.has(entry.name) && "version" in entry) neutralize(directory, entry);
}
writeJson("package-lock.json", lock);
