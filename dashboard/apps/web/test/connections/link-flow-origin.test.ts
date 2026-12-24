/**
 * The address a connection round trip runs on.
 *
 * This is the regression it exists for: the flow built every URL from the request
 * it arrived on, and behind the bundled proxy that is the socket the Next server
 * binds rather than the name somebody typed. So Polaris sent Google a redirect URI
 * of `https://0.0.0.0:3000/api/connections/google/callback` while the Integrations
 * screen was telling the operator to register their domain, and Google refused the
 * authorization outright - a raw IP address breaks its rules whatever is
 * registered, so no amount of pasting URIs into the console fixed it. GitHub
 * refused the same trip with "the redirect_uri is not associated with this
 * application".
 *
 * One address, from `connectionFlowOrigin`, and the same one the screen displays.
 * The trip moves onto it before the state cookie is written, because that cookie
 * and the session only exist on the host the browser is on - and the provider
 * comes back to the host that was registered, not to the one it was started from.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

/** The address the operator registered, and the one the flow must use. */
const REGISTERED = "https://polaris.example.com";
/** What the request looks like on the way out of the proxy. */
const BIND = "https://0.0.0.0:3000";

const sent = { redirectUri: "", state: "" };
/** What each link was saved with. */
const saved: { provider: string; beyondLimit?: boolean }[] = [];

vi.mock("@/lib/auth", () => ({ auth: {} }));
vi.mock("@/lib/session", () => ({ requireUser: async () => ({ id: "user-1", isAdmin: true }) }));
vi.mock("@/lib/connections/proven", () => ({ markConnectionProven: async () => undefined }));
vi.mock("@/lib/request-context", () => ({ clientIp: async () => "203.0.113.7" }));
vi.mock("@/lib/rate-limit-service", () => ({ rateLimit: async () => ({ ok: true }) }));
vi.mock("@polaris/auth", () => ({
    signInWithConnection: async () => ({ challenged: false, cookies: [] })
}));

// The real one is covered in domains/browser-origin; here it only has to answer
// where the browser is, which is what decides whether the trip has to move.
vi.mock("@/lib/domain-service", () => ({
    requestOrigin: (request: Request) => `https://${request.headers.get("host") ?? "0.0.0.0:3000"}`,
    // A link is only started when a provider has somewhere to return somebody
    // to, so this has to answer for the trips below to happen at all.
    publicAppUrl: async () => REGISTERED
}));

vi.mock("@/lib/connections/store", () => ({
    ConnectionClaimedError: class extends Error {},
    ConnectionLimitError: class extends Error {},
    connectionSignInAllowed: async () => true,
    saveConnection: async (_userId: string, input: { provider: string; beyondLimit?: boolean }) => {
        saved.push(input);
    },
    signInConnection: async () => null
}));

vi.mock("@/lib/connections/steam", () => ({
    STEAM_PROVIDER: "steam",
    readSteamPersona: async () => null,
    steamAuthorizeUrl: (returnTo: string) =>
        `https://steamcommunity.com/openid/login?return=${returnTo}`,
    verifySteamReturn: async () => null
}));

vi.mock("@/lib/connections/oauth", () => ({
    connectionFlowOrigin: async () => REGISTERED,
    connectionCallbackUrl: (provider: string, baseUrl: string) =>
        `${baseUrl}/api/connections/${provider}/callback`,
    connectionOAuthClient: async () => ({ clientId: "client-id", clientSecret: "client-secret" }),
    connectionLinkAvailable: async () => true,
    connectionSignInOffered: async () => true,
    connectionAuthorizeUrl: (
        _provider: string,
        _client: unknown,
        redirectUri: string,
        state: string
    ) => {
        sent.redirectUri = redirectUri;
        sent.state = state;
        return `https://accounts.google.com/o/oauth2/v2/auth?redirect_uri=${encodeURIComponent(redirectUri)}`;
    },
    connectionIdentity: async () => ({ accountId: "google-1" }),
    exchangeConnectionCode: async () => ({
        accountId: "google-1",
        label: "somebody@example.com",
        avatarUrl: null,
        email: null,
        scope: "",
        credential: {}
    })
}));

