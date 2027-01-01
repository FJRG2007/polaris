/**
 * Every screen that asks for a file opens the shared picker (Drive, this
 * computer, an address), not the browser's own chooser. A raw
 * `<input type="file">` is allowed only where the picker cannot work, and each
 * of those is listed here with the reason.
 *
 * Even there the browser's own box ("Choose file / No file chosen") is never
 * what the reader sees: the input stays hidden behind a Polaris button or the
 * shared `DropZone` (`components/drop-zone.tsx`), which opens it.
 */

import { describe, expect, it } from "vitest";
import { join, relative, resolve } from "node:path";
import { readdirSync, readFileSync, statSync } from "node:fs";

const DASHBOARD = resolve(__dirname, "../../../..");

/** Path from `dashboard/`, and why the browser's chooser stays there. */
const ALLOWED: Record<string, string> = {
    "apps/web/src/components/polar/knowledge/knowledge-page.tsx":
        "one entry of a menu whose others add Drive folders, notes and pages by reference",
    "apps/web/src/components/file-picker/file-picker-dialog.tsx":
        "the picker itself: its 'this computer' tab is the browser's chooser",
    "apps/web/src/components/file-picker/camera-capture.tsx":
        "the picker's own camera and gallery buttons (capture), which only the browser opens",
    "apps/web/src/app/(app)/office/local/local-office.tsx":
        "a file that must stay on this computer, where the browser has no file system access: a Drive or address pick is fetched through the server",
    "apps/web/src/app/(app)/drive/files-view.tsx":
        "Drive's own upload: the files are going into Drive, not coming out of it",
    "apps/web/src/app/r/[token]/upload-form.tsx":
        "public upload link: the visitor is not signed in and has no Drive",
    "apps/web/src/app/s/[token]/share-explorer.tsx":
        "public share link: the visitor is not signed in and has no Drive",
    "apps/game-servers/src/components/archive-intake.tsx":
        "a server pack or world .zip sent from this computer straight to the server with progress, the way Deploy's upload is",
    "apps/web/src/app/(app)/apps/deploy/upload-source.tsx":
        "a whole folder, which the picker cannot choose; the .zip button uses the picker",
    "apps/web/src/app/(app)/chat/media-editor.tsx":
        "Add more inside the photo editor: more from the phone's gallery, as the picker's own gallery button opens",
    "apps/web/src/app/(app)/chat/attach-sheet.tsx":
        "the composer's + on a phone: Camera and Photos open the phone's own camera and gallery, as the picker's camera button does; Files opens the picker",
    "apps/web/src/components/qr-scan-dialog.tsx":
        "the QR scanner: a vault 2FA QR carries the secret and a chat safety number QR is checked against this browser's own keys, so both are read only in the browser, and a Drive or address pick is fetched through the server",
    "apps/web/src/app/(app)/vault/recovery-codes.tsx":
        "recovery codes in the clear; the vault reads them only in the browser, and a Drive or address pick is fetched through the server",
    "apps/web/src/app/(app)/vault/settings/vault-import.tsx":
        "a password export in the clear; the vault reads it only in the browser, and a Drive or address pick is fetched through the server",
    "apps/extension/src/entrypoints/popup/host-transfer.tsx":
        "the extension's list of hosts, read from a file on this device before any Polaris is signed in to",
    "packages/genoffice-pdf/src/renderer/App.tsx":
        "ported editor not mounted in Polaris: no signed-in host to pick from",
    "packages/genoffice-pdf/src/renderer/SignatureDialog.tsx":
        "ported editor not mounted in Polaris: no signed-in host to pick from"
};

const RAW = /type=["{]\s*["']?file["']?\s*}?/;

/** Each native file input, as the tag that declares it. */
function fileInputTags(text: string): string[] {
    const tags: string[] = [];
    const pattern = new RegExp(RAW.source, "g");
    for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
        const start = text.lastIndexOf("<", match.index);
        const end = text.indexOf("/>", match.index);
        tags.push(text.slice(start, end === -1 ? undefined : end + 2));
    }
    return tags;
}

/** Hidden by the attribute, a `hidden` class, or `display: none`. */
function isHidden(tag: string): boolean {
    return (
        /\shidden(?=[\s/>]|=\{true\})/.test(tag) ||
        /className=(?:"[^"]*|'[^']*|\{[^}]*)(?<![\w-])hidden(?![\w-])/.test(tag) ||
        /display:\s*["']none["']/.test(tag)
    );
}

function sources(dir: string, out: string[] = []): string[] {
    for (const name of readdirSync(dir)) {
        if (name === "node_modules" || name === "dist" || name === ".next") continue;
        const path = join(dir, name);
        if (statSync(path).isDirectory()) sources(path, out);
        else if (path.endsWith(".tsx")) out.push(path);
    }
    return out;
}

function scanned(): string[] {
    const roots: string[] = [];
    for (const group of ["apps", "packages"]) {
        for (const name of readdirSync(join(DASHBOARD, group))) {
            const src = join(DASHBOARD, group, name, "src");
            try {
                if (statSync(src).isDirectory()) roots.push(src);
            } catch {
                // A package with no sources of its own.
            }
        }
    }
    return roots.flatMap((root) => sources(root));
}

describe("raw file inputs", () => {
    const files = scanned();
    const raw = files
        .filter((path) => RAW.test(readFileSync(path, "utf8")))
        .map((path) => relative(DASHBOARD, path).split("\\").join("/"));

    it("scans the dashboard's sources", () => {
        expect(files.length).toBeGreaterThan(100);
    });

    it("opens the shared picker everywhere outside the allowlist", () => {
        expect(raw.filter((path) => !(path in ALLOWED))).toEqual([]);
    });

    it("never shows the browser's own file box", () => {
        const visible = files.flatMap((path) =>
            fileInputTags(readFileSync(path, "utf8"))
                .filter((tag) => !tag.startsWith("<input") || !isHidden(tag))
                .map(() => relative(DASHBOARD, path).split("\\").join("/"))
        );
        expect(visible).toEqual([]);
    });

    it("lists only files that still need the browser's chooser", () => {
        expect(Object.keys(ALLOWED).filter((path) => !raw.includes(path))).toEqual([]);
    });
});
