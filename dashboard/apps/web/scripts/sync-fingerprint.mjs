// Copies the shared fingerprint collectors to the file the analytics tracker loads.
// Run after editing src/lib/session-risk/fingerprint-collectors.cjs; a test fails
// while the two differ.
import { copyFileSync } from "node:fs";

copyFileSync(
    new URL("../src/lib/session-risk/fingerprint-collectors.cjs", import.meta.url),
    new URL("../public/polaris-fingerprint.js", import.meta.url)
);
console.log("public/polaris-fingerprint.js is up to date");
