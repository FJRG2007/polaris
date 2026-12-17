/**
 * Builds src/lib/router/equipment/clients/oui-data.json from the three IEEE
 * Registration Authority registries (MA-L, MA-M, MA-S), downloaded by hand:
 *
 *   node scripts/gen-oui.mjs <oui.csv> <mam.csv> <oui36.csv> <retrieved YYYY-MM-DD>
 *
 * Sources: https://standards-oui.ieee.org/oui/oui.csv, /oui28/mam.csv,
 * /oui36/oui36.csv. The registry is public data the IEEE publishes for this use;
 * Polaris ships the cut-down result, so it makes no request at runtime. Names are
 * shortened ("Apple, Inc." -> "Apple"); "Private" entries are dropped, because a
 * maker who asked not to be listed is not a maker to show.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const [, , largeFile, mediumFile, smallFile, retrieved] = process.argv;
if (!largeFile || !mediumFile || !smallFile || !/^\d{4}-\d{2}-\d{2}$/.test(retrieved ?? "")) {
    console.error("usage: node scripts/gen-oui.mjs <oui.csv> <mam.csv> <oui36.csv> <YYYY-MM-DD>");
    process.exit(1);
}

/** RFC 4180 rows: quoted fields may hold commas, doubled quotes and newlines. */
function rows(text) {
    const out = [];
    let row = [];
    let field = "";
    let quoted = false;
    for (let index = 0; index < text.length; index += 1) {
        const char = text[index];
        if (quoted) {
            if (char === '"' && text[index + 1] === '"') {
                field += '"';
                index += 1;
            } else if (char === '"') quoted = false;
            else field += char;
        } else if (char === '"') quoted = true;
        else if (char === ",") {
            row.push(field);
            field = "";
        } else if (char === "\n" || char === "\r") {
            if (char === "\r" && text[index + 1] === "\n") index += 1;
            row.push(field);
            field = "";
            if (row.length > 1 || row[0] !== "") out.push(row);
            row = [];
        } else field += char;
    }
    if (field !== "" || row.length) {
        row.push(field);
        out.push(row);
    }
    return out;
}

const LEGAL = new Set(
    "inc incorporated co ltd limited llc llp lp gmbh ag sa srl spa sas bv nv ab as oy kg ohg pte pty plc corp corporation company kk bhd sdn tbk ooo zao".split(
        " "
    )
);

/** One maker registers many blocks under many spellings; the screen names the brand. */
const BRANDS = [
    [/^samsung electronics/i, "Samsung"],
    [/^raspberry pi/i, "Raspberry Pi"],
    [/^huawei/i, "Huawei"],
    [/^espressif/i, "Espressif"],
    [/^tp-?link/i, "TP-Link"],
    [/^amazon/i, "Amazon"],
    [/^google/i, "Google"],
    [/^microsoft/i, "Microsoft"],
    [/^intel/i, "Intel"],
    [/^xiaomi/i, "Xiaomi"],
    [/^sony interactive/i, "Sony Interactive Entertainment"],
    [/^sony/i, "Sony"],
    [/^lg electronics/i, "LG"],
    [/^hewlett packard enterprise/i, "Hewlett Packard Enterprise"],
    [/^hewlett.?packard|^hp inc/i, "HP"],
    [/^ubiquiti/i, "Ubiquiti"],
    [/^routerboard|^mikrotik/i, "MikroTik"],
    [/^nintendo/i, "Nintendo"],
    [/^apple/i, "Apple"],
    [/^cisco/i, "Cisco"],
    [/^netgear/i, "Netgear"],
    [/^asustek/i, "ASUS"]
];

function shorten(raw) {
    let name = raw.replace(/\s+/g, " ").trim();
    const words = name.replace(/[,.]/g, " ").split(" ").filter(Boolean);
    while (words.length > 1 && LEGAL.has(words.at(-1).toLowerCase())) words.pop();
    name = words.join(" ");
    if (!/[a-z]/.test(name))
        name = name
            .split(" ")
            .map((word) => (word.length <= 4 ? word : word[0] + word.slice(1).toLowerCase()))
            .join(" ");
    for (const [pattern, brand] of BRANDS) if (pattern.test(name)) return brand;
    return name.slice(0, 48);
}

function table(file, digits) {
    const byName = new Map();
    for (const [, assignment, organization] of rows(readFileSync(file, "utf8")).slice(1)) {
        if (!new RegExp(`^[0-9A-F]{${digits}}$`).test(assignment ?? "")) continue;
        const name = shorten(organization ?? "");
        // The block is divided among makers listed in the finer registries.
        if (name === "" || /^(private|ieee registration authority)$/i.test(name)) continue;
        if (!byName.has(name)) byName.set(name, []);
        byName.get(name).push(assignment);
    }
    return [...byName.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([name, prefixes]) => [name, prefixes.sort().join(" ")]);
}

const data = {
    source: "IEEE Registration Authority MA-L, MA-M and MA-S registries",
    retrieved,
    l: table(largeFile, 6),
    m: table(mediumFile, 7),
    s: table(smallFile, 9)
};
const out = fileURLToPath(
    new URL("../src/lib/router/equipment/clients/oui-data.json", import.meta.url)
);
writeFileSync(out, `${JSON.stringify(data)}\n`);
console.log(out, data.l.length, data.m.length, data.s.length);
