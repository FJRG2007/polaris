// @vitest-environment jsdom
/**
 * The real `public/offline.html`, run on what the real `rememberInstance` stored
 * and against real signatures: the page keeps its own copy of the offer, because
 * no bundle can be counted on while the domain is down, and this is what holds
 * that copy to `lib/local-address.ts` and the catalogs.
 */

import { join } from "node:path";
import { readFileSync } from "node:fs";
import en from "../../messages/en-US/components.json";
import es from "../../messages/es-ES/components.json";
import { generateKeyPairSync, sign } from "node:crypto";
import { moveFragment, onLocalCertificate, rememberInstance } from "@/lib/local-address";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { markUpdateInProgress } from "@/lib/update-in-progress";
import { DOWN_BEFORE_MOVE_MS, FAILURES_BEFORE_MOVE } from "@/lib/address-failover";
import { challengeMessage } from "@polaris/core/instance-fallback";
import { OFFLINE_ANSWERED_KEY } from "@/components/installed-app";

const HTML = readFileSync(join(__dirname, "../../public/offline.html"), "utf8");
const SCRIPT = /<script>([\s\S]*)<\/script>/.exec(HTML)?.[1] ?? "";
const BODY = /<body>([\s\S]*)<script>/.exec(HTML)?.[1] ?? "";
const STYLE = /<style>([\s\S]*)<\/style>/.exec(HTML)?.[1] ?? "";

const ID = "plr_instance-one";
const pair = generateKeyPairSync("ed25519");
const stranger = generateKeyPairSync("ed25519");
const publicKey = String(pair.publicKey.export({ format: "jwk" }).x);
const here = window.location.origin;

type Reply = "signed" | "stranger" | "not-polaris" | "refused" | number;

/** What each address does when challenged; anything unnamed is not there. */
function serve(addresses: string[], replies: Record<string, Reply>) {
    const seen: { url: string; init: RequestInit }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
        seen.push({ url, init });
        if (url === `${here}/api/instance`) {
            return Response.json({ id: ID, publicKey, addresses });
        }
        const { origin } = new URL(url);
        const reply = replies[origin] ?? "refused";
        if (reply === "refused") throw new TypeError("Failed to fetch");
        if (typeof reply === "number") return new Response(null, { status: reply });
        if (reply === "not-polaris") return new Response("<html></html>");
        const { nonce } = JSON.parse(String(init.body)) as { nonce: string };
        const key = reply === "signed" ? pair.privateKey : stranger.privateKey;
        const message = Buffer.from(challengeMessage(ID, origin, nonce));
        const signature = sign(null, message, key).toString("base64url");
        return Response.json({ id: ID, origin, nonce, signature });
    });
    return seen;
}

/** The page's own address, with `assign` watched: jsdom's cannot be replaced. */
function pageLocation() {
    return {
        origin: here,
        href: window.location.href,
        pathname: window.location.pathname,
        search: window.location.search,
        assign: vi.fn(),
        reload: vi.fn()
    };
}

let page = pageLocation();

/** Which run of the page is the live one. A page left from an earlier test
 *  still has its probes on the real clock, and one firing during a later test
 *  would move that test's page twice: each run's timers act only while it is
 *  the latest. Read through globalThis at the call, so fake timers still drive. */
let generation = 0;

function run() {
    page = pageLocation();
    document.body.innerHTML = BODY;
    const mine = ++generation;
    const timeout = (work: () => void, ms?: number) =>
        globalThis.setTimeout(() => {
            if (generation === mine) work();
        }, ms);
    new Function("location", "setTimeout", SCRIPT)(page, timeout);
}

/** Lets signatures verify, which fake timers do not drive. WebCrypto finishes on
 *  real time, which a loaded CI runner stretches past any fixed number of turns,
 *  so this also waits out a short stretch of the clock fake timers leave alone. */
