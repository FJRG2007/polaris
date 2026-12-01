/**
 * BUG-0191: every copy action in Hospitality is Polaris' own icon-only copy
 * button (`screens/copy-value.tsx` over `@polaris/ui`'s CopyButton), never a
 * button with the word "Copy" on it. Pinned in source so a new screen cannot
 * bring one back.
 */

import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const app = path.resolve(__dirname, "../../../../hospitality");
const screens = path.join(app, "src/screens");
const sources = fs
    .readdirSync(screens)
    .filter((file) => file.endsWith(".tsx"))
    .map((file) => [file, fs.readFileSync(path.join(screens, file), "utf8")] as const);

describe("Hospitality's copy actions", () => {
    it("never write to the clipboard by hand", () => {
        const offenders = sources.filter(([, source]) => source.includes("clipboard.writeText")).map(([file]) => file);
        expect(offenders).toEqual([]);
    });

    it("carry no 'Copy' button label in either language", () => {
        for (const locale of ["en-US", "es-ES"]) {
            const messages = JSON.parse(fs.readFileSync(path.join(app, `messages/${locale}/hospitality.json`), "utf8")) as Record<string, unknown>;
            const labels: string[] = [];
            const walk = (node: unknown, trail: string) => {
                if (node && typeof node === "object") for (const [key, value] of Object.entries(node)) walk(value, trail ? `${trail}.${key}` : key);
                else if (/(^|\.)(copy|copied)$/.test(trail)) labels.push(trail);
            };
            walk(messages, "");
            expect(labels, locale).toEqual([]);
        }
    });

    it("use the shared copy button where a value is copied", () => {
        for (const file of ["device-screens.tsx", "lan-address.tsx", "menu-link-panel.tsx", "receipt-qr.tsx", "stock-purchasing.tsx"]) {
            expect(sources.find(([name]) => name === file)?.[1], file).toContain("CopyValue");
        }
    });
});
