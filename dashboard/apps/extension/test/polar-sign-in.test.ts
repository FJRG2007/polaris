// @vitest-environment jsdom
/**
 * Polar signing in with the person's vault. The vault fills; the model learns a
 * state, a site and, between several logins, opaque ids. The first test puts a
 * marker in every secret field and searches everything that leaves the
 * extension for it, after a page that shows the values back every way it can.
 */

import * as agent from "../src/lib/page-agent";
import { Hidden } from "../src/lib/polar-hidden";
import type { AgentOp } from "../src/lib/polar-browser-ops";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PolarBrowser, SITES_KEY, type BrowserApi } from "../src/lib/polar-browser";
import {
    maskUser,
    probeSignIn,
    loginsFor,
    isLocalHost,
    signInOrigin,
    SIGN_IN_SITES_KEY,
    type SignInLogin,
    type SignInVault,
    type SignInProbe
} from "../src/lib/polar-sign-in";

const PASSWORD = "SENTINEL-pass w0rd&=?";
const USER = "sentinel.user@example.com";
const TOTP = "otpauth://totp/x?secret=SENTINELSECRETABC";
const CODE = "918273";
const SENTINELS = [
    "SENTINEL-pass",
    "w0rd",
    "sentinel.user",
    "SENTINELSECRET",
    CODE,
    encodeURIComponent(PASSWORD)
];

const login = (more: Partial<SignInLogin> = {}): SignInLogin => ({
    id: "11111111-1111-4111-8111-111111111111",
    name: `Work ${USER}`,
    username: USER,
    email: null,
    password: PASSWORD,
    totp: TOTP,
    uris: [{ uri: "https://site.example", match: null }],
    ...more
});

const EMPTY: SignInProbe = {
    user: false,
    password: false,
    code: false,
    codeSent: false,
    captcha: false,
    passkey: false
};

interface Setup {
    logins?: SignInLogin[];
    url?: string;
    open?: boolean;
    refused?: "blocked-site" | "warning" | null;
    /** What each probe sees, the last one repeating. */
    probes?: SignInProbe[];
    /** How the grant window is answered; null leaves it unanswered. */
    answer?: "once" | "always" | "deny" | null;
    store?: Record<string, unknown>;
    onFill?: () => void;
}

function setup(options: Setup = {}) {
    const store: Record<string, unknown> = { ...options.store };
    const page = { url: options.url ?? "https://site.example/login", title: "Sign in" };
    const windows: string[] = [];
    const fills: unknown[] = [];
    const refs = new agent.RefTable();
    let browser: PolarBrowser;
    const all = options.probes ?? [{ ...EMPTY, user: true, password: true }, EMPTY];
    let probes = [...all];
    /** What the page shows now: what the filler can type into. */
    let shows = all[0]!;
    const api: BrowserApi = {
        runtime: { getURL: (path) => `chrome-extension://x${path}`, getPlatformInfo: async () => ({}) },
        storage: {
            local: {
                get: async (key) => ({ [key]: store[key] }),
                set: async (items) => void Object.assign(store, items)
            }
        },
        tabs: {
            create: async () => ({ id: 1 }),
            get: async () => ({ id: 1, url: page.url, title: page.title, status: "complete" }),
            remove: async () => undefined,
            query: async () => [{ id: 1, url: page.url }],
            sendMessage: async (_id, message) => {
                const op = (message as { polarAgent: AgentOp }).polarAgent;
                if (op.op === "snapshot")
                    return { ok: true, elements: agent.snapshot(document, refs, op.query) };
                if (op.op === "read") {
                    const read = agent.readText(document, op.selector);
                    return read ? { ok: true, ...read } : { ok: false, refusal: "failed" };
                }
                return { ok: true };
            }
        },
        scripting: { executeScript: async () => [] },
        windows: {
            create: async ({ url }) => {
                windows.push(url);
                const id = new URL(url).searchParams.get("id") ?? "";
                const answer = options.answer === undefined ? "once" : options.answer;
                if (answer) queueMicrotask(() => browser.answer(id, answer));
                return { id: 1 };
            }
        }
    };
    let open = options.open ?? true;
    const vault: SignInVault = {
        open: async () => open,
        logins: async () => options.logins ?? [login()],
        refusedPage: async () => options.refused ?? null,
        probe: async () => (shows = probes.length > 1 ? probes.shift()! : probes[0]!),
        code: async () => CODE,
        fill: async (_tab, values) => {
            fills.push(values);
            options.onFill?.();
            return {
                user: shows.user && Boolean(values.username),
                pass: shows.password && Boolean(values.password),
                code: shows.code && Boolean(values.code)
            };
        }
    };
    browser = new PolarBrowser({
        api,
        vault,
        link: async () => ({ origin: "https://polaris.example", token: "t" }),
        say: async () => "bar"
    });
    return {
        browser,
        store,
        page,
        windows,
        fills,
        unlock: () => (open = true),
        /** The page back at its first step, for another run. */
        reload: () => (probes = [...all])
    };
}

