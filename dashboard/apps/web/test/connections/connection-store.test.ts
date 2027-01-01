/**
 * Linking outside accounts. Three things here decide whether one person's private
 * repositories stay theirs, and each has a way of going wrong that is invisible
 * until it has already happened.
 *
 * An account claimed by somebody else must be refused rather than moved: taking
 * it would change which repositories a runner pool serves on the word of whoever
 * authorized second. Re-authorizing an account somebody already holds must not
 * spend one of their slots, or a routine re-consent locks them out of their own
 * link. And the operator's limit has to be counted per provider, so raising the
 * GitHub allowance never quietly raises the Google one.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

interface Row {
    id: string;
    userId: string;
    provider: string;
    accountId: string;
    label: string;
    avatarUrl: string | null;
    method: string;
    scope: string;
    signInEnabled: boolean;
    linkedAt: Date;
    encryptedToken: Buffer | null;
    tokenNonce: Buffer | null;
    tokenKeyId: string | null;
}

let rows: Row[] = [];
const settings = new Map<string, string>();
const banned = new Set<string>();
let nextId = 1;

const key = (provider: string, accountId: string): string => `${provider}:${accountId}`;

/** The method filters the store asks for: one method, or every method but one. */
type MethodFilter = string | { not: string } | undefined;
const methodMatches = (method: string, filter: MethodFilter): boolean =>
    filter === undefined ||
    (typeof filter === "string" ? method === filter : method !== filter.not);

vi.mock("@polaris/db", () => ({
    prisma: {
        userConnection: {
            findMany: async ({ where }: { where: { userId?: string; provider?: string } }) =>
                rows.filter(
                    (row) =>
                        (where.userId === undefined || row.userId === where.userId) &&
                        (where.provider === undefined || row.provider === where.provider)
                ),
            findFirst: async ({ where }: { where: { id: string; userId: string } }) =>
                rows.find((row) => row.id === where.id && row.userId === where.userId) ?? null,
            findUnique: async ({
                where
            }: {
                where: {
                    provider_accountId?: { provider: string; accountId: string };
                    id?: string;
                };
            }) => {
                const found = where.id
                    ? rows.find((row) => row.id === where.id)
                    : where.provider_accountId
                      ? rows.find(
                            (row) =>
                                key(row.provider, row.accountId) ===
                                key(
                                    where.provider_accountId!.provider,
                                    where.provider_accountId!.accountId
                                )
                        )
                      : undefined;
                // The sign-in lookup reads the owner's standing alongside the row.
                return found
                    ? { ...found, user: { bannedAt: banned.has(found.userId) ? new Date() : null } }
                    : null;
            },
            count: async ({
                where
            }: {
                where: { userId: string; provider: string; method?: MethodFilter };
            }) =>
                rows.filter(
                    (row) =>
                        row.userId === where.userId &&
                        row.provider === where.provider &&
                        methodMatches(row.method, where.method)
                ).length,
            deleteMany: async ({
                where
            }: {
                where: { userId: string; provider: string; method?: MethodFilter };
            }) => {
                const before = rows.length;
                rows = rows.filter(
                    (row) =>
                        !(
                            row.userId === where.userId &&
                            row.provider === where.provider &&
                            methodMatches(row.method, where.method)
                        )
                );
                return { count: before - rows.length };
            },
            upsert: async ({
                where,
                create,
                update
            }: {
                where: { provider_accountId: { provider: string; accountId: string } };
                create: Record<string, unknown>;
                update: Record<string, unknown>;
            }) => {
                const wanted = key(
                    where.provider_accountId.provider,
                    where.provider_accountId.accountId
                );
                const existing = rows.find((row) => key(row.provider, row.accountId) === wanted);
                if (existing) {
                    Object.assign(existing, update);
                    return existing;
                }
                const row = {
                    id: `row-${nextId++}`,
                    avatarUrl: null,
                    method: "oauth",
                    scope: "",
                    linkedAt: new Date(),
                    encryptedToken: null,
                    tokenNonce: null,
                    tokenKeyId: null,
                    ...create
                } as Row;
                rows.push(row);
                return row;
            },
            update: async ({
                where,
                data
            }: {
                where: { id: string };
                data: Record<string, unknown>;
            }) => {
                const row = rows.find((entry) => entry.id === where.id);
                if (!row) throw new Error("no such row");
                Object.assign(row, data);
                return row;
            },
            delete: async ({ where }: { where: { id: string } }) => {
                rows = rows.filter((row) => row.id !== where.id);
                return { id: where.id };
            }
        }
    }
}));

vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_MASTER_KEY: "test-key" }) }));

