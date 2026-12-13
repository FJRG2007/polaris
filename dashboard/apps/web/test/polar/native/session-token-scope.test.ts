// @vitest-environment node
/**
 * The token a native session runs on: minted with the session, kept only as
 * its hash, good for that session's own routes and - only while the session
 * runs on the native engine - for the compatible API as the person who
 * started it, and worthless the moment the session ends.
 */

import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { hashToken } from "@polaris/core/tokens";

interface Row {
    id: string;
    state: string;
    cli: string;
    startedById: string | null;
    taskId: string | null;
    tokenHash: string | null;
}

const rows = vi.hoisted(() => new Map<string, Row>());

vi.mock("@polaris/db", () => ({
    prisma: {
        agentSession: {
            findUnique: async ({ where }: { where: { tokenHash?: string; id?: string } }) => {
                for (const row of rows.values()) {
                    if (where.tokenHash !== undefined && row.tokenHash === where.tokenHash)
                        return { ...row, repoId: null };
                    if (where.id !== undefined && row.id === where.id)
                        return { ...row, repoId: null };
                }
                return null;
            },
            create: async ({ data }: { data: Row }) => {
                rows.set(data.id, { ...data, taskId: null });
                return { ...data, repo: null, host: null, createdAt: new Date() };
            },
            update: async ({ where, data }: { where: { id: string }; data: Partial<Row> }) => {
                const row = rows.get(where.id)!;
                rows.set(where.id, { ...row, ...data });
                return row;
            }
        }
    },
    Prisma: {}
}));
vi.mock("@/lib/api-key-auth", () => ({ authenticateApiKey: async () => null }));
vi.mock("@/lib/polar/access", () => ({ polarAccessFor: async () => ({ use: true }) }));
vi.mock("@/lib/polar/gateway/profiles", () => ({
    profileForKey: async () => null,
    bindingForKey: async () => ({ profile: null, orgId: null }),
    stillOnRoster: async () => true,
    verifyUrlToken: async () => null
}));
vi.mock("@/lib/polar/user-hooks/store", () => ({ hookSourcesFor: async () => [] }));

const service = await import("@/lib/agents/session-service");
const { compatCaller } = await import("@/lib/polar/compat/auth");
const { isCompatError } = await import("@/lib/polar/compat/errors");
const hooksRoute = await import("@/app/api/agents/sessions/[id]/hooks/route");

/** A session as `createSession` leaves it, with its one-time token. */
function minted(id: string, cli: string, token: string, startedById: string | null = "u1"): string {
    rows.set(id, {
        id,
        state: "working",
        cli,
        startedById,
        taskId: null,
        tokenHash: hashToken(token)
    });
    return token;
}

const bearer = (token: string) =>
    new Request("https://polaris.example/api/v1/chat/completions", {
        headers: { authorization: `Bearer ${token}` }
    });

function hooksOf(sessionId: string, token: string) {
    return hooksRoute.GET(
        new Request(`https://polaris.example/api/agents/sessions/${sessionId}/hooks`, {
            headers: { authorization: `Bearer ${token}` }
        }),
        { params: Promise.resolve({ id: sessionId }) }
    );
}

beforeEach(() => rows.clear());

describe("a native session's token", () => {
    it("is never stored as itself", async () => {
        const token = minted("s1", "polaris-native", "native-token-0123456789");
        expect([...rows.values()].some((row) => row.tokenHash === token)).toBe(false);
        expect(await service.nativeSessionForToken(token)).toEqual({ id: "s1", userId: "u1" });
    });

    it("calls models through the compatible API as the person who started the session", async () => {
        const token = minted("s1", "polaris-native", "native-token-0123456789");
        const caller = await compatCaller(bearer(token));
        expect(isCompatError(caller)).toBe(false);
        expect(caller).toMatchObject({ userId: "u1", keyId: null, sessionId: "s1", profile: null });
    });

    it("cannot call models from a session running a CLI", async () => {
        const token = minted("s2", "opencode", "cli-token-0123456789");
        const caller = await compatCaller(bearer(token));
        expect(isCompatError(caller) && caller.type).toBe("authentication_error");
    });

    it("is revoked when the session ends", async () => {
        const token = minted("s1", "polaris-native", "native-token-0123456789");
        await service.finishSession("s1", "stopped");
        expect(rows.get("s1")?.tokenHash).toBeNull();
        expect(await service.nativeSessionForToken(token)).toBeNull();
        expect(await service.sessionForToken(token)).toBeNull();
        const caller = await compatCaller(bearer(token));
        expect(isCompatError(caller)).toBe(true);
        expect((await hooksOf("s1", token)).status).toBe(401);
    });

    it("opens its own session's routes and no other session's", async () => {
        const mine = minted("s1", "polaris-native", "native-token-0123456789");
        minted("s2", "polaris-native", "other-token-0123456789", "u2");
        expect((await hooksOf("s1", mine)).status).toBe(200);
        expect((await hooksOf("s2", mine)).status).toBe(401);
        expect((await hooksOf("s1", "")).status).toBe(401);
    });

    it("is read as a model credential only by the compatible API", () => {
        const src = join(process.cwd(), "src");
        const readers: string[] = [];
        const walk = (dir: string) => {
            for (const name of readdirSync(dir)) {
                const path = join(dir, name);
                if (statSync(path).isDirectory()) walk(path);
                else if (
                    /\.tsx?$/.test(name) &&
                    readFileSync(path, "utf8").includes("nativeSessionForToken(")
                )
                    readers.push(relative(src, path).split(sep).join("/"));
            }
        };
        walk(src);
        expect(readers.sort()).toEqual([
            "lib/agents/session-service.ts",
            "lib/polar/compat/auth.ts"
        ]);
    });
});
