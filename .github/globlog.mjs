// Have the file tracer say which folders it takes whole, and for a file in which folder.
import { readFileSync, writeFileSync } from "node:fs";
const at = "node_modules/next/dist/compiled/@vercel/nft/index.js";
let text = readFileSync(at, "utf8");
let changed = 0;
text = text.replace(/if\(r\.log\)console\.log\("Globbing "\+([a-z])\+d\);/g, (_, root) => {
    changed++;
    return `require("fs").appendFileSync(process.env.GLOB_LOG,JSON.stringify([${root}+d,E,C])+"\\n");`;
});
writeFileSync(at, text);
console.log("patched", changed);
