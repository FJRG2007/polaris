/**
 * Who may ask for and give remote support, and what a code allows: the new
 * permissions reach every role that already had the app (so an updated
 * install needs nobody to edit a role), the instance switch, an administrator
 * viewing as somebody else, the rate limits, the per-account cap, and that
 * every way a code is wrong answers the same sentence.
 */

import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
    hasPermission,
    registerAppPermissions,
    retainAppPermissions,
    type AppPermissionDefinition,
    type Permission
} from "@polaris/core";

const ME = "0190b9f6-0000-7000-8000-000000000001";
const FRIEND = "0190b9f6-0000-7000-8000-000000000002";
const STRANGER = "0190b9f6-0000-7000-8000-000000000003";
const ORG = "0190b9f6-0000-7000-8000-0000000000a0";

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
    caller: null as unknown,
    use: true,
    helper: true,
    shelf: null as string | null,
    members: new Map<string, string[]>(),
    switchValue: null as string | null,
    limited: new Set<string>(),
    sessions: new Map<string, Row>(),
    codes: new Map<string, Row>(),
    audits: [] as Row[],
    ip: "203.0.113.7" as string | undefined,
    next: 10
}));

const id = (n: number) => `0190b9f6-0000-7000-8000-${String(n).padStart(12, "0")}`;

vi.mock("@polaris/app-host", () => ({
    host: {
        session: {
            sessionCan: vi.fn(async (_user: unknown, permission: string) =>
                permission === "remote-desktops.use" ? state.use : state.helper
            )
        },
        apiSession: {
            apiUser: vi.fn(async () => state.caller ?? new Response(null, { status: 401 }))
        },
        settingStore: {
            getSetting: vi.fn(async () => state.switchValue),
            setSetting: vi.fn(
                async (_key: string, value: string | null) => void (state.switchValue = value)
            )
        },
        rateLimitService: {
            rateLimit: vi.fn(async (key: string) => ({
                ok: ![...state.limited].some((prefix) => key.startsWith(prefix)),
                retryAfterMs: 0
            }))
        },
        requestContext: { clientIp: vi.fn(async () => state.ip) },
        remoteDesktopsHost: {
            mintSupportTicket: vi.fn((claims: Row) => ({
                token: `ticket:${claims.role}:${claims.uid}`,
                path: "/api/deploy/ws/support",
                expiresAt: 1
            })),
            hashSupportRendezvous: vi.fn(async (rendezvous: string) => `hash:${rendezvous}`)
        },
        auditService: { recordAudit: vi.fn(async (event: Row) => void state.audits.push(event)) },
        workspaceScope: {
            currentShelf: vi.fn(async () => ({ orgId: state.shelf })),
            orgAccess: vi.fn(async (_user: unknown, orgId: string) =>
                state.members.has(orgId) ? { permissions: state.members.get(orgId) } : null
            )
        },
        i18nRequest: { getLocale: vi.fn(async () => "en-US"), getClient: vi.fn(async () => null) }
    }
}));

function matches(row: Row, where: Row): boolean {
    for (const [key, value] of Object.entries(where)) {
        if (key === "OR") {
            if (!(value as Row[]).some((part) => matches(row, part))) return false;
            continue;
        }
        if (key === "AND") {
            if (!(value as Row[]).every((part) => matches(row, part))) return false;
            continue;
        }
        if (key === "code") {
            const related =
                [...state.codes.values()].find((code) => code.sessionId === row.id) ?? null;
            const is = (value as { is: Row | null }).is;
            if (is === null ? related !== null : !related || !matches(related, is)) return false;
            continue;
        }
        if (value && typeof value === "object" && !(value instanceof Date)) {
            const filter = value as Row;
            const field = row[key] as number | Date | null | undefined;
            if ("lt" in filter && !((field as number) < (filter.lt as number))) return false;
            if ("lte" in filter && !((field as Date) <= (filter.lte as Date))) return false;
            if ("gt" in filter && !((field as Date) > (filter.gt as Date))) return false;
            if ("not" in filter && (field ?? null) === filter.not) return false;
            continue;
        }
        if ((row[key] ?? null) !== value) return false;
    }
    return true;
}

