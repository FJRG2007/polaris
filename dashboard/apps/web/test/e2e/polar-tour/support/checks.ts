/**
 * What every stop is held to: no raw translation key, nothing wider than the
 * window, every focusable control has a name, and on a phone every control
 * answers a tap over at least 24 px each way, the size WCAG 2.2 AA asks for
 * (2.5.8). Each returns the offenders, so a failure names them.
 */

import { join } from "node:path";
import type { Page } from "playwright";
import { fileURLToPath } from "node:url";
import { readFileSync, readdirSync } from "node:fs";

const CATALOGS = fileURLToPath(new URL("../../../../messages/en-US", import.meta.url));

/** Every dotted key of every catalog, as `namespace.a.b`, and `a.b.c` without it. */
function catalogKeys(): string[] {
    const keys: string[] = [];
    const walk = (node: unknown, path: string[]) => {
        if (typeof node === "string") {
            keys.push(path.join("."));
            if (path.length > 3) keys.push(path.slice(1).join("."));
            return;
        }
        for (const [name, child] of Object.entries(node as Record<string, unknown>)) walk(child, [...path, name]);
    };
    for (const file of readdirSync(CATALOGS).filter((name) => name.endsWith(".json")))
        walk(JSON.parse(readFileSync(join(CATALOGS, file), "utf8")), [file.slice(0, -5)]);
    return keys;
}

const KEYS = new Set(catalogKeys());

export async function rawKeys(page: Page): Promise<string[]> {
    const shown = await page.evaluate(() => {
        const named = [...document.querySelectorAll("[aria-label],[title],[placeholder]")].flatMap((element) =>
            ["aria-label", "title", "placeholder"].map((name) => element.getAttribute(name) ?? "")
        );
        return [document.body.innerText, ...named].join("\n");
    });
    const words = shown.match(/[A-Za-z][\w-]*(?:\.[A-Za-z0-9_-]+)+/g) ?? [];
    return [...new Set(words.filter((word) => KEYS.has(word)))];
}

export async function overflow(page: Page): Promise<string[]> {
    return page.evaluate(() => {
        const width = document.documentElement.clientWidth;
        if (document.documentElement.scrollWidth <= width + 1) return [];
        return [...document.body.querySelectorAll<HTMLElement>("*")]
            .filter((element) => element.getBoundingClientRect().right > width + 1)
            .slice(0, 5)
            .map((element) => `${element.tagName.toLowerCase()}.${element.className.toString().slice(0, 60)}`);
    });
}

/** Visible controls with no accessible name and, when `touch`, those too small to tap. */
export async function controls(page: Page, touch: boolean): Promise<{ unnamed: string[]; small: string[] }> {
    return page.evaluate((measure) => {
        const HALF = 11.5;
        // What answers a tap is the area, which can reach past the drawing.
        const answers = (element: HTMLElement): boolean => {
            element.scrollIntoView({ block: "center", inline: "center" });
            const box = element.getBoundingClientRect();
            const x = box.left + box.width / 2;
            const y = box.top + box.height / 2;
            return [[0, -HALF], [0, HALF], [-HALF, 0], [HALF, 0]].every(([dx, dy]) => {
                const hit = document.elementFromPoint(x + dx!, y + dy!);
                return hit !== null && (element.contains(hit) || Boolean(hit.closest("label")?.contains(element)));
            });
        };
        const unnamed: string[] = [];
        const small: string[] = [];
        const all = document.querySelectorAll<HTMLElement>(
            'button, a[href], input:not([type="hidden"]), select, textarea, [tabindex]:not([tabindex="-1"])'
        );
        for (const element of all) {
            const box = element.getBoundingClientRect();
            const style = getComputedStyle(element);
            // Not on screen, or only there for a screen reader.
            if (box.width <= 1 || box.height <= 1 || !element.checkVisibility({ visibilityProperty: true })) continue;
            if (element.closest('[aria-hidden="true"], [inert]')) continue;
            const labels = (element as HTMLInputElement).labels;
            const name = (
                element.getAttribute("aria-label") ||
                element.getAttribute("aria-labelledby") ||
                element.getAttribute("title") ||
                element.getAttribute("placeholder") ||
                labels?.[0]?.textContent ||
                element.textContent ||
                element.querySelector("img[alt]")?.getAttribute("alt") ||
                ""
            ).trim();
            const what = `${element.tagName.toLowerCase()} "${name.slice(0, 40)}" ${Math.round(box.width)}x${Math.round(box.height)} ${element.className.toString().slice(0, 50)}`;
            if (!name) unnamed.push(what);
            // A link inside a sentence is as tall as its line.
            const inline = element.tagName === "A" && style.display === "inline";
            const label = labels?.[0]?.getBoundingClientRect();
            const fits = (area: DOMRect | undefined) =>
                area !== undefined && area.height >= 24 && area.width >= 24;
            if (measure && !inline && !fits(box) && !fits(label) && !answers(element))
                small.push(what);
        }
        return { unnamed: unnamed.slice(0, 10), small: small.slice(0, 15) };
    }, touch);
}