vi.mock("@polaris/storage", () => ({
    // Reversible stand-in for the envelope: the test cares that a payload survives
    // the round trip, not how AES-GCM frames it.
    encryptSecret: (value: string) => ({
        ciphertext: Buffer.from(value, "utf8"),
        nonce: Buffer.alloc(12),
        keyId: "k1"
    }),
    decryptSecret: (blob: { ciphertext: Buffer }) => blob.ciphertext.toString("utf8"),
    CredentialDecryptError: class CredentialDecryptError extends Error {}
}));

vi.mock("@/lib/audit-service", () => ({ recordAudit: async () => undefined }));

/** What the link handed the account package about the address on it. */
let adopted: { userId: string; email: string; verified: boolean } | null = null;

vi.mock("@polaris/auth", () => ({
    adoptProviderEmail: async (userId: string, email: string, options: { verified: boolean }) => {
        adopted = { userId, email, verified: options.verified };
        return {};
    }
}));

vi.mock("@/lib/setting-store", () => ({
    getSetting: async (name: string) => settings.get(name) ?? null,
    setSetting: async (name: string, value: string | null) => {
        if (value === null) settings.delete(name);
        else settings.set(name, value);
    }
}));

const {
    ConnectionClaimedError,
    ConnectionLimitError,
    ConnectionVerifiedError,
    connectionEmailTrusted,
    connectionLimit,
    connectionSignInAllowed,
    deleteConnection,
    listConnections,
    readCredential,
    saveConnection,
    saveTypedConnection,
    setConnectionSignIn,
    signInConnection
} = await import("@/lib/connections/store");

const account = (accountId: string, label: string) => ({
    provider: "github",
    accountId,
    label,
    method: "oauth" as const
});

beforeEach(() => {
    rows = [];
    nextId = 1;
    settings.clear();
    banned.clear();
    adopted = null;
});

describe("how many accounts one person may link", () => {
    it("allows one of each provider when the operator has set nothing", async () => {
        expect(await connectionLimit("github")).toBe(Number.MAX_SAFE_INTEGER);
        expect(await connectionLimit("google")).toBe(1);
    });

    it("takes the operator's number for that provider only", async () => {
        settings.set("connections.github.limit", "3");
        expect(await connectionLimit("github")).toBe(3);
        expect(await connectionLimit("google")).toBe(1);
    });

    it("falls back to the default rather than trusting an unreadable setting", async () => {
        settings.set("connections.github.limit", "not a number");
        expect(await connectionLimit("github")).toBe(Number.MAX_SAFE_INTEGER);
    });

    it("refuses a second account at a limit of one", async () => {
        settings.set("connections.github.limit", "1");
        await saveConnection("ana", account("1", "ana"));
        await expect(saveConnection("ana", account("2", "ana-work"))).rejects.toBeInstanceOf(
            ConnectionLimitError
        );
    });

    it("allows the second once the operator raises it", async () => {
        settings.set("connections.github.limit", "2");
        await saveConnection("ana", account("1", "ana"));
        await saveConnection("ana", account("2", "ana-work"));
        expect(await listConnections("ana", "github")).toHaveLength(2);
    });

    it("turns linking off entirely at zero", async () => {
        settings.set("connections.github.limit", "0");
        await expect(saveConnection("ana", account("1", "ana"))).rejects.toBeInstanceOf(
            ConnectionLimitError
        );
    });

    it("counts a calendar link past the cap once it is authorized again for anything else", async () => {
        const google = (accountId: string) => ({
            provider: "google",
            accountId,
            label: accountId,
            method: "oauth" as const
        });
        await saveConnection("ana", google("work"));
        await saveConnection("ana", { ...google("home"), beyondLimit: true });
        rows.find((row) => row.accountId === "home")!.linkedAt = new Date(Date.now() + 1000);
        await saveConnection("ana", { ...google("home"), beyondLimit: true, scope: "calendar" });
        await expect(
            saveConnection("ana", { ...google("home"), scope: "calendar drive.file" })
        ).rejects.toBeInstanceOf(ConnectionLimitError);
        expect(rows.find((row) => row.accountId === "home")?.scope).toBe("calendar");
        await saveConnection("ana", { ...google("work"), scope: "drive.file" });
        expect(rows.find((row) => row.accountId === "work")?.scope).toBe("drive.file");
    });

    it("does not spend a slot re-authorizing an account already held", async () => {
        await saveConnection("ana", account("1", "ana"));
        await saveConnection("ana", { ...account("1", "ana-renamed"), scope: "repo" });
        const held = await listConnections("ana", "github");
        expect(held).toHaveLength(1);
        expect(held[0]?.label).toBe("ana-renamed");
    });
});