vi.mock("@polaris/db", () => ({
    prisma: {
        supportSession: {
            count: vi.fn(
                async ({ where }: { where: Row }) =>
                    [...state.sessions.values()].filter((row) => matches(row, where)).length
            ),
            create: vi.fn(async ({ data }: { data: Row & { code: { create: Row } } }) => {
                const { code, ...rest } = data;
                if (
                    [...state.codes.values()].some(
                        (row) => row.rendezvousHash === code.create.rendezvousHash
                    )
                )
                    throw Object.assign(new Error("unique"), { code: "P2002" });
                const row = { id: id(state.next++), endedAt: null, createdAt: new Date(), ...rest };
                state.sessions.set(row.id, row);
                const codeRow = {
                    id: id(state.next++),
                    sessionId: row.id,
                    attempts: 0,
                    consumedAt: null,
                    revokedAt: null,
                    ...code.create
                };
                state.codes.set(codeRow.id, codeRow);
                return { id: row.id };
            }),
            findUnique: vi.fn(
                async ({ where }: { where: { id: string } }) => state.sessions.get(where.id) ?? null
            ),
            updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
                let count = 0;
                for (const row of state.sessions.values())
                    if (matches(row, where)) (Object.assign(row, data), (count += 1));
                return { count };
            })
        },
        supportCode: {
            deleteMany: vi.fn(async ({ where }: { where: Row }) => {
                for (const [key, row] of state.codes)
                    if (matches(row, where)) state.codes.delete(key);
            }),
            findUnique: vi.fn(
                async ({ where }: { where: { rendezvousHash: string } }) =>
                    [...state.codes.values()].find(
                        (row) => row.rendezvousHash === where.rendezvousHash
                    ) ?? null
            ),
            updateMany: vi.fn(async ({ where, data }: { where: Row; data: Row }) => {
                let count = 0;
                for (const row of state.codes.values()) {
                    if (!matches(row, where)) continue;
                    const increment = (data.attempts as { increment?: number } | undefined)
                        ?.increment;
                    Object.assign(
                        row,
                        increment ? { attempts: (row.attempts as number) + increment } : data
                    );
                    count += 1;
                }
                return { count };
            })
        },
        user: {
            findUnique: vi.fn(async ({ where }: { where: { id: string } }) => ({
                name: where.id === ME ? "Me" : "Friend"
            }))
        }
    }
}));

import { host } from "@polaris/app-host";
import * as support from "@polaris-app/remote-desktops/src/lib/support";
import { POST } from "@polaris-app/remote-desktops/src/routes/api/apps/remote-desktops/support/route";
import { RemoteRefusal } from "@polaris-app/remote-desktops/src/lib/outcome";
import { SUPPORT_LIMITS, SUPPORT_SWITCH_KEY } from "@polaris-app/remote-desktops/src/model/support";
import { readAppPackage } from "../../../../scripts/app-package.mjs";

type User = Parameters<typeof support.createSupportCode>[0];
const user = (who: string, extra: Partial<User> = {}): User =>
    ({
        id: who,
        email: `${who}@example.test`,
        name: who,
        isAdmin: false,
        sessionId: "s",
        ...extra
    }) as User;

async function refusal(work: Promise<unknown>): Promise<string> {
    try {
        await work;
    } catch (caught) {
        if (caught instanceof RemoteRefusal) return caught.key;
        throw caught;
    }
    throw new Error("expected a refusal");
}

beforeEach(() => {
    state.caller = null;
    state.use = true;
    state.helper = true;
    state.shelf = null;
    state.members.clear();
    state.switchValue = null;
    state.limited.clear();
    state.sessions.clear();
    state.codes.clear();
    state.audits.length = 0;
    state.ip = "203.0.113.7";
});

