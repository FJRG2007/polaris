/**
 * Write the built extension as `dist/polaris.vsix` with its version and digest
 * beside it. A `.vsix` is a zip with two manifests, written here so packaging
 * adds no dependency.
 *
 * `--out <dir>` also copies the two files there, which is how the dashboard's
 * image picks them up.
 */

import { join } from "node:path";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { deflateRawSync, crc32 } from "node:zlib";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";

const root = fileURLToPath(new URL("..", import.meta.url));
const source = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

// The marketplace name cannot carry a workspace scope, and nothing below is
// needed once bundled.
const manifest = { ...source, name: "polaris" };
for (const key of ["private", "scripts", "devDependencies", "dependencies"]) delete manifest[key];

const xml = (value) =>
    String(value).replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
const english = JSON.parse(readFileSync(join(root, "package.nls.json"), "utf8"));

const vsixManifest = `<?xml version="1.0" encoding="utf-8"?>
<PackageManifest Version="2.0.0" xmlns="http://schemas.microsoft.com/developer/vsx-schema/2011">
  <Metadata>
    <Identity Language="en-US" Id="${xml(manifest.name)}" Version="${xml(manifest.version)}" Publisher="${xml(manifest.publisher)}"/>
    <DisplayName>${xml(english.name)}</DisplayName>
    <Description xml:space="preserve">${xml(english.description)}</Description>
    <Categories>${xml(manifest.categories.join(","))}</Categories>
    <Properties>
      <Property Id="Microsoft.VisualStudio.Code.Engine" Value="${xml(manifest.engines.vscode)}"/>
      <Property Id="Microsoft.VisualStudio.Code.ExtensionKind" Value="${xml(manifest.extensionKind.join(","))}"/>
    </Properties>
    <Icon>extension/${xml(manifest.icon)}</Icon>
  </Metadata>
  <Installation>
    <InstallationTarget Id="Microsoft.VisualStudio.Code"/>
  </Installation>
  <Dependencies/>
  <Assets>
    <Asset Type="Microsoft.VisualStudio.Code.Manifest" Path="extension/package.json" Addressable="true"/>
    <Asset Type="Microsoft.VisualStudio.Services.Icons.Default" Path="extension/${xml(manifest.icon)}" Addressable="true"/>
  </Assets>
</PackageManifest>
`;

const types = { json: "application/json", js: "application/javascript", css: "text/css", png: "image/png", svg: "image/svg+xml", vsixmanifest: "text/xml" };
const contentTypes = `<?xml version="1.0" encoding="utf-8"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
${Object.entries(types)
    .map(([extension, type]) => `  <Default Extension=".${extension}" ContentType="${type}"/>`)
    .join("\n")}
</Types>
`;

/** What ships: the bundles, the static files and the texts. */
function shipped() {
    const files = [];
    const walk = (folder) => {
        for (const name of readdirSync(join(root, folder)).sort()) {
            const path = `${folder}/${name}`;
            if (statSync(join(root, path)).isDirectory()) walk(path);
            else files.push(path);
        }
    };
    for (const folder of ["l10n", "media"]) walk(folder);
    files.push("dist/extension.js", "dist/webview.js", "package.nls.json", "package.nls.es.json");
    return files;
}

function zip(entries) {
    const local = [];
    const central = [];
    let offset = 0;
    for (const [name, data] of entries) {
        const path = Buffer.from(name, "utf8");
        const packed = deflateRawSync(data, { level: 9 });
        const header = Buffer.alloc(30);
        header.writeUInt32LE(0x04034b50, 0);
        header.writeUInt16LE(20, 4);
        header.writeUInt16LE(0x0800, 6);
        header.writeUInt16LE(8, 8);
        // A fixed date, so the same sources give the same bytes and digest.
        header.writeUInt32LE(0x00210000, 10);
        header.writeUInt32LE(crc32(data), 14);
        header.writeUInt32LE(packed.length, 18);
        header.writeUInt32LE(data.length, 22);
        header.writeUInt16LE(path.length, 26);
        const record = Buffer.alloc(46);
        record.writeUInt32LE(0x02014b50, 0);
        record.writeUInt16LE(20, 4);
        header.copy(record, 6, 4, 30);
        record.writeUInt32LE(offset, 42);
        local.push(header, path, packed);
        central.push(record, path);
        offset += header.length + path.length + packed.length;
    }
    const directory = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(entries.length, 8);
    end.writeUInt16LE(entries.length, 10);
    end.writeUInt32LE(directory.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...local, directory, end]);
}

const vsix = zip([
    ["extension.vsixmanifest", Buffer.from(vsixManifest)],
    ["[Content_Types].xml", Buffer.from(contentTypes)],
    ["extension/package.json", Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`)],
    ...shipped().map((path) => [`extension/${path}`, readFileSync(join(root, path))])
]);
const about = { version: manifest.version, sha256: createHash("sha256").update(vsix).digest("hex") };

writeFileSync(join(root, "dist/polaris.vsix"), vsix);
writeFileSync(join(root, "dist/vsix.json"), `${JSON.stringify(about)}\n`);
const out = process.argv.indexOf("--out");
if (out > 0) {
    const target = join(process.cwd(), process.argv[out + 1]);
    mkdirSync(target, { recursive: true });
    for (const name of ["polaris.vsix", "vsix.json"]) copyFileSync(join(root, "dist", name), join(target, name));
}
console.log(`polaris.vsix ${about.version} ${vsix.length} bytes sha256 ${about.sha256}`);
