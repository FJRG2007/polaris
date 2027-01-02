// In a checkout a library depends on its neighbor by path ("file:../polar"); what
// is packed must name the published version. Rewrites the package.json of each
// folder given, in place, so run it only on a throwaway checkout.
import { join } from "node:path";
import { readFileSync, writeFileSync } from "node:fs";

const read = (folder) => JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));

for (const folder of process.argv.slice(2)) {
    const manifest = read(folder);
    for (const [name, range] of Object.entries(manifest.dependencies ?? {})) {
        if (!range.startsWith("file:")) continue;
        manifest.dependencies[name] = `^${read(join(folder, range.slice("file:".length))).version}`;
    }
    writeFileSync(join(folder, "package.json"), `${JSON.stringify(manifest, null, 4)}\n`);
}
