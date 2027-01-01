/**
 * Sends one ordered list of requests to a side (the library or Polaris's own
 * router) and gives back what can be compared between two sides: every answer
 * and the rows left behind, with random values named by order of appearance.
 */

import { CookieJar } from "./cookie-jar.js";
import type { FakePrisma } from "./fake-prisma.js";

export interface Side {
    fake: FakePrisma;
    handle(request: Request): Promise<Response>;
    /** Codes this side asked to have sent, oldest first. */
    sent: string[];
}

/** What a step written as a function can look at. */
export interface World {
    side: Side;
    jar: CookieJar;
    /** The backup codes the last answer that held any listed. */
    codes: string[];
    /** The session token the last sign-in handed this side. */
    token: string | undefined;
    /** The last answer's JSON, or null. */
    last: any;
    /** Values a scenario keeps between steps. */
    bag: Record<string, any>;
}

export interface Step {
    method?: "GET" | "POST";
    path: string;
    /** The real address, when it holds values only this side knows; `path` names the step. */
    at?: (world: World) => string;
    body?: unknown;
    /** Computed when the step runs, for values only this side knows. */
    from?: (world: World) => unknown;
    /** Runs first: moves a clock, edits a row, tampers with a cookie. */
    before?: (world: World) => void;
    /** Runs once the answer is in: keeps what a later step needs. */
    after?: (world: World, response: Response) => void;
    form?: string;
    headers?: Record<string, string>;
    cookies?: boolean;
    origin?: string | null;
}

export function namer(kept: (id: string) => boolean) {
    const names = new Map<string, string>();
    const rename = (text: string, kind: string) => {
        if (!names.has(text)) names.set(text, `${kind}-${names.size}`);
        return names.get(text)!;
    };
    return (text: string): string =>
        text
            .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/g, "<date>")
            .replace(
                /[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}/g,
                (id) => (kept(id) ? id : rename(id, "uuid"))
            )
            .replace(/2fa-[A-Za-z0-9_-]{20}/g, (id) => rename(id, "challenge"))
            .replace(/trust-device-[A-Za-z0-9_-]{32}/g, (id) => rename(id, "trust"))
            .replace(/(?<=secret=)[A-Z2-7]+/g, (value) => `<secret:${value.length}>`)
            .replace(/(?<=")[A-Za-z0-9]{5}-[A-Za-z0-9]{5}(?=\\?")/g, "<backup-code>")
            .replace(/(?<![A-Za-z0-9_-])[A-Za-z0-9_-]{43}(?=:\d)/g, "<code-hash>")
            .replace(/(?<![A-Za-z0-9])[A-Za-z0-9]{32}(?![A-Za-z0-9])/g, (token) =>
                token.startsWith("SeededSession") ? token : rename(token, "token")
            );
}

function normalizeCookie(line: string): string {
    const [pair = "", ...attributes] = line.split(";");
    const equals = pair.indexOf("=");
    const value = pair.slice(equals + 1);
    return [
        `${pair.slice(0, equals)}=${value ? "<value>" : ""}`,
        ...attributes.map((attribute) => attribute.trim()).filter((a) => !/^expires=/i.test(a))
    ].join("; ");
}

/** `{token}` is the session token the last sign-in handed this side. */
function render(text: string, token: string | undefined): string {
    return text.replaceAll("{token}", token ?? "none");
}

export interface RunOptions {
    readonly app: string;
    /** Ids seeded into both sides, compared as they are. */
    readonly kept: (id: string) => boolean;
    /** A row as it is compared, when a column is random bytes. */
    /** Takes random values of other shapes out of a text before it is compared. */
    readonly scrub?: (text: string) => string;
    readonly row?: (table: string, row: Record<string, unknown>) => Record<string, unknown>;
}

export async function run(side: Side, steps: Step[], options: RunOptions) {
    const named = namer(options.kept);
    const name = (text: string) => named(options.scrub?.(text) ?? text);
    const world: World = { side, jar: new CookieJar(), codes: [], token: undefined, last: null, bag: {} };
    const log: unknown[] = [];
    for (const step of steps) {
        step.before?.(world);
        const headers = new Headers(step.headers);
        const cookie = world.jar.header();
        if (cookie && step.cookies !== false && !headers.has("cookie"))
            headers.set("cookie", cookie);
        if (step.origin !== null && step.method !== "GET")
            headers.set("origin", step.origin ?? options.app);
        const given = step.from ? step.from(world) : step.body;
        let body: string | undefined;
        if (step.form !== undefined) {
            headers.set("content-type", "application/x-www-form-urlencoded");
            body = step.form;
        } else if (given !== undefined) {
            if (!headers.has("content-type")) headers.set("content-type", "application/json");
            body =
                typeof given === "string" && headers.get("content-type") !== "application/json"
                    ? given
                    : JSON.stringify(given);
        }
        const request = new Request(`${options.app}/api/auth${render(step.at?.(world) ?? step.path, world.token)}`, {
            method: step.method ?? "GET",
            headers,
            body: body === undefined ? undefined : render(body, world.token)
        });
        const response = await side.handle(request);
        const text = await response.text();
        world.jar.apply(response);
        const parsed = (() => {
            try {
                return JSON.parse(text) as { token?: string; backupCodes?: string[] };
            } catch {
                return null;
            }
        })();
        if (parsed && typeof parsed.token === "string" && /sign-in|verify-/.test(step.path))
            world.token = parsed.token;
        if (parsed && Array.isArray(parsed.backupCodes)) world.codes = parsed.backupCodes;
        world.last = parsed;
        step.after?.(world, response);
        log.push({
            step: `${step.method ?? "GET"} ${step.path}`,
            status: response.status,
            statusText: response.statusText,
            body: name(text),
            contentType: response.headers.get("content-type"),
            location: response.headers.get("location")
                ? name(response.headers.get("location")!)
                : null,
            cacheControl: response.headers.get("cache-control"),
            pragma: response.headers.get("pragma"),
            setCookie: response.headers.getSetCookie().map((line) => name(normalizeCookie(line)))
        });
    }
    const shape = options.row ?? ((_table: string, row: Record<string, unknown>) => row);
    const tables = Object.fromEntries(
        Object.entries(side.fake.tables)
            .filter(([table, rows]) => !table.startsWith("_") && (rows.length > 0 || table === "session"))
            .map(([table, rows]) => [
                table,
                rows.map((row) =>
                    name(
                        JSON.stringify(
                            Object.fromEntries(
                                Object.entries(shape(table, row))
                                    .sort(([a], [b]) => a.localeCompare(b))
                                    .map(([key, value]) => [
                                        key,
                                        key === "password" && value ? "<hash>" : value
                                    ])
                            )
                        )
                    )
                )
            ])
    );
    return { log, tables };
}

/** The answers that differ between two runs, with both sides' values. */
export function differences(theirs: unknown[], ours: unknown[]) {
    return theirs.flatMap((entry, index) => {
        const left = entry as Record<string, unknown>;
        const right = ours[index] as Record<string, unknown> | undefined;
        const keys = Object.keys(left).filter(
            (key) => JSON.stringify(left[key]) !== JSON.stringify(right?.[key])
        );
        if (!keys.length) return [];
        const both = keys.map((key) => [key, { library: left[key], own: right?.[key] }]);
        return [{ index, step: left.step, ...Object.fromEntries(both) }];
    });
}