describe("the new permissions in the manifest", () => {
    interface ManifestDefinition extends Omit<AppPermissionDefinition, "label" | "hint"> {
        readonly label: Record<string, string>;
    }
    const manifest = readAppPackage(
        new URL("../../../remote-desktops/package.json", import.meta.url)
    ) as { polaris: { catalog: { permissions: string[]; permissionDefs: ManifestDefinition[] } } };
    const definitions: AppPermissionDefinition[] = manifest.polaris.catalog.permissionDefs.map(
        (definition) => ({
            ...definition,
            label: definition.label["en-US"] ?? definition.key,
            hint: undefined
        })
    );
    registerAppPermissions("remote-desktops", "remote-desktops", definitions);
    afterAll(() => retainAppPermissions([]));
    const can = (granted: string[], required: string) =>
        hasPermission(granted as Permission[], required as Permission);

    it("reaches every role that already used or managed the app, and no other", () => {
        for (const key of ["remote-desktops.help", "remote-desktops.devices"]) {
            expect(manifest.polaris.catalog.permissions).toContain(key);
            expect(can(["remote-desktops.use"], key), key).toBe(true);
            expect(can(["remote-desktops.manage"], key), key).toBe(true);
            expect(can(["drive.use"], key), key).toBe(false);
        }
        // A finer grant does not reach back up to the app's broader ones.
        expect(can(["remote-desktops.help"], "remote-desktops.manage")).toBe(false);
        expect(can(["remote-desktops.help"], "remote-desktops.devices")).toBe(false);
    });
});

describe("issuing a code", () => {
    it("gives the helped computer a code and its ticket, audited", async () => {
        const issued = await support.createSupportCode(user(ME), { role: "host", mode: "view" });
        expect(issued.rendezvous).toMatch(/^\d{4}$/);
        expect(issued.ticket.token).toBe(`ticket:host:${ME}`);
        expect(state.sessions.get(issued.sessionId)).toMatchObject({
            hostUserId: ME,
            helperId: null,
            orgId: null
        });
        const code = [...state.codes.values()][0]!;
        expect(code.rendezvousHash).toBe(`hash:${issued.rendezvous}`);
        expect((code.expiresAt as Date).getTime() - Date.now()).toBeLessThanOrEqual(
            SUPPORT_LIMITS.codeTtlMs
        );
        expect(state.audits[0]).toMatchObject({
            action: "remote-desktops.support.code",
            actorId: ME
        });
    });

    it("needs the help permission to show a code as the helper", async () => {
        state.helper = false;
        expect(
            await refusal(support.createSupportCode(user(ME), { role: "viewer", mode: "control" }))
        ).toBe("support.errors.notHelper");
        expect(
            await support.createSupportCode(user(ME), { role: "host", mode: "view" })
        ).toBeTruthy();
    });

    it("keeps the session on the organization the helper has open, and refuses one they left", async () => {
        state.shelf = ORG;
        state.members.set(ORG, ["remote-desktops.connect"]);
        const issued = await support.createSupportCode(user(ME), { role: "viewer", mode: "view" });
        expect(state.sessions.get(issued.sessionId)).toMatchObject({ orgId: ORG, helperId: ME });
        state.members.clear();
        expect(
            await refusal(support.createSupportCode(user(ME), { role: "viewer", mode: "view" }))
        ).toBe("errors.notMember");
    });

    it("is refused while the switch is off, while viewing as somebody else, and over the limits", async () => {
        state.switchValue = "off";
        expect(
            await refusal(support.createSupportCode(user(ME), { role: "host", mode: "view" }))
        ).toBe("support.errors.off");
        state.switchValue = null;
        const admin = user(ME, { isAdmin: true, viewingAs: { id: "x" } as never });
        expect(
            await refusal(support.createSupportCode(admin, { role: "host", mode: "view" }))
        ).toBe("support.errors.viewingAs");
        state.limited.add("remote-support.code:");
        expect(
            await refusal(support.createSupportCode(user(ME), { role: "host", mode: "view" }))
        ).toBe("support.errors.slowDown");
        state.limited.clear();
        for (let index = 0; index < SUPPORT_LIMITS.liveSessionsPerAccount; index++)
            await support.createSupportCode(user(ME), { role: "host", mode: "view" });
        expect(
            await refusal(support.createSupportCode(user(ME), { role: "host", mode: "view" }))
        ).toBe("support.errors.busy");
    });

    it("does not count sessions whose code died unredeemed against the cap", async () => {
        for (let index = 0; index < SUPPORT_LIMITS.liveSessionsPerAccount; index++)
            await support.createSupportCode(user(ME), { role: "host", mode: "view" });
        const codes = [...state.codes.values()];
        codes[0]!.expiresAt = new Date(Date.now() - 1);
        expect(
            await support.createSupportCode(user(ME), { role: "host", mode: "view" })
        ).toBeTruthy();
        expect(
            await refusal(support.createSupportCode(user(ME), { role: "host", mode: "view" }))
        ).toBe("support.errors.busy");
        codes[1]!.revokedAt = new Date();
        expect(
            await support.createSupportCode(user(ME), { role: "host", mode: "view" })
        ).toBeTruthy();
        codes[2]!.consumedAt = new Date();
        codes[2]!.expiresAt = new Date(Date.now() - 1);
        expect(
            await refusal(support.createSupportCode(user(ME), { role: "host", mode: "view" }))
        ).toBe("support.errors.busy");
    });

    it.each(["expiresAt", "revokedAt"])(
        "ends an unredeemed session when its rendezvous is handed out again (%s)",
        async (died) => {
            const first = await support.createSupportCode(user(ME), { role: "host", mode: "view" });
            for (let index = 1; index < SUPPORT_LIMITS.liveSessionsPerAccount; index++)
                await support.createSupportCode(user(ME), { role: "host", mode: "view" });
            const dead = [...state.codes.values()][0]!;
            dead[died] = new Date(Date.now() - 1);
            const draw = vi.mocked(host.remoteDesktopsHost.hashSupportRendezvous);
            draw.mockResolvedValueOnce(dead.rendezvousHash as string);
            const second = await support.createSupportCode(user(ME), {
                role: "host",
                mode: "view"
            });
            expect(state.codes.has(dead.id as string)).toBe(false);
            expect(state.sessions.get(first.sessionId)).toMatchObject({
                outcome: "expired",
                reason: "expired",
                endedAt: expect.any(Date)
            });
            // Its slot is free again: ending one of the live ones is enough for another.
            await support.endSupportSession(user(ME), second.sessionId);
            expect(
                await support.createSupportCode(user(ME), { role: "host", mode: "view" })
            ).toBeTruthy();
        }
    );

    it("leaves a redeemed session open when its rendezvous is handed out again", async () => {
        const first = await support.createSupportCode(user(ME), { role: "host", mode: "view" });
        const spent = [...state.codes.values()][0]!;
        spent.consumedAt = new Date();
        spent.expiresAt = new Date(Date.now() - 1);
        vi.mocked(host.remoteDesktopsHost.hashSupportRendezvous).mockResolvedValueOnce(
            spent.rendezvousHash as string
        );
        await support.createSupportCode(user(ME), { role: "host", mode: "view" });
        expect(state.codes.has(spent.id as string)).toBe(false);
        expect(state.sessions.get(first.sessionId)).toMatchObject({ endedAt: null });
    });
});

