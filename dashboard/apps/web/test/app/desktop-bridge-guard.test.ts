/**
 * The desktop app's bridge comes through Electron's contextBridge, frozen. A
 * Proxy over it, or a property redefined on it, throws on the first read and
 * takes every page in the app down (BUG-0506). No source may do either; the
 * one wrapper is `answering`, which copies.
 */

import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";

const DASHBOARD = fileURLToPath(new URL("../../../..", import.meta.url));
const BRIDGE = String.raw`(?:(?:window|globalThis|host)\??\.polaris(?:Desktop|Local)\b|desktopBridge\(\))`;
const REWRITES = String.raw`(?:new Proxy|Object\.(?:assign|defineProperty|defineProperties|setPrototypeOf)|Reflect\.(?:set|defineProperty|setPrototypeOf))`;

/** The rewrites of a bridge object in one source, through a local name too. */
function rewrites(source: string): string[] {
    const aliases = [...source.matchAll(new RegExp(String.raw`\b(?:const|let)\s+(\w+)\s*=\s*${BRIDGE}`, "g"))].map((match) => match[1]!);
    const target = `(?:${[BRIDGE, ...aliases.map((name) => String.raw`${name}\b`)].join("|")})`;
    return [...source.matchAll(new RegExp(String.raw`${REWRITES}(?:<[^>]*>)?\(\s*${target}[^\n]*`, "g"))].map((match) => match[0]);
}

function sources(folder: string): string[] {
    return readdirSync(folder, { withFileTypes: true }).flatMap((entry) => {
        if (entry.isDirectory()) return /^(node_modules|dist|\.next|test|tests)$/.test(entry.name) ? [] : sources(join(folder, entry.name));
        return /\.tsx?$/.test(entry.name) ? [join(folder, entry.name)] : [];
    });
}

describe("the desktop bridge is never proxied or changed", () => {
    it("is recognized when it is, directly or through a name", () => {
        expect(rewrites("new Proxy(window.polarisDesktop, handler)")).toHaveLength(1);
        expect(rewrites("const bridge = desktopBridge();\nObject.assign(bridge, { a });")).toHaveLength(1);
        expect(rewrites("const hosts = desktopBridge()?.hosts;\nObject.assign({}, other);")).toEqual([]);
    });

    it("is not, anywhere in the dashboard", () => {
        const found = [join(DASHBOARD, "apps/web/src"), join(DASHBOARD, "packages")].flatMap(sources).flatMap((file) => {
            const source = readFileSync(file, "utf8");
            return /polarisDesktop|polarisLocal|desktopBridge/.test(source) ? rewrites(source).map((line) => `${file}: ${line}`) : [];
        });
        expect(found).toEqual([]);
    }, 60_000);
});
