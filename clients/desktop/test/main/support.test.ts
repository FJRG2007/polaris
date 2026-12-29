/** Get help: the code flow, consent, and how a session ends (`main/support/session`). */

import { createGuestSupportApi, createSupportApi } from "../../src/main/support/api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { helpLinkIn, readHelpInput, type HelpView, type StreamEvent } from "../../src/shared/support";
import { CONSENT_MS, END_MS, SupportSession, type SupportApi, type SupportDeps } from "../../src/main/support/session";

const ORIGIN = "https://polaris.example";
const ID = "11111111-1111-4111-8111-111111111111";
const INVITE = `${ID}.${"a".repeat(43)}`;

function harness(overrides: { server?: string | null; indicatorShows?: boolean; } = {}) {
    const api = {
        code: vi.fn(async () => ({ sessionId: ID, rendezvous: "1234", ticket: { token: "t", path: "/api/deploy/ws/support" } })),
        redeem: vi.fn(async () => ({ sessionId: ID, issuerName: "Ada", ticket: { token: "t", path: "/api/deploy/ws/support" } })),
        helper: vi.fn(async () => ({ name: "Ada", picture: null })),
        end: vi.fn(async () => undefined)
    } satisfies SupportApi;
    let heard: (event: StreamEvent) => void = () => undefined;
    const stream = { start: vi.fn(async () => undefined), consent: vi.fn(), capture: vi.fn(async () => undefined), pause: vi.fn(), stop: vi.fn() };
    let lost: () => void = () => undefined;
    const indicator = {
        show: vi.fn((_helper: string, gone: () => void) => {
            lost = gone;
            return Promise.resolve(overrides.indicatorShows ?? true);
        }),
        pause: vi.fn(),
        hide: vi.fn()
    };
    const input = { available: true, start: vi.fn(() => true), apply: vi.fn(), release: vi.fn(), stop: vi.fn() };
    const views: HelpView[] = [];
    const deps: SupportDeps = {
        api: () => api,
        input,
        stream: (listener) => {
            heard = listener;
            return stream;
        },
        indicator,
        server: () => (overrides.server === undefined ? ORIGIN : overrides.server),
        device: () => ({ name: "pc", os: "win32", version: "1" }),
        screenBlocked: () => false,
        changed: (view) => views.push(view),
        ask: vi.fn()
    };
    const session = new SupportSession(deps);
    return { session, api, stream, indicator, input, deps, emit: (event: StreamEvent) => heard(event), loseIndicator: () => lost() };
}