describe("redeeming a code", () => {
    it("gives the other end of the session to whoever types it, naming who showed it", async () => {
        const issued = await support.createSupportCode(user(FRIEND), {
            role: "host",
            mode: "view"
        });
        const redeemed = await support.redeemSupportCode(user(ME), {
            rendezvous: issued.rendezvous
        });
        expect(redeemed).toMatchObject({
            sessionId: issued.sessionId,
            role: "viewer",
            issuerName: "Friend"
        });
        expect(redeemed.ticket.token).toBe(`ticket:viewer:${ME}`);
        expect(state.sessions.get(issued.sessionId)).toMatchObject({
            helperId: ME,
            hostUserId: FRIEND
        });
        expect(state.audits.at(-1)).toMatchObject({
            action: "remote-desktops.support.redeem",
            actorId: ME
        });
    });

    it("needs the help permission to take the helper's end", async () => {
        const issued = await support.createSupportCode(user(FRIEND), {
            role: "host",
            mode: "view"
        });
        state.helper = false;
        expect(
            await refusal(support.redeemSupportCode(user(ME), { rendezvous: issued.rendezvous }))
        ).toBe("support.errors.notHelper");
    });

    it("answers the same sentence for an unknown, taken, expired or overused code", async () => {
        expect(await refusal(support.redeemSupportCode(user(ME), { rendezvous: "0000" }))).toBe(
            "support.errors.codeInvalid"
        );

        const issued = await support.createSupportCode(user(FRIEND), {
            role: "host",
            mode: "view"
        });
        await support.redeemSupportCode(user(ME), { rendezvous: issued.rendezvous });
        expect(
            await refusal(
                support.redeemSupportCode(user(STRANGER), { rendezvous: issued.rendezvous })
            )
        ).toBe("support.errors.codeInvalid");

        const late = await support.createSupportCode(user(STRANGER), {
            role: "host",
            mode: "view"
        });
        [...state.codes.values()].find((row) => row.sessionId === late.sessionId)!.expiresAt =
            new Date(Date.now() - 1);
        expect(
            await refusal(support.redeemSupportCode(user(ME), { rendezvous: late.rendezvous }))
        ).toBe("support.errors.codeInvalid");

        const worn = await support.createSupportCode(user(STRANGER), {
            role: "host",
            mode: "view"
        });
        [...state.codes.values()].find((row) => row.sessionId === worn.sessionId)!.attempts =
            SUPPORT_LIMITS.attemptsPerCode;
        expect(
            await refusal(support.redeemSupportCode(user(ME), { rendezvous: worn.rendezvous }))
        ).toBe("support.errors.codeInvalid");
    });

    it("refuses the code to the account that showed it, without spending a try", async () => {
        const issued = await support.createSupportCode(user(ME), { role: "host", mode: "view" });
        expect(
            await refusal(support.redeemSupportCode(user(ME), { rendezvous: issued.rendezvous }))
        ).toBe("support.errors.codeInvalid");
        expect([...state.codes.values()][0]!.attempts).toBe(0);
        expect(state.sessions.get(issued.sessionId)).toMatchObject({
            helperId: null,
            hostUserId: ME
        });
    });

    it("throttles per account and per address", async () => {
        state.limited.add("remote-support.redeem:user:");
        expect(await refusal(support.redeemSupportCode(user(ME), { rendezvous: "1234" }))).toBe(
            "support.errors.slowDown"
        );
        state.limited.clear();
        state.limited.add("remote-support.redeem:ip:203.0.113.7");
        expect(await refusal(support.redeemSupportCode(user(ME), { rendezvous: "1234" }))).toBe(
            "support.errors.slowDown"
        );
    });
});

