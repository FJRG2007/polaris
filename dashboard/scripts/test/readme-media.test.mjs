/**
 * The README scenes, checked without a browser.
 *
 * The scene list is bundled with the same rules as the page the pictures are
 * taken of (`bundle.mjs`) and loaded into a DOM-shaped global, so what is checked
 * here is the real definitions and the real fixtures. What only a browser can
 * tell - that every screen draws, asks for nothing unanswered and logs no error -
 * is `capture.mjs --check`, which the media workflow runs before it saves.
 */

import { test } from "node:test";
import { tmpdir } from "node:os";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { dirname, join, resolve } from "node:path";
import { bundle } from "../readme-media/bundle.mjs";
import { PLAIN_ROUTES, drawsPlainly } from "../readme-media/plain-routes.mjs";
import {
    MARKETPLACE_DIR,
    MARKETPLACE_INDEX,
    marketplaceShots,
    sceneFiles
} from "../readme-media/marketplace-shots.mjs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import {
    LOCALES,
    MEDIA_DIR,
    MOMENT,
    THEMES,
    mediaName,
    variants
} from "../readme-media/variants.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const dashboard = resolve(here, "..", "..");
const repo = resolve(dashboard, "..");
const require = createRequire(join(dashboard, "package.json"));
const { JSDOM } = require("jsdom");

/** Load the scene list the way the page does, but in this process. */
async function loadScenes() {
    const dir = mkdtempSync(join(tmpdir(), "readme-media-"));
    try {
        const out = join(dir, "catalog.mjs");
        await bundle(join(dashboard, "scripts", "readme-media", "runtime", "catalog.tsx"), out);
        const dom = new JSDOM("<!doctype html><html><body></body></html>", {
            url: "http://localhost/"
        });
        for (const key of [
            "window",
            "document",
            "location",
            "navigator",
            "localStorage",
            "sessionStorage"
        ]) {
            Object.defineProperty(globalThis, key, {
                value: dom.window[key],
                configurable: true,
                writable: true
            });
        }
        for (const key of [
            "HTMLElement",
            "Element",
            "Node",
            "MutationObserver",
            "getComputedStyle",
            "matchMedia"
        ]) {
            if (!(key in globalThis)) globalThis[key] = dom.window[key];
        }
        // What the bundle reads `process.env` as, the way the page defines it.
        globalThis.__READMEMEDIA_ENV__ = {};
        return (await import(pathToFileURL(out).href)).SCENES;
    } finally {
        rmSync(dir, { recursive: true, force: true });
    }
}

const SCENES = await loadScenes();

/** Every context a scene is drawn in: each language and each theme. */
const CONTEXTS = Object.values(LOCALES).flatMap((locale) =>
    THEMES.map((theme) => ({
        locale,
        theme,
        now: MOMENT,
        say: (en, es) => (locale === "es-ES" ? es : en)
    }))
);

/** A route's `:params` filled in, so a fixture that reads its URL gets one. */
function sampleUrl(pattern) {
    const path = pattern.replace(/:[A-Za-z]+/g, "fixture");
    return new URL(path.startsWith("http") ? path : `http://localhost${path}`);
}

test("every scene has an id the image files can be named after, once", () => {
    const ids = SCENES.map((scene) => scene.id);
    assert.ok(ids.length > 0);
    assert.deepEqual([...new Set(ids)], ids, "an id is used twice");
    for (const id of ids)
        assert.match(id, /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/, `${id} is not a file-safe name`);
});

test("covers every screen the README promises", () => {
    const ids = new Set(SCENES.map((scene) => scene.id));
    for (const id of [
        "chat",
        "chat-thread",
        "chat-media",
        "chat-poll",
        "chat-direct",
        "chat-channel-settings",
        "chat-rules",
        "chat-privacy",
        "call",
        "talk",
        "in-call",
        "call-meeting",
        "call-group",
        "tasks",
        "task-panel",
        "deploy",
        "deploy-logs",
        "drive",
        "drive-links",
        "mail",
        "mail-thread",
        "calendar",
        "calendar-time",
        "games",
        "game-players",
        "game-inventory",
        "game-events",
        "game-console",
        "office",
        "office-doc",
        "vault",
        "vault-sends",
        "extension-autofill",
        "polar",
        "polar-side-panel",
        "ecosystem",
        "marketplace",
        "marketplace-install",
        "launcher",
        "settings",
        "account-security"
    ]) {
        assert.ok(ids.has(id), `no ${id} scene`);
    }
});