async function settle() {
    const until = process.hrtime.bigint() + 30_000_000n;
    for (let turn = 0; turn < 20 || process.hrtime.bigint() < until; turn += 1) {
        await new Promise((resolve) => setImmediate(resolve));
    }
}

async function pass(ms: number) {
    for (let at = 0; at < ms; at += 500) {
        await vi.advanceTimersByTimeAsync(500);
        await settle();
    }
}

/** Goes on past `ms` while nothing has happened yet: a signature is checked on
 *  real time, so a loaded machine can need more turns than the clock suggests. */
async function passUntil(ms: number, happened: () => boolean) {
    await pass(ms);
    for (let step = 0; step < 40 && !happened(); step += 1) await pass(500);
}

/** Stores the record the way a working tab does, then opens the page. */
async function open(addresses: string[], replies: Record<string, Reply>) {
    const seen = serve(addresses, replies);
    await rememberInstance();
    run();
    await new Promise((resolve) => setTimeout(resolve, 50));
    return seen;
}

function offered() {
    return document.getElementById("local")?.hidden ? null : document.querySelector("#local a");
}

const kept = new Map<string, string>();

beforeEach(() => {
    kept.clear();
    vi.stubGlobal("localStorage", {
        getItem: (key: string) => kept.get(key) ?? null,
        setItem: (key: string, value: string) => void kept.set(key, value)
    });
    window.sessionStorage.clear();
    document.cookie = "polaris-locale=; Max-Age=0; Path=/";
    window.history.replaceState(null, "", "/s/share-token?key=value");
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
});

describe("the offline page", () => {
    it("stands as it is with nothing remembered", async () => {
        document.body.innerHTML = BODY;
        new Function(SCRIPT)();
        await new Promise((resolve) => setTimeout(resolve, 0));
        expect(offered()).toBeNull();
    });

    it("carries the address to one that proved it is this Polaris", async () => {
        const origin = "https://lan-192-168-1-2.example.com";
        await open([here, origin], { [origin]: "signed" });
        expect(offered()?.getAttribute("href")).toBe(`${origin}/s/share-token?key=value`);
        expect(offered()?.textContent).toBe(en.network.useLocal);
    });

    it("prefers a proven address, and does not call a public one your network", async () => {
        const origin = "https://other.example.com";
        await open([here, "https://polaris.local", origin], { [origin]: "signed" });
        expect(offered()?.getAttribute("href")).toContain(origin);
        expect(offered()?.textContent).toBe(en.network.useOther);
    });

    it("gives a local address it could not ask only its front door", async () => {
        const origin = "https://192.168.1.2";
        await open([here, origin], {});
        expect(offered()?.getAttribute("href")).toBe(origin);
    });

    it("never fetches an address on the local certificate, and still offers it", async () => {
        const local = ["https://polaris.local", "https://192.168.1.2", "https://10.0.0.5"];
        const seen = await open([here, ...local], {
            "https://polaris.local": "signed",
            "https://192.168.1.2": "signed"
        });
        expect(seen.some(({ url }) => local.some((origin) => url.startsWith(origin)))).toBe(false);
        expect(offered()?.getAttribute("href")).toBe("https://polaris.local");
        expect(offered()?.textContent).toBe(en.network.useLocal);
    });

    it("falls back to the local address when the LAN name does not resolve", async () => {
        await open([here, "https://lan-192-168-1-2.example.com", "https://polaris.local"], {});
        expect(offered()?.getAttribute("href")).toBe("https://polaris.local");
    });

    it.each<Reply>(["stranger", "not-polaris", 404, 429])(
        "never offers an address that answers as something else: %s",
        async (reply) => {
            const origin = "https://lan-192-168-1-2.example.com";
            await open([here, origin], { [origin]: reply });
            expect(offered()).toBeNull();
        }
    );

    it("never offers a silent public address", async () => {
        await open([here, "https://public.example.com"], {});
        expect(offered()).toBeNull();
    });

    it("never offers the address it is already on, even a local-looking one", async () => {
        const seen = await open([here], {});
        expect(offered()).toBeNull();
        expect(seen.some(({ url }) => url.endsWith("/api/instance/challenge"))).toBe(false);
    });

    it("sends a nonce and nothing else, with no cookie", async () => {
        const origin = "https://lan-192-168-1-2.example.com";
        const seen = await open([here, origin], { [origin]: "signed" });
        const asked = seen.filter(({ url }) => url.startsWith(origin));
        expect(asked.map(({ url }) => url)).toEqual([`${origin}/api/instance/challenge`]);
        expect(asked[0]?.init.credentials).toBe("omit");
        expect(Object.keys(JSON.parse(String(asked[0]?.init.body)))).toEqual(["nonce"]);
    });

    it("offers unasked exactly what the banner offers unasked", async () => {
        const origins = [
            "https://polaris.local",
            "https://10.1.2.3",
            "https://192.168.1.2:8443",
            "https://172.16.0.1",
            "https://172.31.0.1",
            "https://172.32.0.1",
            "https://8.8.8.8",
            "https://example.com",
            "https://local.example.com",
            "https://lan-192-168-1-2.example.com"
        ];
        for (const origin of origins) {
            kept.clear();
            await open([origin], {});
            expect(offered() !== null, origin).toBe(onLocalCertificate(origin));
        }
    });

    it("takes no status from the LAN name as proof", async () => {
        // No status is proof: a gateway failure is a LAN name that is not there, any
        // other is one that is not this Polaris. Neither is offered.
        const origin = "https://lan-192-168-1-2.example.com";
        for (const status of [500, 502, 503, 504, 519, 520, 530, 531]) {
            kept.clear();
            await open([origin], { [origin]: status });
            expect(offered(), `status ${status}`).toBeNull();
        }
    });

    it("speaks the account's language, in the catalog's words", async () => {
        document.cookie = "polaris-locale=es-ES; Path=/";
        const origin = "https://polaris.local";
        await open([here, origin], { [origin]: "signed" });
        expect(offered()?.textContent).toBe(es.network.useLocal);
        expect(document.querySelector("button")?.textContent).toBe(es.network.retry);
        expect(document.documentElement.lang).toBe("es-ES");
        document.documentElement.lang = "en";
    });

    it("keeps the public label in step with the catalogs", () => {
        expect(SCRIPT).toContain(en.network.useOther);
        expect(SCRIPT).toContain(es.network.useOther);
    });
});