const asker = { kind: "chat" as const, id: "polar", name: "Polar" };

async function run(env: ReturnType<typeof setup>, more: Record<string, unknown> = {}) {
    env.reload();
    vi.useFakeTimers();
    const pending = env.browser.run({ kind: "signin", asker, ...more });
    await vi.runAllTimersAsync();
    vi.useRealTimers();
    return pending;
}

const report = (result: unknown) =>
    (result as { signIn: { state: string; reason?: string; need?: string; used?: string } }).signIn;

afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = "";
});

/** The boxes as the filler leaves them, on a page that then shows everything back. */
function leakyPage(env: { page: { url: string; title: string } }): () => void {
    return () => {
        document.body.innerHTML = `
            <h1>Welcome ${USER.toUpperCase()}</h1>
            <p>Your password is ${PASSWORD} and code ${CODE}, key SENTINELSECRETABC</p>
            <a href="https://site.example/?p=${encodeURIComponent(PASSWORD)}&u=${USER}">account of ${USER}</a>
            <button aria-label="${"x".repeat(185)} ${PASSWORD}">b</button>
            <input type="text" name="shown" value="${PASSWORD.replace(/&/g, "&amp;")}">
            <input type="text" name="who" value="${USER}">`;
        for (const [name, kind] of [
            ["shown", "password"],
            ["who", "value"]
        ] as const) {
            const box = document.querySelector(`input[name="${name}"]`) as HTMLInputElement & {
                __polarisFilled?: string;
            };
            box.__polarisFilled = kind;
        }
        env.page.title = `Inbox - ${USER}`;
        env.page.url = `https://site.example/home?user=${encodeURIComponent(USER)}`;
    };
}

describe("nothing secret leaves the extension", () => {
    it("never, in the sign-in answers or in any page read after it", async () => {
        const env = setup({
            logins: [login(), login({ id: "22222222-2222-4222-8222-222222222222", name: "Other" })],
            onFill: () => leak()
        });
        const leak = leakyPage(env);
        const left: unknown[] = [];

        const choose = await run(env);
        left.push(choose);
        expect(report(choose).state).toBe("choose");
        const choices = (choose as { signIn: { choices: { login: string; user: string }[] } }).signIn
            .choices;
        expect(choices[0]!.user).toBe("se***@example.com");

        const done = await run(env, { login: choices[0]!.login });
        left.push(done);
        expect(report(done).state).toBe("signed-in");
        expect(env.fills.length).toBeGreaterThan(0);

        const read = await env.browser.run({ kind: "read", approved: true });
        const find = await env.browser.run({ kind: "find", approved: true });
        const guess = await env.browser.run({ kind: "find", query: "SENTINEL-p", approved: true });
        const probe = await env.browser.run({
            kind: "read",
            selector: 'input[value^="SENT"]',
            approved: true
        });
        const attribute = await env.browser.run({
            kind: "read",
            selector: 'div:has([data-x^="SENT"])',
            approved: true
        });
        expect(attribute.ok).toBe(false);
        left.push(read, find, guess, probe, attribute);

        expect(probe.ok).toBe(false);
        expect((guess as { elements?: unknown[] }).elements).toEqual([]);
        expect((read as { text: string }).text).toContain("[hidden]");
        const out = JSON.stringify(left).toLowerCase();
        for (const sentinel of SENTINELS) expect(out).not.toContain(sentinel.toLowerCase());
    });

    it("reports the poll's features and sign-in sites, and posts no values", async () => {
        const env = setup({
            answer: "always",
            store: {},
            onFill: () => leak()
        });
        const leak = leakyPage(env);
        const sent: string[] = [];
        const commands = [
            { id: "abcdefgh12", command: { kind: "signin", asker } },
            { id: "abcdefgh13", command: { kind: "read", approved: true } }
        ];
        let polls = 0;
        const fetcher = (async (url: string, init: RequestInit) => {
            sent.push(`${url} ${JSON.stringify(init.headers)} ${String(init.body ?? "")}`);
            if (!url.endsWith("/next")) return new Response(null, { status: 200 });
            const next = commands[polls++];
            if (next) return Response.json(next);
            // Both answers are in before the loop is told to stop.
            await vi.waitFor(
                () => expect(sent.filter((line) => line.includes("/result")).length).toBe(2),
                { timeout: 15_000 }
            );
            if (polls === 3) return new Response(null, { status: 204 });
            return new Response(null, { status: 401 });
        }) as typeof fetch;
        const browser = new PolarBrowser({
            api: (env.browser as unknown as { deps: { api: BrowserApi } }).deps.api,
            vault: (env.browser as unknown as { deps: { vault: SignInVault } }).deps.vault,
            link: async () => ({ origin: "https://polaris.example", token: "t" }),
            say: async () => "bar",
            fetch: fetcher
        });
        browser.answer = browser.answer.bind(browser);
        const answered = vi.spyOn(env.browser, "answer").mockImplementation((id, grant) =>
            browser.answer(id, grant)
        );
        await browser.loop();
        answered.mockRestore();
        const all = sent.join("\n").toLowerCase();
        expect(all).toContain('"x-polar-features":"signin"');
        expect(all).toContain('"x-polar-signins":"site.example"');
        for (const sentinel of SENTINELS) expect(all).not.toContain(sentinel.toLowerCase());
    }, 30_000);
});

