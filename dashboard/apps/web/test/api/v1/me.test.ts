/**
 * GET /api/v1/me and /api/v1/me/avatar, as Polaris Terminal calls them with a
 * key: no key is a 401, the photo served is always the key's own account's
 * (whatever the caller asks for), an account without one is a 204 so the client
 * draws initials, and /me names the running build only when it carries one.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** Each bearer key acts as one account; anything else is refused. */
const keys: Record<string, string> = { plr_ada: "user-ada", plr_bob: "user-bob" };

vi.mock("@/lib/api-key-auth", () => ({
    requireApiKey: async (request: Request) => {
        const token = (request.headers.get("authorization") ?? "").replace(/^Bearer /, "");
        const userId = keys[token];
        if (!userId) return Response.json({ error: "errors.unauthorized" }, { status: 401 });
        return { userId, keyId: `key-${userId}`, scopes: [] };
    }
}));
vi.mock("@/lib/api-usage/recorder", () => ({ withKeyUsage: (handler: unknown) => handler }));
vi.mock("@/lib/i18n/reader-words", () => ({ readerWords: async () => (key: string) => key }));

const photo = new Uint8Array([0x89, 0x50, 0x4e, 0x47]);
const resolveAvatar = vi.fn(async (userId: string) =>
    userId === "user-ada"
        ? { picture: { etag: '"ada-1"', mime: "image/png", load: async () => photo }, certain: true }
        : { picture: null, certain: true }
);
vi.mock("@/lib/avatar-service", () => ({ resolveAvatar: (userId: string) => resolveAvatar(userId) }));

const findUnique = vi.fn(async ({ where }: { where: { id: string } }) =>
    where.id === "user-ada"
        ? { id: "user-ada", name: "Ada Lovelace", firstName: null, lastName: null, secondLastName: null, email: "ada@example.com", username: "ada" }
        : null
);
vi.mock("@polaris/db", () => ({ prisma: { user: { findUnique: (args: { where: { id: string } }) => findUnique(args) } } }));

const avatar = (await import("@/app/api/v1/me/avatar/route")).GET as (request: Request) => Promise<Response>;
const me = (await import("@/app/api/v1/me/route")).GET as (request: Request) => Promise<Response>;

function call(path: string, key?: string, headers: Record<string, string> = {}): Request {
    return new Request(`http://polaris.test${path}?userId=user-bob`, {
        headers: { ...headers, ...(key ? { authorization: `Bearer ${key}` } : {}) }
    });
}

beforeEach(() => {
    resolveAvatar.mockClear();
    findUnique.mockClear();
});

afterEach(() => {
    vi.unstubAllEnvs();
});

describe("GET /api/v1/me/avatar", () => {
    it("refuses a request without a valid key, before reading any photo", async () => {
        expect((await avatar(call("/api/v1/me/avatar"))).status).toBe(401);
        expect((await avatar(call("/api/v1/me/avatar", "plr_forged"))).status).toBe(401);
        expect(resolveAvatar).not.toHaveBeenCalled();
    });

    it("serves the key's own account's photo, whatever else the request names", async () => {
        const response = await avatar(call("/api/v1/me/avatar", "plr_ada", { accept: "image/png" }));
        expect(response.status).toBe(200);
        expect(resolveAvatar).toHaveBeenCalledExactlyOnceWith("user-ada");
        expect(response.headers.get("content-type")).toBe("image/png");
        expect(response.headers.get("x-content-type-options")).toBe("nosniff");
        expect(response.headers.get("etag")).toBe('"ada-1"');
        expect(new Uint8Array(await response.arrayBuffer())).toEqual(photo);
    });

    it("answers 204 for an account without a photo, so the client draws initials", async () => {
        const response = await avatar(call("/api/v1/me/avatar", "plr_bob"));
        expect(response.status).toBe(204);
        expect(resolveAvatar).toHaveBeenCalledExactlyOnceWith("user-bob");
        expect(await response.text()).toBe("");
    });

    it("answers 304 when the client already holds this photo", async () => {
        const response = await avatar(call("/api/v1/me/avatar", "plr_ada", { "if-none-match": '"ada-1"' }));
        expect(response.status).toBe(304);
    });
});

describe("GET /api/v1/me", () => {
    it("refuses a request without a valid key", async () => {
        expect((await me(call("/api/v1/me"))).status).toBe(401);
        expect(findUnique).not.toHaveBeenCalled();
    });

    it("names the account, the key and the running build", async () => {
        vi.stubEnv("POLARIS_BUILD_SHA", "95655e5d9c0123456789");
        const body = await (await me(call("/api/v1/me", "plr_ada"))).json();
        expect(body.user).toMatchObject({ id: "user-ada", email: "ada@example.com" });
        expect(body.key).toEqual({ id: "key-user-ada", scopes: [] });
        expect(body.instance).toEqual({ version: "95655e5" });
    });

    it("reports no version for a build without a stamp", async () => {
        vi.stubEnv("POLARIS_BUILD_SHA", " ");
        const body = await (await me(call("/api/v1/me", "plr_ada"))).json();
        expect(body.instance).toEqual({ version: null });
    });
});