describe("ending, rejoining and the switch", () => {
    it("lets only the two people end a session or get a fresh ticket", async () => {
        const issued = await support.createSupportCode(user(FRIEND), {
            role: "host",
            mode: "view"
        });
        await support.redeemSupportCode(user(ME), { rendezvous: issued.rendezvous });
        expect((await support.rejoinSupportSession(user(ME), issued.sessionId)).ticket.token).toBe(
            `ticket:viewer:${ME}`
        );
        expect(await refusal(support.rejoinSupportSession(user(STRANGER), issued.sessionId))).toBe(
            "support.errors.ended"
        );
        expect(await refusal(support.endSupportSession(user(STRANGER), issued.sessionId))).toBe(
            "support.errors.ended"
        );
        await support.endSupportSession(user(FRIEND), issued.sessionId);
        expect(state.sessions.get(issued.sessionId)).toMatchObject({
            outcome: "ended",
            reason: "stopped"
        });
        expect(await refusal(support.rejoinSupportSession(user(ME), issued.sessionId))).toBe(
            "support.errors.ended"
        );
    });

    it("is an administrator's to turn off, and off ends every live session and code", async () => {
        const issued = await support.createSupportCode(user(FRIEND), {
            role: "host",
            mode: "view"
        });
        expect(await refusal(support.setSupportEnabled(user(ME), false))).toBe(
            "support.errors.adminOnly"
        );
        expect(await support.setSupportEnabled(user(ME, { isAdmin: true }), false)).toEqual({
            on: false
        });
        expect(state.switchValue).toBe("off");
        expect(state.sessions.get(issued.sessionId)).toMatchObject({
            outcome: "ended",
            reason: "disabled"
        });
        expect([...state.codes.values()][0]!.revokedAt).toBeInstanceOf(Date);
        expect(await support.supportEnabled()).toBe(false);
        expect(await support.setSupportEnabled(user(ME, { isAdmin: true }), true)).toEqual({
            on: true
        });
        // Back on is the default again: nothing stored.
        expect(state.switchValue).toBeNull();
        expect(state.audits.map((audit) => audit.action)).toContain(
            "remote-desktops.support.disabled"
        );
        expect(
            state.audits.find((audit) => audit.action === "remote-desktops.support.enabled")
        ).toMatchObject({ targetId: SUPPORT_SWITCH_KEY });
    });
});

