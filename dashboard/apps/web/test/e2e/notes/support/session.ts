/**
 * What the notes scenarios share: the seeded ids, the screen's own English
 * strings, and signing the browser in through the real form.
 *
 * Every locator is the label a person reads (the en-US message files), never a
 * class name, so a restyle does not break the test and a renamed label does.
 */

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { BrowserContext, Page } from "playwright";

export const BASE_URL = process.env.E2E_BASE_URL ?? "http://127.0.0.1:3000";
const PASSWORD = process.env.E2E_PASSWORD ?? "";

export interface Seed {
    readonly writer: string;
    readonly notes: { readonly parent: string; readonly child: string };
}

export function readSeed(): Seed {
    const file = process.env.E2E_SEED_FILE;
    if (!file) throw new Error("E2E_SEED_FILE is not set: run seed.mjs first");
    return JSON.parse(readFileSync(file, "utf8")) as Seed;
}

type Messages = Record<string, unknown>;
const notesMessages = JSON.parse(
    readFileSync(fileURLToPath(new URL("../../../../messages/en-US/notes.json", import.meta.url)), "utf8")
) as Messages;

/** One en-US notes string by its dotted key, with `{name}`-style values filled in. */
export function text(key: string, values: Record<string, string> = {}): string {
    let node: unknown = notesMessages;
    for (const part of key.split(".")) node = (node as Messages | undefined)?.[part];
    if (typeof node !== "string") throw new Error(`notes.${key} is not in messages/en-US/notes.json`);
    return Object.entries(values).reduce((out, [name, value]) => out.replaceAll(`{${name}}`, value), node);
}

/** A template's text up to its first placeholder or tag, for a label that names something. */
export function prefix(key: string): string {
    return text(key).split(/[{<]/)[0]!;
}

const SIGN_IN_ATTEMPTS = 4;

/** Sign in through the form, as a person does, and land on the dashboard. */
export async function signIn(context: BrowserContext, username: string): Promise<Page> {
    if (!PASSWORD) throw new Error("E2E_PASSWORD is not set");
    const page = await context.newPage();
    for (let attempt = 1; ; attempt++) {
        await page.goto("/oauth/login");
        // Server-rendered: wait until React owns the submit button, or a fill
        // made while it hydrates never reaches the form's state.
        await page.waitForFunction(
            () => {
                const button = document.querySelector('form button[type="submit"]');
                return button !== null && Object.keys(button).some((key) => key.startsWith("__reactProps$"));
            },
            undefined,
            { timeout: 60_000 }
        );
        await page.locator('input[autocomplete="username"]').fill(username);
        await page.locator('input[autocomplete="current-password"]').fill(PASSWORD);
        const limited = page
            .waitForResponse(
                (answer) => answer.status() === 429 && new URL(answer.url()).pathname.startsWith("/api/auth/sign-in/"),
                { timeout: 60_000 }
            )
            .catch(() => new Promise<never>(() => undefined));
        await page.locator('form button[type="submit"]').first().click();
        const refused = await Promise.race([
            limited,
            page.waitForURL((url) => !url.pathname.startsWith("/oauth/login"), { timeout: 60_000 }).then(() => null)
        ]);
        if (!refused) break;
        if (attempt >= SIGN_IN_ATTEMPTS) throw new Error(`${username} was refused sign-in ${attempt} times in a row`);
        const seconds = Number(refused.headers()["x-retry-after"] ?? "10");
        await page.waitForTimeout((Number.isFinite(seconds) ? seconds + 1 : 11) * 1_000);
    }
    if (new URL(page.url()).pathname.startsWith("/oauth/")) {
        throw new Error(`${username} signed in but was sent to ${page.url()} instead of the dashboard`);
    }
    return page;
}
