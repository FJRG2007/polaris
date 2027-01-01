/**
 * Who a repository off GitHub is read and cloned as, and who may be lent it.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    links: {} as Record<string, { id: string; provider: string; method: string; label: string }[]>,
    credentials: {} as Record<string, { token?: string; instance?: string }>,
    admins: new Set<string>(),
    /** "token path" pairs the server lets in; "- path" is anybody. */
    visible: new Set<string>(),
    refusedTokens: new Set<string>(),
    noted: [] as unknown[]
}));

vi.mock("@polaris/db", () => ({
    prisma: {
        user: {
            findUnique: async ({ where }: { where: { id: string } }) => ({
                isAdmin: state.admins.has(where.id)
            })
        }
    }
}));
vi.mock("@/lib/connections/store", () => ({
    listConnections: async (userId: string, provider: string) =>
        (state.links[userId] ?? []).filter((link) => link.provider === provider),
    readCredential: async (id: string) => state.credentials[id] ?? null
}));
vi.mock("@/lib/connections/health", () => ({
    noteConnectionRefused: async (...args: unknown[]) => void state.noted.push(args)
}));
vi.mock("@/lib/forges/client", () => {
    class ForgeError extends Error {
        constructor(
            message: string,
            public readonly status: number | null
        ) {
            super(message);
        }
    }
    return {
        ForgeError,
        listRepos: vi.fn(),
        searchRepos: vi.fn(),
        readRepo: async (forge: { token: string | null }, path: string) => {
            if (forge.token && state.refusedTokens.has(forge.token)) throw new ForgeError("no", 401);
            return state.visible.has(`${forge.token ?? "-"} ${path}`) ? { fullName: path } : null;
        }
    };
});

const access = await import("@/lib/forges/access");
const SELF = "https://git.example.com";

function link(userId: string, id: string, provider: string, label: string, instance?: string) {
    (state.links[userId] ??= []).push({ id, provider, method: "token", label });
    state.credentials[id] = { token: `token-${id}`, ...(instance ? { instance } : {}) };
}

beforeEach(() => {
    state.links = {};
    state.credentials = {};
    state.admins.clear();
    state.visible.clear();
    state.refusedTokens.clear();
    state.noted = [];
});

describe("which account a repository is read as", () => {
    it("sends each token only to its own server", async () => {
        link("u", "a", "gitlab", "ada");
        link("u", "b", "gitlab", "ada@git.example.com", SELF);
        const com = await access.forgeRepository("u", "https://gitlab.com/g/app");
        const own = await access.forgeRepository("u", `${SELF}/g/app.git`);
        expect(com?.forge).toMatchObject({ base: "https://gitlab.com", token: "token-a" });
        expect(own?.forge).toMatchObject({ base: SELF, token: "token-b" });
        expect(await access.forgeRepository("u", "https://elsewhere.example/g/app")).toBeNull();
        expect(await access.forgeRepository("u", "git@gitlab.com:g/app.git")).toBeNull();
    });

    it("prefers the account the repository belongs to", async () => {
        link("u", "a", "gitea", "work@git.example.com", SELF);
        link("u", "b", "gitea", "ada@git.example.com", SELF);
        expect((await access.forgeRepository("u", `${SELF}/ada/app`))?.login).toBe("ada");
        expect((await access.forgeRepository("u", `${SELF}/team/app`))?.login).toBe("work");
    });

    it("reads a public server as nobody with no account", async () => {
        const found = await access.forgeRepository("u", "https://codeberg.org/ada/app");
        expect(found).toMatchObject({ login: null, forge: { token: null, allowPrivate: false } });
        expect(found && access.forgeCloneIdentity(found)).toBeNull();
    });

    it("reaches a private network only for an administrator, asked each time", async () => {
        link("u", "a", "gitea", "ada@gitea.local", "http://gitea.local:3000");
        const url = "http://gitea.local:3000/ada/app";
        expect((await access.forgeRepository("u", url))?.forge.allowPrivate).toBe(false);
        state.admins.add("u");
        expect((await access.forgeRepository("u", url))?.forge.allowPrivate).toBe(true);
    });

    it("clones as the account, in the form each server takes", async () => {
        link("u", "a", "gitea", "ada@git.example.com", SELF);
        link("u", "b", "gitlab", "ada");
        const said = async (url: string) => {
            const found = await access.forgeRepository("u", url);
            const header = found ? access.forgeCloneIdentity(found)?.header : undefined;
            return Buffer.from(header?.split("Basic ")[1] ?? "", "base64").toString();
        };
        expect(await said(`${SELF}/ada/app`)).toBe("ada:token-a");
        expect(await said("https://gitlab.com/g/app")).toBe("oauth2:token-b");
        link("u", "c", "bitbucket", "ada@bitbucket.org", "https://bitbucket.org");
        expect(await said("https://bitbucket.org/acme/app.git")).toBe("x-token-auth:token-c");
    });
});