async function asked(h: ReturnType<typeof harness>) {
    await h.session.offer();
    h.emit({ type: "authenticated" });
    await vi.advanceTimersByTimeAsync(0);
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("the code", () => {
    it("shows nine digits and hands the secret half only to the streaming page", async () => {
        const h = harness();
        await h.session.offer();
        const view = h.session.view();
        expect(view.phase).toBe("waiting");
        expect(view.code).toMatch(/^123 4\d\d \d{3}$/);
        const config = (h.stream.start.mock.calls[0] as unknown[])[0] as { secret: string; url: string; origin: string; };
        expect(view.code!.replace(/ /g, "")).toBe(`1234${config.secret}`);
        expect(config.url).toBe("wss://polaris.example/api/deploy/ws/support?role=host");
        expect(config.origin).toBe(ORIGIN);
    });

    it("joins with a typed code, sending the server only the first four digits", async () => {
        const h = harness();
        await h.session.enter("123 456-789");
        expect(h.api.redeem).toHaveBeenCalledWith("1234", undefined);
        expect(h.session.view()).toMatchObject({ phase: "waiting", code: null });
        expect((h.stream.start.mock.calls[0] as unknown[])[0]).toMatchObject({ secret: "56789" });
    });

    it("says why nothing started, and asks the server nothing", async () => {
        const none = harness({ server: null });
        await none.session.offer();
        expect(none.session.view().message).toContain("sign in");
        const bad = harness();
        await bad.session.enter("12");
        // A plain http link to another Polaris is not one it connects to.
        await bad.session.enter("http://other.example/h/123456789");
        expect(bad.session.view().message).toContain("https link");
        expect(bad.api.redeem).not.toHaveBeenCalled();
    });

    it("expires ten minutes after it is shown, whatever the server's clock says", async () => {
        const h = harness();
        const answer = { code: { sessionId: ID, rendezvous: "1234", expiresAt: 0, ticket: { token: "t", path: "/api/deploy/ws/support" } } };
        h.api.code.mockImplementation(createSupportApi(ORIGIN, async () => new Response(JSON.stringify(answer))).code);
        await h.session.offer();
        await vi.advanceTimersByTimeAsync(599_000);
        expect(h.session.view().phase).toBe("waiting");
        await vi.advanceTimersByTimeAsync(1_001);
        expect(h.session.view().phase).toBe("ended");
        await vi.advanceTimersByTimeAsync(END_MS);
        expect(h.api.end).toHaveBeenCalledWith(ID);
    });

    it("ends the server's session when stopped before the server answered", async () => {
        const h = harness();
        const starting = h.session.offer();
        h.session.stop();
        await starting;
        await vi.advanceTimersByTimeAsync(END_MS);
        expect(h.stream.start).not.toHaveBeenCalled();
        expect(h.api.end).toHaveBeenCalledWith(ID);
    });
});

describe("consent", () => {
    it("captures nothing and shows nothing before Allow", async () => {
        const h = harness();
        await asked(h);
        expect(h.session.view()).toMatchObject({ phase: "asking", helper: { name: "Ada" } });
        expect(h.deps.ask).toHaveBeenCalled();
        expect(h.session.mayCapture).toBe(false);
        h.session.pause(true);
        expect(h.stream.capture).not.toHaveBeenCalled();
        expect(h.stream.consent).not.toHaveBeenCalled();
        expect(h.indicator.show).not.toHaveBeenCalled();
    });

    it("cannot be allowed before anybody has proven the code", async () => {
        const h = harness();
        await h.session.offer();
        await h.session.allow();
        expect(h.session.mayCapture).toBe(false);
        expect(h.stream.consent).not.toHaveBeenCalled();
    });

    it("shows the indicator, then captures, on Allow", async () => {
        const h = harness();
        await asked(h);
        await h.session.allow();
        expect(h.indicator.show.mock.invocationCallOrder[0]).toBeLessThan(h.stream.capture.mock.invocationCallOrder[0]!);
        expect(h.stream.consent).toHaveBeenCalledWith("allow", "view");
        expect(h.session.mayCapture).toBe(true);
    });

    it("shares nothing when the indicator cannot be shown", async () => {
        const h = harness({ indicatorShows: false });
        await asked(h);
        await h.session.allow();
        expect(h.session.view().phase).toBe("ended");
        expect(h.stream.capture).not.toHaveBeenCalled();
        expect(h.stream.consent).not.toHaveBeenCalled();
    });

    it("counts Deny, and an unanswered prompt, as no", async () => {
        for (const answer of ["deny", "silence"]) {
            const h = harness();
            await asked(h);
            if (answer === "deny") h.session.deny();
            else await vi.advanceTimersByTimeAsync(CONSENT_MS);
            expect(h.stream.consent).toHaveBeenCalledWith("deny");
            expect(h.stream.capture).not.toHaveBeenCalled();
            expect(h.session.view().phase).toBe("ended");
        }
    });
});

describe("a helper who leaves while being looked up", () => {
    function slowLookup() {
        const h = harness();
        const answers: ((helper: { name: string; picture: null; }) => void)[] = [];
        h.api.helper.mockImplementation(() => new Promise((resolve) => void answers.push(resolve)));
        return { ...h, answers };
    }

    it("is not asked about, and the code still expires", async () => {
        const h = slowLookup();
        await h.session.offer();
        h.emit({ type: "authenticated" });
        h.emit({ type: "peer-left" });
        h.answers[0]!({ name: "Ada", picture: null });
        await vi.advanceTimersByTimeAsync(0);
        expect(h.session.view().phase).toBe("waiting");
        expect(h.deps.ask).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(600_001 + END_MS);
        expect(h.session.view().phase).toBe("ended");
    });

    it("is asked about again when they come back", async () => {
        const h = slowLookup();
        await h.session.offer();
        h.emit({ type: "authenticated" });
        h.emit({ type: "peer-left" });
        h.emit({ type: "authenticated" });
        h.answers[0]!({ name: "Gone", picture: null });
        h.answers[1]!({ name: "Ada", picture: null });
        await vi.advanceTimersByTimeAsync(0);
        expect(h.session.view()).toMatchObject({ phase: "asking", helper: { name: "Ada" } });
        expect(h.deps.ask).toHaveBeenCalledOnce();
    });
});

describe("before the indicator is up", () => {
    it("captures nothing, and a Stop in between wins", async () => {
        const h = harness();
        await asked(h);
        let drawn: (shown: boolean) => void = () => undefined;
        h.indicator.show.mockImplementationOnce(() => new Promise<boolean>((resolve) => (drawn = resolve)));
        const allowing = h.session.allow();
        expect(h.session.mayCapture).toBe(false);
        expect(h.stream.consent).not.toHaveBeenCalled();
        h.session.stop();
        drawn(true);
        await allowing;
        expect(h.stream.capture).not.toHaveBeenCalled();
        expect(h.session.view().phase).toBe("ended");
    });
});

describe("while sharing", () => {
    async function sharing() {
        const h = harness();
        await asked(h);
        await h.session.allow();
        return h;
    }

    it("pauses and resumes", async () => {
        const h = await sharing();
        h.session.pause(true);
        expect(h.session.view().phase).toBe("paused");
        expect(h.stream.pause).toHaveBeenLastCalledWith(true);
        h.session.pause(false);
        expect(h.session.view().phase).toBe("sharing");
    });

    it.each([
        ["Stop", (h: Awaited<ReturnType<typeof sharing>>) => h.session.stop()],
        ["the indicator going away", (h: Awaited<ReturnType<typeof sharing>>) => h.loseIndicator()],
        ["the peer leaving", (h: Awaited<ReturnType<typeof sharing>>) => h.emit({ type: "peer-left" })],
        ["the server ending it", (h: Awaited<ReturnType<typeof sharing>>) => h.emit({ type: "closed", reason: "revoked" })],
        ["capture failing", (h: Awaited<ReturnType<typeof sharing>>) => h.emit({ type: "capture-failed" })]
    ])("ends on %s: no indicator, no capture, the server told", async (_name, end) => {
        const h = await sharing();
        end(h);
        await vi.advanceTimersByTimeAsync(END_MS);
        expect(h.session.view().phase).toBe("ended");
        expect(h.session.mayCapture).toBe(false);
        expect(h.indicator.hide).toHaveBeenCalled();
        expect(h.stream.stop).toHaveBeenCalled();
        expect(h.api.end).toHaveBeenCalledWith(ID);
    });
});

describe("links", () => {
    it("reads codes and links for this Polaris only", () => {
        expect(readHelpInput("polaris://help/polaris.example/123456789", ORIGIN)).toMatchObject({ kind: "code" });
        expect(readHelpInput("https://polaris.example/h/123456789", ORIGIN)).toMatchObject({ kind: "code" });
        // Another Polaris is followed over https, and its address is the one shown.
        expect(readHelpInput("polaris://help/other.example/123456789", ORIGIN)).toMatchObject({ origin: "https://other.example" });
        expect(readHelpInput("https://other.example/h?i=x.y#123456789", null)).toMatchObject({ origin: "https://other.example", code: { rendezvous: "1234", secret: "56789" } });
        expect(readHelpInput(`https://other.example/h?i=${INVITE}#123456789`, null)).toMatchObject({ invite: INVITE });
        expect(readHelpInput(`polaris://help/other.example/123456789?i=${INVITE}`, null)).toMatchObject({ invite: INVITE });
        expect(readHelpInput("polaris://help/other.example/123456789?i=x", null)).toMatchObject({ invite: null });
        expect(readHelpInput("http://other.example/h#123456789", ORIGIN)).toBeNull();
        expect(readHelpInput("https://user@other.example/h#123456789", ORIGIN)).toBeNull();
        expect(readHelpInput("javascript:alert(1)", ORIGIN)).toBeNull();
        expect(helpLinkIn(["app", "polaris://help/polaris.example/123456789"])).toBeTruthy();
        expect(helpLinkIn(["polaris://open?server=x"])).toBeNull();
    });
});

describe("the server", () => {
    const answering = (status: number, body: unknown) => vi.fn(async () => new Response(JSON.stringify(body), { status }));

    it("sends the window's sign-in and the header a web page cannot forge", async () => {
        const fetch = answering(200, { ended: true });
        await createSupportApi(ORIGIN, fetch).end(ID);
        const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
        expect(url).toBe(`${ORIGIN}/api/apps/remote-desktops/support`);
        expect(init.credentials).toBe("include");
        expect((init.headers as Record<string, string>)["x-polaris-support"]).toBe("2");
    });

    it("turns refusals into sentences", async () => {
        await expect(createSupportApi(ORIGIN, answering(409, { error: "Remote support is off." })).code()).rejects.toThrow("Remote support is off.");
        await expect(createSupportApi(ORIGIN, answering(401, {})).code()).rejects.toThrow("Sign in");
        await expect(createSupportApi(ORIGIN, answering(404, "Not found")).code()).rejects.toThrow("update Polaris");
    });

    it("says to update a Polaris that does not know this version yet, never its machine word", async () => {
        const refused = await createSupportApi(ORIGIN, answering(403, { error: "forbidden" })).redeem("1234").catch((caught: unknown) => caught);
        expect((refused as Error).message).toContain("update Polaris");
        expect(refused).not.toHaveProperty("guestMay");
    });

    it("sends the link's invite as a guest, and never with an account", async () => {
        const sent = async (create: typeof createSupportApi) => {
            const fetch = answering(409, { error: "x" });
            await create(ORIGIN, fetch).redeem("1234", INVITE).catch(() => undefined);
            return JSON.parse(String((fetch.mock.calls[0] as unknown as [string, RequestInit])[1].body)) as object;
        };
        expect(await sent(createGuestSupportApi)).toEqual({ op: "redeem", rendezvous: "1234", invite: INVITE });
        expect(await sent(createSupportApi)).toEqual({ op: "redeem", rendezvous: "1234" });
    });
});

describe("with no account, and control", () => {
    it("takes a helper's link with no Polaris set up, as a guest", async () => {
        const h = harness({ server: null });
        const asked: [string, boolean][] = [];
        (h.deps as { api: SupportDeps["api"]; }).api = (origin, guest) => {
            asked.push([origin, guest]);
            return h.api;
        };
        await h.session.enter("https://other.example/h#123456789");
        expect(asked).toEqual([["https://other.example", true]]);
        expect(h.stream.start).toHaveBeenCalled();
    });

    it("asks again as a guest when nobody is signed in here", async () => {
        const h = harness();
        h.api.redeem.mockRejectedValueOnce(Object.assign(new Error("Sign in"), { name: "SupportRefusal", guestMay: true }));
        await h.session.enter("123456789");
        expect(h.api.redeem).toHaveBeenCalledTimes(2);
        expect(h.session.view().phase).toBe("waiting");
    });

    it("asks again as a guest when the account here has no Remote desktops, but only to be helped", async () => {
        const h = harness();
        const guests: boolean[] = [];
        const account = createSupportApi(ORIGIN, async () => new Response(JSON.stringify({ error: "Not yours." }), { status: 403 }));
        (h.deps as { api: SupportDeps["api"]; }).api = (_origin, guest) => {
            guests.push(guest);
            return guest ? h.api : account;
        };
        await h.session.offer();
        expect(h.session.view()).toMatchObject({ phase: "ended", message: "Not yours." });
        expect(guests).toEqual([false]);
        await h.session.enter("123456789");
        expect(guests).toEqual([false, false, true]);
        expect(h.session.view().phase).toBe("waiting");
    });

    it("types only after control was allowed, and lets go on pause and stop", async () => {
        const h = harness();
        await asked(h);
        h.emit({ type: "input", events: [] });
        expect(h.input.apply).not.toHaveBeenCalled();
        await h.session.allow("control");
        expect(h.stream.consent).toHaveBeenCalledWith("allow", "control");
        h.emit({ type: "input", events: [1] });
        expect(h.input.apply).toHaveBeenCalledWith([1]);
        h.session.pause(true);
        expect(h.input.release).toHaveBeenCalled();
        h.emit({ type: "input", events: [2] });
        expect(h.input.apply).toHaveBeenCalledTimes(1);
        h.session.stop();
        expect(h.input.stop).toHaveBeenCalled();
    });

    it("never types when only viewing was allowed", async () => {
        const h = harness();
        await asked(h);
        await h.session.allow("view");
        h.emit({ type: "input", events: [1] });
        expect(h.input.start).not.toHaveBeenCalled();
        expect(h.input.apply).not.toHaveBeenCalled();
    });
});

describe("a link on another address of the same Polaris", () => {
    const local = "https://10.0.0.5";
    const link = `${ORIGIN}/h?i=${INVITE}#123456789`;

    it("is taken on the address in use", () => {
        expect(readHelpInput(link, local, [ORIGIN, local])).toMatchObject({ origin: local });
        expect(readHelpInput(link, local)).toMatchObject({ origin: ORIGIN });
    });
});

describe("sending the shown code", () => {
    it("opens the dashboard with the digits after the hash, only while waiting", async () => {
        const h = harness();
        expect(h.session.sendPath()).toBeNull();
        await h.session.offer();
        const digits = h.session.view().code!.replace(/ /g, "");
        expect(h.session.sendPath()).toMatch(new RegExp(`^/remote-desktops/help\\?send=[^#]+#${digits}$`));
        h.session.stop();
        expect(h.session.sendPath()).toBeNull();
    });
});

describe("an unattended connection", () => {
    const call = () => ({
        origin: ORIGIN,
        sessionId: ID,
        viewerName: "Ada",
        ticket: { token: "t", path: "/api/deploy/ws/support" },
        binding: ORIGIN,
        accessKey: "ABCDEFGH2345",
        end: vi.fn(async () => undefined),
        done: vi.fn()
    });

    it("shares with the indicator up once the key is proved, with nobody pressing Allow", async () => {
        const h = harness();
        await h.session.attend(call());
        expect(h.indicator.show).not.toHaveBeenCalled();
        h.emit({ type: "authenticated" });
        await vi.advanceTimersByTimeAsync(0);
        expect(h.indicator.show).toHaveBeenCalled();
        expect(h.stream.consent).toHaveBeenCalledWith("allow", "control");
        expect(h.deps.ask).not.toHaveBeenCalled();
    });

    it("reports one that ended without the key", async () => {
        const h = harness();
        const made = call();
        await h.session.attend(made);
        h.emit({ type: "closed", reason: "confirm_failed" });
        expect(made.done).toHaveBeenCalledWith(false);
        expect(h.stream.consent).not.toHaveBeenCalled();
    });
});