test("each scene is drawn at the route its screen lives at", () => {
    for (const scene of SCENES) {
        assert.match(scene.path, /^\/[^\s]*$/, `${scene.id}: ${scene.path}`);
        for (const [name, value] of Object.entries(scene.params ?? {})) {
            assert.ok(
                scene.path.includes(value),
                `${scene.id}: param ${name} is not in ${scene.path}`
            );
        }
    }
});

test("the frame draws people plainly exactly where the app's layouts do", () => {
    const app = join(dashboard, "apps", "web", "src", "app");
    const plain = readdirSync(app, { recursive: true })
        .map(String)
        .filter((file) => /(^|[\\/])layout\.tsx$/.test(file))
        .filter((file) => /<PlainNames>/.test(readFileSync(join(app, file), "utf8")))
        .map((file) => {
            // Route groups like `(app)` are not part of the URL.
            const segments = file.split(/[\\/]/).slice(0, -1);
            return `/${segments.filter((segment) => !/^\(.*\)$/.test(segment)).join("/")}`;
        })
        .sort();
    assert.deepEqual(plain, [...PLAIN_ROUTES].sort());
    assert.ok(drawsPlainly("/admin/users"));
    assert.ok(!drawsPlainly("/administrator"));
    assert.ok(!drawsPlainly("/chat"));
});