describe("a repository somebody points a service at", () => {
    const url = `${SELF}/team/secret`;

    it("is not lent to a person who cannot see it", async () => {
        link("owner", "o", "gitea", "own@git.example.com", SELF);
        state.visible.add("token-o team/secret");
        const chooser = { id: "u", isAdmin: false };
        expect(await access.forgeRepoChoiceRefusal(chooser, "owner", url)).toContain("team/secret");
        link("u", "m", "gitea", "me@git.example.com", SELF);
        expect(await access.forgeRepoChoiceRefusal(chooser, "owner", url)).not.toBeNull();
        state.visible.add("token-m team/secret");
        expect(await access.forgeRepoChoiceRefusal(chooser, "owner", url)).toBeNull();
    });

    it("is free to choose when it is public, or the owner's own", async () => {
        link("owner", "o", "gitea", "own@git.example.com", SELF);
        const refusal = (id: string) =>
            access.forgeRepoChoiceRefusal({ id, isAdmin: false }, "owner", url);
        expect(await refusal("owner")).toBeNull();
        state.visible.add("- team/secret");
        expect(await refusal("u")).toBeNull();
    });
});

describe("whether a deploy reaches its source", () => {
    const url = `${SELF}/team/app`;

    it("says which account stopped working, and tells its owner", async () => {
        link("u", "a", "gitea", "ada@git.example.com", SELF);
        state.refusedTokens.add("token-a");
        expect(await access.forgeRepoReach("u", url)).toMatch(/ada on git\.example\.com has stopped/);
        expect(state.noted).toEqual([["u", "gitea", "a"]]);
        // A public repository still deploys.
        state.visible.add("- team/app");
        expect(await access.forgeRepoReach("u", url)).toBeNull();
    });

    it("says when no account can see it", async () => {
        expect(await access.forgeRepoReach("u", "https://gitlab.com/g/app")).toMatch(/needs an account/);
        link("u", "a", "gitea", "ada@git.example.com", SELF);
        expect(await access.forgeRepoReach("u", url)).toMatch(/ada cannot see/);
        expect(await access.forgeRepoReach("u", "https://elsewhere.example/a/b")).toBeNull();
    });
});

it("opens a preview's pull request where it was opened", async () => {
    link("u", "a", "gitea", "ada@gitea.local", "http://gitea.local:3000");
    const at = await access.pullUrls("u", ["gitea.local:3000/ada/app"]);
    expect(at("gitea.local:3000/ada/app", 4)).toBe("http://gitea.local:3000/ada/app/pulls/4");
    expect(at("gitlab.com/g/s/app", 5)).toBe("https://gitlab.com/g/s/app/-/merge_requests/5");
    expect(at("bitbucket.org/acme/app", 8)).toBe("https://bitbucket.org/acme/app/pull-requests/8");
    expect(at("acme/web", 6)).toBe("https://github.com/acme/web/pull/6");
    expect(at("gone.example/a/b", 7)).toBeNull();
});