const { finishConnectionCallback, startConnectionLink, startConnectionSignIn } = await import(
    "../../src/lib/connections/link-flow"
);

/** A request as this route sees it: the proxy's internal address, with the name
 *  the browser used carried in the headers. */
function arriving(path: string, host: string): Request {
    return new Request(`${BIND}${path}`, { headers: { host, "x-forwarded-proto": "https" } });
}

describe("where a link is sent", () => {
    beforeEach(() => {
        sent.redirectUri = "";
        sent.state = "";
    });

    it("asks the provider to return to the registered address, never to the bind address", async () => {
        await startConnectionLink(
            arriving("/api/connections/google/link", "polaris.example.com"),
            "google"
        );

        expect(sent.redirectUri).toBe(`${REGISTERED}/api/connections/google/callback`);
    });

    it("sets the state cookie on that address, since that is where the callback lands", async () => {
        const response = await startConnectionLink(
            arriving("/api/connections/google/link", "polaris.example.com"),
            "google"
        );

        const cookie = response.headers.get("set-cookie") ?? "";
        // The registered address is https, so the cookie is host-only there
        // (`__Host-`, Secure): one the browser would drop would lose the round
        // trip, and one a sibling host could set would not be ours.
        expect(cookie).toContain("__Host-polaris_connection_state=");
        expect(cookie).toContain("Secure");
        expect(
            JSON.parse(
                decodeURIComponent(cookie.split("__Host-polaris_connection_state=")[1]!.split(";")[0]!)
            ).state
        ).toBe(sent.state);
    });

    it("moves a browser on another of this deployment's names before anything is written", async () => {
        const response = await startConnectionLink(
            arriving("/api/connections/google/link", "polaris.local"),
            "google"
        );

        expect(response.headers.get("location")).toBe(
            `${REGISTERED}/api/connections/google/link?moved=1`
        );
        expect(response.headers.get("set-cookie")).toBeNull();
        // Nothing was started, so no code exists that a half-moved trip could spend.
        expect(sent.redirectUri).toBe("");
    });

    it("carries what the trip was started for across the move", async () => {
        const response = await startConnectionLink(
            arriving("/api/connections/google/link?scope=storage", "polaris.local"),
            "google"
        );

        expect(response.headers.get("location")).toBe(
            `${REGISTERED}/api/connections/google/link?scope=storage&moved=1`
        );
    });

    it("moves once and then proceeds, since the proxy keeps showing the same address", async () => {
        // What the second pass looks like: still the internal address, because the
        // proxy does not pass the browser's host through. Comparing again would loop.
        const response = await startConnectionLink(
            arriving("/api/connections/google/link?moved=1", "0.0.0.0:3000"),
            "google"
        );

        expect(sent.redirectUri).toBe(`${REGISTERED}/api/connections/google/callback`);
        expect(response.headers.get("set-cookie")).toContain("polaris_connection_state=");
    });

    it("starts a calendar link only for the services the Calendar links, so no other escapes the per-person cap", async () => {
        const mode = (response: Response) =>
            JSON.parse(
                decodeURIComponent(
                    (response.headers.get("set-cookie") ?? "")
                        .split("__Host-polaris_connection_state=")[1]!
                        .split(";")[0]!
                )
            ).mode;
        const calendar = await startConnectionLink(
            arriving("/api/connections/google/link?scope=calendar", "polaris.example.com"),
            "google"
        );
        expect(mode(calendar)).toBe("calendar");
        const other = await startConnectionLink(
            arriving("/api/connections/github/link?scope=calendar", "polaris.example.com"),
            "github"
        );
        expect(mode(other)).toBe("link");
    });

    it("holds a link to the per-person cap when a cookie claims calendars for a service that has none", async () => {
        saved.length = 0;
        const callback = (provider: string) =>
            new Request(
                `${REGISTERED}/api/connections/${provider}/callback?code=code-1&state=state-1`,
                {
                    headers: {
                        host: "polaris.example.com",
                        cookie: `polaris_connection_state=${encodeURIComponent(JSON.stringify({ provider, mode: "calendar", state: "state-1" }))}`
                    }
                }
            );
        await finishConnectionCallback(callback("github"), "github");
        await finishConnectionCallback(callback("google"), "google");
        expect(saved.map((input) => [input.provider, input.beyondLimit])).toEqual([
            ["github", false],
            ["google", true]
        ]);
    });

    it("brings a calendar link back to the Calendar's accounts screen", async () => {
        const response = await finishConnectionCallback(
            new Request(`${REGISTERED}/api/connections/google/callback?code=code-1&state=state-1`, {
                headers: {
                    host: "polaris.example.com",
                    cookie: `polaris_connection_state=${encodeURIComponent(JSON.stringify({ provider: "google", mode: "calendar", state: "state-1" }))}`
                }
            }),
            "google"
        );
        const location = new URL(response.headers.get("location") ?? "", REGISTERED);
        expect(location.pathname).toBe("/calendar/settings/accounts");
        expect(location.searchParams.get("provider")).toBe("google");
    });

    it("sends a sign-in to the same address a link goes to, which is the one registered", async () => {
        await startConnectionSignIn(
            arriving("/api/connections/google/signin", "polaris.example.com"),
            "google"
        );

        expect(sent.redirectUri).toBe(`${REGISTERED}/api/connections/google/callback`);
    });
});