describe("who an outside account belongs to", () => {
    it("refuses an account already linked by somebody else", async () => {
        await saveConnection("ana", account("1", "ana"));
        await expect(saveConnection("bruno", account("1", "ana"))).rejects.toBeInstanceOf(
            ConnectionClaimedError
        );
    });

    it("leaves the first person's link untouched when the second is refused", async () => {
        await saveConnection("ana", account("1", "ana"));
        await saveConnection("bruno", account("1", "ana")).catch(() => undefined);
        expect(await listConnections("ana", "github")).toHaveLength(1);
        expect(await listConnections("bruno", "github")).toHaveLength(0);
    });

    it("will not unlink an account that is not the caller's", async () => {
        const linked = await saveConnection("ana", account("1", "ana"));
        expect(await deleteConnection("bruno", linked.id)).toBeNull();
        expect(await listConnections("ana", "github")).toHaveLength(1);
    });
});

describe("whether a linked account may sign its owner in", () => {
    it("takes the provider's own default until the operator says otherwise", async () => {
        expect(await connectionSignInAllowed("github")).toBe(true);
        settings.set("connections.github.signin", "false");
        expect(await connectionSignInAllowed("github")).toBe(false);
        // A provider nobody has heard of is never a way in.
        expect(await connectionSignInAllowed("myspace")).toBe(false);
    });

    it("names the owner of an account that is allowed to sign in", async () => {
        await saveConnection("ana", account("1", "ana"));
        expect(await signInConnection("github", "1")).toMatchObject({
            userId: "ana",
            label: "ana"
        });
    });

    it("says nothing at all about an account whose owner has closed it", async () => {
        const linked = await saveConnection("ana", account("1", "ana"));
        await setConnectionSignIn("ana", linked.id, false);
        expect(await signInConnection("github", "1")).toBeNull();
    });

    it("does not reopen a closed account when it is authorized again", async () => {
        const linked = await saveConnection("ana", account("1", "ana"));
        await setConnectionSignIn("ana", linked.id, false);
        await saveConnection("ana", { ...account("1", "ana"), scope: "repo" });
        expect(await signInConnection("github", "1")).toBeNull();
    });

    it("reports a suspended owner rather than pretending the link is not there", async () => {
        await saveConnection("ana", account("1", "ana"));
        banned.add("ana");
        expect(await signInConnection("github", "1")).toMatchObject({
            userId: "ana",
            banned: true
        });
    });

    it("will not let one person open or close another person's account", async () => {
        const linked = await saveConnection("ana", account("1", "ana"));
        expect(await setConnectionSignIn("bruno", linked.id, false)).toBeNull();
        expect(await signInConnection("github", "1")).toMatchObject({ userId: "ana" });
    });
});

describe("whether a service's word confirms the address it hands over", () => {
    it("takes the provider's own default until the operator says otherwise", async () => {
        // The two Polaris trusts out of the box, and the two it does not.
        expect(await connectionEmailTrusted("google")).toBe(true);
        expect(await connectionEmailTrusted("github")).toBe(true);
        expect(await connectionEmailTrusted("microsoft")).toBe(false);
        expect(await connectionEmailTrusted("dropbox")).toBe(false);
        // A service that vouches for no address is never trusted for one, and
        // neither is a provider nobody has heard of.
        expect(await connectionEmailTrusted("steam")).toBe(false);
        expect(await connectionEmailTrusted("myspace")).toBe(false);
    });

    it("obeys the operator in both directions", async () => {
        settings.set("connections.github.email-trust", "false");
        expect(await connectionEmailTrusted("github")).toBe(false);
        settings.set("connections.microsoft.email-trust", "true");
        expect(await connectionEmailTrusted("microsoft")).toBe(true);
    });

    it("holds the address confirmed when the link is with a trusted service", async () => {
        await saveConnection("ana", { ...account("1", "ana"), email: "ana@example.com" });
        expect(adopted).toEqual({ userId: "ana", email: "ana@example.com", verified: true });
    });

    it("still holds it, unconfirmed, when the operator has withdrawn that trust", async () => {
        settings.set("connections.github.email-trust", "false");
        await saveConnection("ana", { ...account("1", "ana"), email: "ana@example.com" });
        expect(adopted).toEqual({ userId: "ana", email: "ana@example.com", verified: false });
    });

    it("says nothing about an address when the provider handed none over", async () => {
        await saveConnection("ana", account("1", "ana"));
        expect(adopted).toBeNull();
    });
});