test("every action, route and stream answers in every language and theme", async () => {
    for (const scene of SCENES) {
        for (const ctx of CONTEXTS) {
            const where = `${scene.id} (${ctx.locale}, ${ctx.theme})`;
            for (const [name, answer] of Object.entries(scene.actions?.(ctx) ?? {})) {
                assert.equal(typeof answer, "function", `${where}: action ${name}`);
                assert.notEqual(
                    await answer(),
                    undefined,
                    `${where}: action ${name} answers nothing`
                );
            }
            for (const [route, answer] of Object.entries(scene.api?.(ctx) ?? {})) {
                assert.match(
                    route,
                    /^(GET|POST|PUT|PATCH|DELETE) (\/api\/|https:\/\/)/,
                    `${where}: route ${route}`
                );
                const [method, pattern] = route.split(" ");
                const body = await answer({ url: sampleUrl(pattern), method, body: null });
                assert.notEqual(body, undefined, `${where}: ${route} answers nothing`);
            }
            for (const [path, events] of Object.entries(scene.streams?.(ctx) ?? {})) {
                assert.match(path, /^\/api\//, `${where}: stream ${path}`);
                assert.ok(events.length > 0, `${where}: stream ${path} says nothing`);
                for (const event of events)
                    assert.equal(typeof event.type, "string", `${where}: ${path}`);
            }
        }
    }
});

test("an animation has frames, and each is held long enough to be seen", () => {
    for (const scene of SCENES.filter((one) => one.animation)) {
        const { frames, hold, advance } = scene.animation;
        assert.ok(Number.isInteger(frames) && frames > 1, `${scene.id}: ${frames} frames`);
        for (let index = 0; index < frames; index++) {
            assert.ok(hold(index) >= 200, `${scene.id}: frame ${index} is held ${hold(index)}ms`);
            if (advance)
                assert.ok(advance(index) >= 0, `${scene.id}: frame ${index} goes back in time`);
        }
    }
});

test("fixture data names nobody real: reserved names (RFC 2606) and networks only", async () => {
    const allowedHost = (host) =>
        /(^|\.)example(\.(com|net|org))?$|\.(test|invalid)$/.test(host) ||
        host === "localhost" ||
        host.endsWith(".local") ||
        /^(10|127)\.|^192\.168\.|^172\.(1[6-9]|2\d|3[01])\.|^192\.0\.2\.|^198\.51\.100\.|^203\.0\.113\./.test(
            host
        );
    for (const scene of SCENES) {
        const ctx = CONTEXTS[0];
        const answers = [];
        for (const answer of Object.values(scene.actions?.(ctx) ?? {}))
            answers.push(await answer());
        for (const [route, answer] of Object.entries(scene.api?.(ctx) ?? {})) {
            const [method, pattern] = route.split(" ");
            const body = await answer({ url: sampleUrl(pattern), method, body: null });
            if (!(body instanceof Response)) answers.push(body);
        }
        answers.push(scene.streams?.(ctx) ?? {});
        const text = JSON.stringify(answers);
        for (const [, domain] of text.matchAll(
            /\b[A-Za-z][\w.+-]*@((?:[\w-]+\.)+[A-Za-z]{2,})\b/g
        )) {
            assert.ok(allowedHost(domain), `${scene.id}: an address at ${domain}`);
        }
        for (const [, host] of text.matchAll(/\b(?:https?|postgres):\/\/([^/:"\s\\]+)/g)) {
            // An update compares commits on GitHub; the repository it names is a fixture one.
            if (host === "github.com") continue;
            assert.ok(allowedHost(host), `${scene.id}: a link to ${host}`);
        }
    }
});

test("every picture the scenes promise is committed, and nothing else is", () => {
    const dir = join(repo, MEDIA_DIR);
    const expected = new Set(
        SCENES.flatMap((scene) =>
            variants().map((v) => mediaName(scene.id, v.theme, v.language, v.viewport))
        )
    );
    const present = new Set(readdirSync(dir).filter((file) => file.endsWith(".webp")));
    for (const file of expected)
        assert.ok(present.has(file), `${file} is missing - run the media workflow`);
    for (const file of present) assert.ok(expected.has(file), `${file} belongs to no scene`);
});

/** The pages written in one language: its README and its feature pages. */
function pagesIn(language) {
    const features = join(repo, "docs", "features");
    const pages = existsSync(features)
        ? readdirSync(features)
              .filter((file) => file.endsWith(".md"))
              .filter((file) => file.endsWith(".es.md") === (language === "es"))
              .map((file) => join(features, file))
        : [];
    return [language === "es" ? join(repo, "docs", "README.es.md") : join(repo, "README.md"), ...pages];
}

/** Every local file a page links or shows, resolved from where the page is. */
function localLinks(page) {
    const text = readFileSync(page, "utf8");
    const targets = [
        ...text.matchAll(/(?:src|srcset|href)="([^"]+)"/g),
        ...text.matchAll(/\]\(([^)\s]+)\)/g)
    ].map((match) => match[1].split("#")[0]);
    return targets
        .filter((target) => target && !/^[a-z]+:/i.test(target))
        .map((target) => resolve(dirname(page), target));
}

test("each language's README and feature pages show every scene, from files that exist", () => {
    const media = join(repo, MEDIA_DIR);
    for (const language of ["en", "es"]) {
        const shown = new Set();
        for (const page of pagesIn(language)) {
            const name = page.slice(repo.length + 1);
            for (const target of localLinks(page)) {
                assert.ok(existsSync(target), `${name} links ${target.slice(repo.length + 1)}`);
                if (dirname(target) === media) shown.add(target.slice(media.length + 1));
            }
        }
        for (const scene of SCENES) {
            assert.ok(
                shown.has(mediaName(scene.id, "dark", language, "desktop")),
                `no ${language} page shows ${scene.id}`
            );
        }
    }
});

test("each app's Marketplace page shows its scenes, from copies of the pictures", () => {
    assert.deepEqual(
        JSON.parse(readFileSync(join(repo, MARKETPLACE_INDEX), "utf8")),
        marketplaceShots(SCENES),
        "the Marketplace index is out of date - run capture.mjs --marketplace"
    );
    assert.ok(marketplaceShots(SCENES).mail?.includes("mail-thread"), "Mail's page shows its conversation");
    for (const scene of SCENES) {
        if (scene.app === undefined) continue;
        assert.match(scene.app, /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/, `${scene.id}: app ${scene.app}`);
        for (const file of sceneFiles(scene.id)) {
            const copy = join(repo, MARKETPLACE_DIR, file);
            assert.ok(existsSync(copy), `${file} is not in the Marketplace - run capture.mjs --marketplace`);
            assert.ok(
                readFileSync(copy).equals(readFileSync(join(repo, MEDIA_DIR, file))),
                `${file} in the Marketplace differs from docs/assets/media`
            );
        }
    }
});