describe("when it may fill", () => {
    it("asks once per asker, site and item, and not again after always", async () => {
        const env = setup({ answer: "always" });
        await run(env);
        expect(env.windows).toHaveLength(1);
        const asked = new URL(env.windows[0]!).searchParams;
        expect(asked.get("signin")).toBe("1");
        expect(asked.get("site")).toBe("site.example");
        await run(env);
        expect(env.windows).toHaveLength(1);
        await run(env, { asker: { kind: "agent", id: "a1", name: "Night" } });
        expect(env.windows).toHaveLength(2);
        await env.browser.forgetSites("site.example");
        expect(env.store[SIGN_IN_SITES_KEY]).toEqual([]);
        await run(env);
        expect(env.windows).toHaveLength(3);
    });

    it("asks every time after once, even on a site Polar may browse", async () => {
        const env = setup({ store: { [SITES_KEY]: ["site.example"] } });
        await run(env);
        await run(env);
        expect(env.windows).toHaveLength(2);
    });

    it("fills nothing on a no, and says so", async () => {
        const env = setup({ answer: "deny" });
        const result = await run(env);
        expect(report(result)).toMatchObject({ state: "refused", reason: "denied" });
        expect(report(result).used).toBeUndefined();
        expect(env.fills).toHaveLength(0);
    });

    it("waits for the person when the question goes unanswered", async () => {
        const env = setup({ answer: null });
        expect(report(await run(env))).toMatchObject({ state: "needs-person", need: "approval" });
        expect(env.fills).toHaveLength(0);
    });

    it.each([
        ["http://site.example/login", "insecure-page"],
        ["file:///etc/passwd", "insecure-page"]
    ])("refuses %s", async (url, reason) => {
        const env = setup({ url });
        expect(report(await run(env))).toMatchObject({ state: "refused", reason });
        expect(env.windows).toHaveLength(0);
        expect(env.fills).toHaveLength(0);
    });

    it("refuses a site the person blocked, and one under a warning", async () => {
        const blocked = setup();
        expect(report(await run(blocked, { blocked: ["*.example"] })).reason).toBe("blocked-site");
        const warned = setup({ refused: "warning" });
        expect(report(await run(warned)).reason).toBe("warning");
        expect(warned.fills).toHaveLength(0);
    });

    it("finds no login for another host, however alike", async () => {
        const env = setup({ url: "https://site.example.evil.test/login" });
        expect(report(await run(env)).state).toBe("no-login");
        expect(env.windows).toHaveLength(0);
    });

    it("stops if the page left for another origin while the person decided", async () => {
        const env = setup({ answer: null });
        vi.useFakeTimers();
        const pending = env.browser.run({ kind: "signin", asker });
        await vi.advanceTimersByTimeAsync(100);
        env.page.url = "https://evil.test/login";
        env.browser.answer(new URL(env.windows[0]!).searchParams.get("id")!, "once");
        await vi.runAllTimersAsync();
        expect(report(await pending)).toMatchObject({ state: "refused", reason: "page-changed" });
        expect(env.fills).toHaveLength(0);
    });

    it("unlocks in its own window, or says the vault is locked", async () => {
        const locked = setup({ open: false, answer: "deny" });
        expect(report(await run(locked)).state).toBe("locked");
        expect(new URL(locked.windows[0]!).searchParams.get("unlock")).toBe("1");
        const unlocking = setup({ open: false, answer: null });
        vi.useFakeTimers();
        const pending = unlocking.browser.run({ kind: "signin", asker });
        await vi.advanceTimersByTimeAsync(100);
        unlocking.unlock();
        unlocking.browser.answer(
            new URL(unlocking.windows[0]!).searchParams.get("id")!,
            "once"
        );
        await vi.runAllTimersAsync();
        // Unlocked, so it went on to the question about the site.
        expect(new URL(unlocking.windows[1]!).searchParams.get("signin")).toBe("1");
        await pending;
    });

    it("leaves an item that asks for the master password again to the person", async () => {
        const env = setup({ logins: [login({ reprompt: true })] });
        expect(report(await run(env))).toMatchObject({
            state: "needs-person",
            need: "password-check"
        });
        expect(env.fills).toHaveLength(0);
    });
});