describe("the way out of the page", () => {
    beforeEach(() => {
        const style = document.createElement("style");
        style.textContent = STYLE;
        document.head.append(style);
    });

    afterEach(() => {
        delete (window as { polarisDesktop?: unknown }).polarisDesktop;
        document.head.querySelector("style")?.remove();
    });

    it("links the guide, and offers no servers in a browser", async () => {
        await open([here], {});
        const guide = document.querySelector<HTMLAnchorElement>("#help a");
        expect(guide?.href).toContain("/en/docs/troubleshooting/");
        const button = document.getElementById("servers") as HTMLElement;
        expect(button.hidden).toBe(true);
        expect(getComputedStyle(button).display).toBe("none");
    });

    it("opens the servers window from the desktop app", async () => {
        const openServers = vi.fn();
        (window as { polarisDesktop?: unknown }).polarisDesktop = { openServers };
        await open([here], {});
        const button = document.getElementById("servers") as HTMLElement;
        expect(button.hidden).toBe(false);
        expect(getComputedStyle(button).display).toBe("block");
        button.click();
        expect(openServers).toHaveBeenCalledOnce();
    });

    it("sends a Spanish reader to the Spanish guide", async () => {
        document.cookie = "polaris-locale=es-ES; Path=/";
        await open([here], {});
        const guide = document.querySelector<HTMLAnchorElement>("#help a");
        expect(guide?.href).toContain("/es/docs/troubleshooting/");
        expect(guide?.textContent).toBe("Cómo solucionarlo");
    });

    describe("moving by itself", () => {
        const origin = "https://lan-192-168-1-2.example.com";
        let submitted: HTMLFormElement[];

        beforeEach(() => {
            submitted = [];
            vi.spyOn(HTMLFormElement.prototype, "submit").mockImplementation(function (this: HTMLFormElement) {
                submitted.push(this);
            });
        });

        function holdTicket(forOrigin: string, expiresAt = Date.now() + 60_000) {
            window.sessionStorage.setItem(
                "polaris.handoff",
                JSON.stringify({ at: Date.now(), tickets: { [forOrigin]: { ticket: "t.k", expiresAt } } })
            );
        }

        /** Opens the page with the domain silent and its clock in the test's hands. */
        async function openDown(addresses: string[], replies: Record<string, Reply>) {
            vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
            serve(addresses, replies);
            await rememberInstance();
            run();
            await settle();
        }

        const plain = `${origin}/s/share-token?key=value${moveFragment(here, "")}`;

        it("holds the guard lib/address-failover holds", () => {
            expect(SCRIPT).toContain(`FAILURES_BEFORE_MOVE = ${FAILURES_BEFORE_MOVE};`);
            expect(SCRIPT).toContain(`DOWN_BEFORE_MOVE_MS = ${DOWN_BEFORE_MOVE_MS};`);
        });

        it("goes to a proven address with no ticket, on the same page, not on a blip", async () => {
            await openDown([here, origin], { [origin]: "signed" });
            await pass(DOWN_BEFORE_MOVE_MS - 500);
            expect(page.assign).not.toHaveBeenCalled();
            await pass(2_000);
            expect(page.assign).toHaveBeenCalledExactlyOnceWith(plain);
            expect(submitted).toHaveLength(0);
        });

        it("posts the ticket when the tab holds one, with the page it was on", async () => {
            holdTicket(origin);
            await openDown([here, origin], { [origin]: "signed" });
            await passUntil(8_000, () => submitted.length > 0 || vi.mocked(page.assign).mock.calls.length > 0);
            expect(submitted).toHaveLength(1);
            const form = submitted[0]!;
            expect(form.method.toLowerCase()).toBe("post");
            // Named where it came from, the way the banner's own move does, so the
            // page there goes back by itself once this address answers again.
            expect(form.action).toBe(`${origin}/api/instance/handoff/redeem${moveFragment(here, "")}`);
            const fields = Object.fromEntries(new FormData(form).entries());
            expect(fields).toEqual({ ticket: "t.k", to: "/s/share-token?key=value" });
            expect(page.assign).not.toHaveBeenCalled();
        });

        it("does not post a ticket that is out of date", async () => {
            holdTicket(origin, Date.now() - 1);
            await openDown([here, origin], { [origin]: "signed" });
            await passUntil(8_000, () => submitted.length > 0 || vi.mocked(page.assign).mock.calls.length > 0);
            expect(submitted).toHaveLength(0);
            expect(page.assign).toHaveBeenCalledWith(plain);
        });

        it("reloads, and goes nowhere, when the domain answers before the guard is met", async () => {
            await openDown([here, origin], { [origin]: "signed" });
            vi.stubGlobal("fetch", async () => new Response(""));
            await pass(8_000);
            expect(page.assign).not.toHaveBeenCalled();
            expect(page.reload).toHaveBeenCalled();
        });

        it("never goes to an address that did not prove itself", async () => {
            holdTicket(origin);
            await openDown([here, origin], { [origin]: "stranger" });
            await pass(8_000);
            expect(submitted).toHaveLength(0);
            expect(page.assign).not.toHaveBeenCalled();
        });

        it("leaves a local-certificate address as a link, and says why", async () => {
            holdTicket("https://polaris.local");
            await openDown([here, "https://polaris.local"], {});
            await pass(8_000);
            expect(submitted).toHaveLength(0);
            expect(page.assign).not.toHaveBeenCalled();
            expect(offered()?.getAttribute("href")).toBe("https://polaris.local");
            expect(document.getElementById("why")?.hidden).toBe(false);
            expect(document.getElementById("why")?.textContent).toBe(en.network.notAutomatic);
        });

        it("says why in Spanish too", async () => {
            document.cookie = "polaris-locale=es-ES; Path=/";
            await open([here, "https://polaris.local"], {});
            expect(document.getElementById("why")?.textContent).toBe(es.network.notAutomatic);
            document.documentElement.lang = "en";
        });

        it("waits out an update", async () => {
            await openDown([here, origin], { [origin]: "signed" });
            markUpdateInProgress();
            await pass(30_000);
            expect(page.assign).not.toHaveBeenCalled();
            expect(offered()).not.toBeNull();
        });

        it("leaves the desktop app to move its own window", async () => {
            (window as { polarisDesktop?: unknown }).polarisDesktop = {};
            await openDown([here, origin], { [origin]: "signed" });
            await pass(8_000);
            expect(page.assign).not.toHaveBeenCalled();
        });
    });
});