describe("the way back to the app that sent somebody to Connected accounts", () => {
    const held = (response: Response) =>
        JSON.parse(
            decodeURIComponent(
                (response.headers.get("set-cookie") ?? "")
                    .split("__Host-polaris_connection_state=")[1]!
                    .split(";")[0]!
            )
        );
    const callback = (query: string, cookie: string) =>
        new Request(`${REGISTERED}/api/connections/github/callback?${query}`, {
            headers: {
                host: "polaris.example.com",
                cookie: `polaris_connection_state=${encodeURIComponent(cookie)}`
            }
        });

    it("holds `?return=` in the state cookie and brings it back on the connections list", async () => {
        const started = await startConnectionLink(
            arriving(
                "/api/connections/github/link?return=%2Fapps%2Fservers%2Fhost-1",
                "polaris.example.com"
            ),
            "github"
        );
        const state = held(started);
        expect(state.target).toBe("/apps/servers/host-1");

        const finished = await finishConnectionCallback(
            callback(`code=code-1&state=${state.state}`, JSON.stringify(state)),
            "github"
        );
        const location = new URL(finished.headers.get("location") ?? "", REGISTERED);
        expect(location.pathname).toBe("/account/connections");
        expect(location.searchParams.get("provider")).toBe("github");
        expect(location.searchParams.get("connection")).toBe("linked");
        expect(location.searchParams.get("return")).toBe("/apps/servers/host-1");
    });

    it("keeps the way back when the trip is canceled at the provider", async () => {
        const finished = await finishConnectionCallback(
            callback(
                "error=access_denied",
                JSON.stringify({
                    provider: "github",
                    mode: "link",
                    state: "state-1",
                    target: "/apps/servers/host-1"
                })
            ),
            "github"
        );
        const location = new URL(finished.headers.get("location") ?? "", REGISTERED);
        expect(location.searchParams.get("connection")).toBe("cancelled");
        expect(location.searchParams.get("return")).toBe("/apps/servers/host-1");
    });

    it("drops a way back that would leave this deployment, at the start and on the way back", async () => {
        const started = await startConnectionLink(
            arriving(
                "/api/connections/github/link?return=https%3A%2F%2Fevil.example",
                "polaris.example.com"
            ),
            "github"
        );
        expect(held(started).target).toBeUndefined();

        const finished = await finishConnectionCallback(
            callback(
                "code=code-1&state=state-1",
                JSON.stringify({
                    provider: "github",
                    mode: "link",
                    state: "state-1",
                    target: "//evil.example"
                })
            ),
            "github"
        );
        const location = new URL(finished.headers.get("location") ?? "", REGISTERED);
        expect(location.origin).toBe(REGISTERED);
        expect(location.searchParams.get("return")).toBeNull();
    });
});