describe("the desktop app's route", () => {
    async function ask(
        who: string | null,
        body: unknown,
        headers: Record<string, string> = { "x-polaris-support": "2" }
    ): Promise<{ status: number; json: Record<string, unknown> | null }> {
        state.caller = who ? user(who) : null;
        const response = await POST(
            new Request("https://polaris.example.test/api/apps/remote-desktops/support", {
                method: "POST",
                headers: { "content-type": "application/json", ...headers },
                body: JSON.stringify(body)
            })
        );
        const json = (await response.json().catch(() => null)) as Record<string, unknown> | null;
        return { status: response.status, json };
    }

    it("refuses a web page, a signed-out caller and one without the app", async () => {
        const code = { op: "code" };
        expect((await ask(ME, code, {})).status).toBe(403);
        expect(
            (await ask(ME, code, { "x-polaris-support": "2", "sec-fetch-site": "cross-site" }))
                .status
        ).toBe(403);
        expect((await ask(null, code)).status).toBe(401);
        state.use = false;
        expect((await ask(ME, code)).status).toBe(403);
        expect(state.sessions.size).toBe(0);
        state.use = true;
        expect((await ask(ME, { op: "code", role: "viewer" })).status).toBe(400);
        expect((await ask(ME, code)).status).toBe(200);
    });

    it("tells an app from before the binding change to update", async () => {
        const { status, json } = await ask(ME, { op: "code" }, { "x-polaris-support": "1" });
        expect(status).toBe(409);
        expect(json?.error).toContain("Update Polaris");
        expect(state.sessions.size).toBe(0);
    });

    it("takes the helped end of a code a helper shows", async () => {
        const issued = await support.createSupportCode(user(FRIEND), {
            role: "viewer",
            mode: "view"
        });
        const { status, json } = await ask(ME, { op: "redeem", rendezvous: issued.rendezvous });
        expect(status).toBe(200);
        expect(json).toMatchObject({ session: { role: "host", issuerName: "Friend" } });
    });

    it("leaves a helped person's code alone when it is typed where help is asked for", async () => {
        const issued = await support.createSupportCode(user(FRIEND), {
            role: "host",
            mode: "view"
        });
        const wrong = await ask(ME, { op: "redeem", rendezvous: issued.rendezvous });
        expect(wrong.status).toBe(409);
        // The same answer as for a code that does not exist.
        const unknown = issued.rendezvous === "0000" ? "0001" : "0000";
        expect(await ask(ME, { op: "redeem", rendezvous: unknown })).toEqual(wrong);
        expect([...state.codes.values()][0]).toMatchObject({ attempts: 0, revokedAt: null });
        expect(state.sessions.get(issued.sessionId)).toMatchObject({
            helperId: null,
            endedAt: null
        });
        expect(
            await support.redeemSupportCode(user(ME), { rendezvous: issued.rendezvous })
        ).toMatchObject({ role: "viewer" });
    });

    it("names the helper to the helped end only, and lets no stranger end it", async () => {
        const issued = await support.createSupportCode(user(ME), { role: "host", mode: "view" });
        const id = issued.sessionId;
        expect((await ask(ME, { op: "helper", id })).json).toEqual({ helper: null });
        await support.redeemSupportCode(user(FRIEND), { rendezvous: issued.rendezvous });
        expect((await ask(ME, { op: "helper", id })).json).toEqual({
            helper: { id: FRIEND, name: "Friend" }
        });
        for (const who of [FRIEND, STRANGER])
            expect((await ask(who, { op: "helper", id })).status).toBe(409);
        expect((await ask(STRANGER, { op: "end", id })).status).toBe(409);
        expect(state.sessions.get(id)).toMatchObject({ endedAt: null });
        expect(await ask(ME, { op: "end", id })).toEqual({ status: 200, json: { ended: true } });
        expect(state.sessions.get(id)).toMatchObject({ outcome: "ended" });
    });
});