describe("the credential behind a link", () => {
    it("survives the round trip as a payload rather than a bare string", async () => {
        const linked = await saveConnection("ana", {
            ...account("1", "ana"),
            credential: {
                accessToken: "gho_live",
                refreshToken: "ghr_renew",
                expiresAt: 1_700_000_000_000
            }
        });
        expect(await readCredential(linked.id)).toEqual({
            accessToken: "gho_live",
            refreshToken: "ghr_renew",
            expiresAt: 1_700_000_000_000
        });
    });

    it("reads a link carried over from the calendar table as a refresh token", async () => {
        rows.push({
            id: "legacy",
            userId: "ana",
            provider: "google",
            accountId: "sub-1",
            label: "ana@example.com",
            avatarUrl: null,
            method: "oauth",
            scope: "",
            linkedAt: new Date(),
            // What the old table stored: the token itself, with no payload around it.
            encryptedToken: Buffer.from("1//old-refresh-token", "utf8"),
            tokenNonce: Buffer.alloc(12),
            tokenKeyId: "k1"
        });
        expect(await readCredential("legacy")).toEqual({ refreshToken: "1//old-refresh-token" });
    });

    it("is never returned for a link that has none", async () => {
        const linked = await saveConnection("ana", account("1", "ana"));
        expect(await readCredential(linked.id)).toBeNull();
    });
});

describe("a Minecraft name typed rather than proved", () => {
    /** The link a Microsoft round trip writes for the same person. */
    const proved = (accountId = "069a79f4-44e9-4726-a5be-fca90e38aaf5") => ({
        provider: "minecraft",
        accountId,
        label: "Notch",
        method: "oauth" as const
    });

    it("is stored where a proved link is, marked as typed", async () => {
        const saved = await saveTypedConnection("ana", "minecraft", "Ana_MC");
        expect(saved).toMatchObject({ provider: "minecraft", label: "Ana_MC", method: "manual" });
        expect(await listConnections("ana", "minecraft")).toHaveLength(1);
        expect(rows[0]).toMatchObject({
            method: "manual",
            signInEnabled: false,
            encryptedToken: null
        });
    });

    it("is changed in place rather than added again", async () => {
        await saveTypedConnection("ana", "minecraft", "Ana_MC");
        await saveTypedConnection("ana", "minecraft", "Ana_Real");
        const held = await listConnections("ana", "minecraft");
        expect(held).toHaveLength(1);
        expect(held[0]?.label).toBe("Ana_Real");
    });

    it("claims nothing, so two people may type the same name", async () => {
        await saveTypedConnection("ana", "minecraft", "Steve");
        await saveTypedConnection("bruno", "minecraft", "Steve");
        expect(await listConnections("ana", "minecraft")).toHaveLength(1);
        expect(await listConnections("bruno", "minecraft")).toHaveLength(1);
    });

    it("is refused for a service that does not take a typed name", async () => {
        await expect(saveTypedConnection("ana", "github", "ana")).rejects.toThrow();
        expect(rows).toHaveLength(0);
    });

    it("is refused while a proved account is connected", async () => {
        await saveConnection("ana", proved());
        await expect(saveTypedConnection("ana", "minecraft", "Ana_MC")).rejects.toBeInstanceOf(
            ConnectionVerifiedError
        );
        const held = await listConnections("ana", "minecraft");
        expect(held.map((row) => row.method)).toEqual(["oauth"]);
    });

    it("is refused where the operator has turned linking off", async () => {
        settings.set("connections.minecraft.limit", "0");
        await expect(saveTypedConnection("ana", "minecraft", "Ana_MC")).rejects.toBeInstanceOf(
            ConnectionLimitError
        );
    });

    it("gives way to a proved account, which does not count it against the limit", async () => {
        await saveTypedConnection("ana", "minecraft", "Ana_MC");
        await saveConnection("ana", proved());
        const held = await listConnections("ana", "minecraft");
        expect(held).toHaveLength(1);
        expect(held[0]).toMatchObject({ method: "oauth", label: "Notch" });
    });

    it("stays where it was when the proved link is refused", async () => {
        await saveConnection("bruno", proved());
        await saveTypedConnection("ana", "minecraft", "Ana_MC");
        await expect(saveConnection("ana", proved())).rejects.toBeInstanceOf(
            ConnectionClaimedError
        );
        const held = await listConnections("ana", "minecraft");
        expect(held.map((row) => row.label)).toEqual(["Ana_MC"]);
    });

    it("is never a way in", async () => {
        const saved = await saveTypedConnection("ana", "minecraft", "Ana_MC");
        const after = await setConnectionSignIn("ana", saved.id, true);
        expect(after?.signInEnabled).toBe(false);
        // Even a row somebody forced open is not honored.
        rows[0]!.signInEnabled = true;
        expect(await signInConnection("minecraft", rows[0]!.accountId)).toBeNull();
    });

    it("can be removed like any other link", async () => {
        const saved = await saveTypedConnection("ana", "minecraft", "Ana_MC");
        expect(await deleteConnection("ana", saved.id)).not.toBeNull();
        expect(await listConnections("ana", "minecraft")).toHaveLength(0);
    });
});
