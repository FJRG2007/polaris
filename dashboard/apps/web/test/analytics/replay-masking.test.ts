// @vitest-environment jsdom
/**
 * What a recording may never contain. The page script's own rules are run through the
 * vendored recorder on a real document, and the events it emits are searched for
 * what was typed: a mask that exists in the options but does not hold is the failure
 * this is here to catch.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import { loadClassicScript } from "./classic-script";
import { beforeAll, describe, expect, it } from "vitest";

interface ReplayScript {
    recordOptions: (maskText: boolean) => Record<string, unknown>;
    redactUrl: (url: string, allow?: string[]) => string;
    scrubEvent: (event: unknown) => unknown;
    consentGranted: (tag: unknown) => boolean;
    automated: () => boolean;
    inputMask: () => Record<string, boolean>;
    BLOCK_SELECTOR: string;
    LIMITS: { MAX_EVENTS: number; MAX_BYTES: number; MAX_MS: number; MIN_MS: number; FLUSH_MS: number };
}

const script = loadClassicScript<ReplayScript>("analytics-replay.js");

type Recorder = { record: (options: Record<string, unknown>) => () => void };

function recorder(): Recorder {
    const source = readFileSync(join(process.cwd(), "public", "vendor", "rrweb", "rrweb-record.min.js"), "utf8");
    new Function(source).call(globalThis);
    return (globalThis as unknown as { rrwebRecord: Recorder }).rrwebRecord;
}

const PAGE = `
    <main>
        <h1>Visible heading</h1>
        <p>Order number 482913 is visible</p>
        <p data-polaris-mask>Secret paragraph about Jane Doe</p>
        <div data-polaris-block>Blocked block content</div>
        <div class="polaris-no-capture">Blocked by class</div>
        <div contenteditable="true">Typed into an editable region</div>
        <a href="/next?token=SECRETTOKEN&utm_source=news">link</a>
        <form action="/pay?session=ABC123">
            <input type="password" value="hunter2-password" />
            <input type="email" value="jane@example.com" />
            <input type="tel" value="+34600111222" />
            <input type="text" value="plain-text-value" />
            <input type="search" value="search-term-value" />
            <input type="hidden" name="csrf" value="CSRF-TOKEN-VALUE" />
            <input type="number" value="4111111111111111" />
            <input value="no-type-attribute-value" />
            <textarea>textarea-secret-value</textarea>
            <select><option value="opt-a" selected>Chosen option text</option></select>
        </form>
        <iframe src="https://example.com/embed"></iframe>
    </main>`;

async function record(maskText: boolean): Promise<string> {
    document.body.innerHTML = PAGE;
    const events: unknown[] = [];
    const stop = recorder().record({
        ...script.recordOptions(maskText),
        emit: (event: unknown) => events.push(script.scrubEvent(event))
    });
    // The snapshot is taken synchronously when the document is already loaded.
    await new Promise((resolve) => setTimeout(resolve, 50));
    stop();
    return JSON.stringify(events);
}

describe("session replay masking", () => {
    let text = "";
    beforeAll(async () => {
        text = await record(false);
    });

    it("records something, or the assertions below prove nothing", () => {
        expect(text).toContain("Visible heading");
        expect(text.length).toBeGreaterThan(500);
    });

    it("never records what was in a form field, whatever its type", () => {
        for (const secret of [
            "hunter2-password",
            "jane@example.com",
            "+34600111222",
            "plain-text-value",
            "search-term-value",
            "CSRF-TOKEN-VALUE",
            "4111111111111111",
            "no-type-attribute-value",
            "textarea-secret-value"
        ]) {
            expect(text, secret).not.toContain(secret);
        }
    });

    it("hides text inside an editable region", () => {
        expect(text).not.toContain("Typed into an editable region");
    });

    it("hides text under data-polaris-mask and leaves other text visible", () => {
        expect(text).not.toContain("Secret paragraph about Jane Doe");
        expect(text).toContain("Order number 482913 is visible");
    });

    it("replaces data-polaris-block and polaris-no-capture elements with an empty box", () => {
        expect(text).not.toContain("Blocked block content");
        expect(text).not.toContain("Blocked by class");
    });

    it("blocks iframes", () => {
        expect(text).not.toContain("example.com/embed");
    });

    it("cuts query strings from addresses it records, keeping campaign parameters", () => {
        expect(text).not.toContain("SECRETTOKEN");
        expect(text).not.toContain("ABC123");
        expect(text).toContain("utm_source=news");
    });

    it("hides every word when the site asks to mask all text", async () => {
        const masked = await record(true);
        expect(masked).not.toContain("Visible heading");
        expect(masked).not.toContain("Order number 482913");
        expect(masked).not.toContain("jane@example.com");
    });
});

describe("the recorder's options", () => {
    it("masks every input type and tag by name", () => {
        const mask = script.inputMask();
        for (const type of ["password", "email", "tel", "text", "textarea", "select", "hidden", "number", "search", "input"]) {
            expect(mask[type], type).toBe(true);
        }
    });

    it("never turns on canvas, fonts, images, or cross-origin frames", () => {
        const options = script.recordOptions(false);
        expect(options.recordCanvas).toBe(false);
        expect(options.collectFonts).toBe(false);
        expect(options.inlineImages).toBe(false);
        expect(options.recordCrossOriginIframes).toBe(false);
        expect(options.plugins).toBeUndefined();
    });

    it("blocks iframes, canvases and media by default", () => {
        for (const tag of ["iframe", "canvas", "video", "audio", "object", "embed"]) expect(script.BLOCK_SELECTOR).toContain(tag);
        expect(script.BLOCK_SELECTOR).toContain("[data-polaris-block]");
        expect(script.BLOCK_SELECTOR).toContain(".polaris-no-capture");
    });

    it("masks all text with one selector when asked", () => {
        expect(script.recordOptions(true).maskTextSelector).toBe("*");
        expect(String(script.recordOptions(false).maskTextSelector)).toContain("[data-polaris-mask]");
    });

    it("keeps to hard caps", () => {
        expect(script.LIMITS.MAX_MS).toBe(30 * 60 * 1000);
        expect(script.LIMITS.FLUSH_MS).toBe(5000);
        expect(script.LIMITS.MAX_EVENTS).toBeGreaterThan(0);
    });
});

describe("addresses", () => {
    it("drops every query parameter except the campaign ones", () => {
        expect(script.redactUrl("/a?token=1&utm_source=x&utm_medium=y&email=z")).toBe("/a?utm_source=x&utm_medium=y");
        expect(script.redactUrl("/a?token=1")).toBe("/a");
        expect(script.redactUrl("/a?token=1#section")).toBe("/a");
        expect(script.redactUrl("/plain")).toBe("/plain");
    });
});

describe("consent and bots", () => {
    const tag = (value: string | null) => ({ getAttribute: () => value });

    it("holds a recording until the page grants consent when the tag requires it", () => {
        (window as unknown as { polaris?: unknown }).polaris = {};
        expect(script.consentGranted(tag("required"))).toBe(false);
        (window as unknown as { polaris?: unknown }).polaris = { consented: true };
        expect(script.consentGranted(tag("required"))).toBe(true);
    });

    it("never records after the page says no", () => {
        (window as unknown as { polaris?: unknown }).polaris = { consented: false };
        expect(script.consentGranted(tag(null))).toBe(false);
        (window as unknown as { polaris?: unknown }).polaris = undefined;
        expect(script.consentGranted(tag(null))).toBe(true);
    });

    it("skips automated browsers", () => {
        Object.defineProperty(navigator, "webdriver", { value: true, configurable: true });
        expect(script.automated()).toBe(true);
        Object.defineProperty(navigator, "webdriver", { value: false, configurable: true });
    });
});