describe("several steps", () => {
    const names = { ...EMPTY, user: true };

    it("walks name, password and then the code", async () => {
        const env = setup({
            probes: [names, { ...EMPTY, password: true }, { ...EMPTY, code: true }, EMPTY]
        });
        const result = await run(env);
        expect(report(result)).toMatchObject({ state: "signed-in", used: login().id });
        expect(env.fills).toHaveLength(3);
        expect(env.fills[2]).toMatchObject({ password: null, username: null, code: CODE });
    });

    it("says it is waiting when the password box is still there", async () => {
        const both = { ...EMPTY, user: true, password: true };
        const env = setup({ probes: [both, both] });
        expect(report(await run(env)).state).toBe("filled-waiting");
        expect(env.fills).toHaveLength(1);
    });

    it.each([
        [{ ...EMPTY, captcha: true }, "captcha"],
        [{ ...EMPTY, code: true, codeSent: true }, "code"],
        [{ ...EMPTY, passkey: true }, "passkey"]
    ])("hands over to the person for %o", async (after, need) => {
        const env = setup({
            logins: [login({ totp: null })],
            probes: [{ ...EMPTY, user: true, password: true }, after]
        });
        expect(report(await run(env))).toMatchObject({ state: "needs-person", need });
    });

    it("says there is no form on a page without one", async () => {
        const env = setup({ probes: [EMPTY] });
        expect(report(await run(env))).toMatchObject({ state: "refused", reason: "no-form" });
        expect(env.windows).toHaveLength(0);
    });
});

describe("the parts", () => {
    it("reads what a sign-in page asks for, as booleans", () => {
        vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
            width: 200,
            height: 40
        } as DOMRect);
        document.body.innerHTML = `<form><input type="email" name="email"><input type="password"></form>`;
        expect(probeSignIn()).toEqual({ ...EMPTY, user: true, password: true });
        document.body.innerHTML = `<p>We texted a code to your phone.</p><input autocomplete="one-time-code">`;
        expect(probeSignIn()).toMatchObject({ code: true, codeSent: true, password: false });
        document.body.innerHTML = `<div class="g-recaptcha">x</div><button>Use a passkey</button>`;
        expect(probeSignIn()).toMatchObject({ captcha: true, passkey: true });
        vi.restoreAllMocks();
    });

    it("offers no pattern, and no prefix that runs into another host", () => {
        const items = [
            login({ uris: [{ uri: ".*", match: 4 }] }),
            login({ uris: [{ uri: "https://site.example", match: 2 }] })
        ];
        expect(loginsFor(items, "https://site.example.evil.test/")).toEqual([]);
        expect(loginsFor(items, "https://site.example/a")).toHaveLength(1);
    });

    it("types over http only on this machine and network", () => {
        expect(signInOrigin("http://192.168.1.1/")).not.toBeNull();
        expect(signInOrigin("http://nas.local:5000/")).not.toBeNull();
        expect(signInOrigin("http://example.com/")).toBeNull();
        expect(isLocalHost("10.evil.com")).toBe(false);
    });

    it("masks a user name", () => {
        expect(maskUser("ab")).toBe("a***");
        expect(maskUser("jonathan")).toBe("jo***");
        expect(maskUser("j@x.com")).toBe("***@x.com");
    });

    it("takes out the start of a value a text was cut inside", () => {
        const hidden = new Hidden();
        hidden.add(["correct-horse-battery"]);
        expect(hidden.scrub("pw: correct-hor...")).toBe("pw: [hidden]...");
        expect(hidden.scrub("pw: correct-hor")).toBe("pw: [hidden]");
    });
});