describe("coming back by itself", () => {
    // The phone of 2026-12-25: "not reachable" on every reload, while a private
    // window, which has no service worker, got in.
    let unregister: ReturnType<typeof vi.fn>;

    beforeEach(() => {
        unregister = vi.fn(async () => true);
        vi.stubGlobal("navigator", {
            language: "en-US",
            serviceWorker: { getRegistrations: async () => [{ unregister }] }
        });
        vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    });

    /** The page drawn for a navigation, then the time its first probe takes. */
    async function draw() {
        run();
        await settle();
        await pass(3_500);
        return page;
    }

    it("leaves the note the app clears once a reload got through", () => {
        expect(SCRIPT).toContain(`ANSWERED_KEY = "${OFFLINE_ANSWERED_KEY}";`);
    });

    it("keeps the worker when the app loaded between two offline pages", async () => {
        vi.stubGlobal("fetch", async () => new Response("<html></html>"));
        await draw();
        // The reload reached the app, which clears the note (installed-app.tsx).
        window.sessionStorage.removeItem(OFFLINE_ANSWERED_KEY);
        await draw();
        await settle();
        expect(unregister).not.toHaveBeenCalled();
    });

    it("reloads once Polaris answers after one failed navigation, keeping the worker", async () => {
        vi.stubGlobal("fetch", async () => new Response("<html></html>"));
        const drawn = await draw();
        expect(drawn.reload).toHaveBeenCalledOnce();
        expect(unregister).not.toHaveBeenCalled();
    });

    it("lets the worker go when the reload after an answer is drawn here again", async () => {
        vi.stubGlobal("fetch", async () => new Response("<html></html>"));
        await draw();
        const again = await draw();
        await settle();
        expect(unregister).toHaveBeenCalledOnce();
        expect(again.reload).toHaveBeenCalledOnce();
    });

    it("lets it go once, not on every reload that follows", async () => {
        vi.stubGlobal("fetch", async () => new Response("<html></html>"));
        await draw();
        await draw();
        await settle();
        const third = await draw();
        await settle();
        expect(unregister).toHaveBeenCalledOnce();
        expect(third.reload).toHaveBeenCalledOnce();
    });

    it("keeps the worker when a gateway answered for a Polaris that is down", async () => {
        vi.stubGlobal("fetch", async () => new Response(null, { status: 502 }));
        const first = await draw();
        const second = await draw();
        expect(first.reload).not.toHaveBeenCalled();
        expect(second.reload).not.toHaveBeenCalled();
        expect(unregister).not.toHaveBeenCalled();
    });

    it("keeps the worker when the reload is drawn here long after the answer", async () => {
        vi.stubGlobal("fetch", async () => new Response("<html></html>"));
        await draw();
        await pass(31_000);
        await draw();
        await settle();
        expect(unregister).not.toHaveBeenCalled();
    });
});
