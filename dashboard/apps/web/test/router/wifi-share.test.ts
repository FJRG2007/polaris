import { beforeEach, describe, expect, it, vi } from "vitest";

const rows = new Map<string, string>();
const credentials = vi.hoisted(() => ({
    current: { ssid: "Home", password: "hunter2hunter2", hidden: false } as {
        ssid: string;
        password: string;
        hidden: boolean;
    } | null
}));
const gate = vi.hoisted(() => ({ refusal: null as { error: string; stepUp: true } | null }));
const audits = vi.hoisted(() => [] as Record<string, unknown>[]);
const limited = vi.hoisted(() => ({ current: false }));

vi.mock("@polaris/db", () => ({
    prisma: {
        setting: {
            findUnique: async ({ where }: { where: { key: string } }) =>
                rows.has(where.key) ? { value: rows.get(where.key) } : null,
            findMany: async ({
                where
            }: {
                where: { key: { startsWith?: string; in?: string[] } };
            }) =>
                [...rows.entries()]
                    .filter(([key]) =>
                        where.key.startsWith
                            ? key.startsWith(where.key.startsWith)
                            : (where.key.in ?? []).includes(key)
                    )
                    .map(([key, value]) => ({ key, value })),
            deleteMany: async ({ where }: { where: { key: string | { in: string[] } } }) => {
                const keys = typeof where.key === "string" ? [where.key] : where.key.in;
                keys.forEach((key) => rows.delete(key));
                return { count: keys.length };
            },
            updateMany: async ({
                where,
                data
            }: {
                where: { key: string; value: string };
                data: { value: string };
            }) => {
                if (rows.get(where.key) !== where.value) return { count: 0 };
                rows.set(where.key, data.value);
                return { count: 1 };
            },
            upsert: async ({
                where,
                create
            }: {
                where: { key: string };
                create: { value: string };
            }) => {
                rows.set(where.key, create.value);
            }
        }
    }
}));
vi.mock("@/lib/router/equipment/network-service", () => ({
    wifiCredentials: async () => credentials.current
}));
vi.mock("@/lib/session", () => ({
    requireAdmin: async () => ({ id: "admin-1", sessionId: "session-1" }),
    getSession: async () => null
}));
vi.mock("@/lib/public-limit", () => ({
    publicLimit: async () => (limited.current ? new Response(null, { status: 429 }) : null)
}));
vi.mock("@/components/public-shell", () => ({
    PublicShell: (props: unknown) => props,
    LinkUnavailable: (props: unknown) => props
}));
vi.mock("@/components/i18n/messages", () => ({ Messages: (props: unknown) => props }));
vi.mock("@/app/w/[token]/wifi-link-view", () => ({ WifiLinkView: (props: unknown) => props }));
vi.mock("@/lib/audit-service", () => ({
    recordAudit: async (event: Record<string, unknown>) => void audits.push(event)
}));
vi.mock("@/lib/step-up-gate", () => ({ stepUpRefusal: async () => gate.refusal }));
vi.mock("@/lib/domain-service", () => ({ sharingBaseUrl: async () => "https://polaris.test" }));
vi.mock("@/lib/i18n/request", () => ({
    getTranslations: async () => (key: string) => key
}));

import * as share from "@/lib/router/wifi-share";
import * as actions from "@/app/(app)/router/wifi/share-actions";
import WifiLinkPage from "@/app/w/[token]/page";
import { LinkUnavailable } from "@/components/public-shell";
import { WifiLinkView } from "@/app/w/[token]/wifi-link-view";
import { openWifiLinkAction } from "@/app/w/[token]/actions";

const ROUTER = "0b9d3d8c-5a0f-4c1e-9d55-3f1c1e1f0a11";
const target = { routerId: ROUTER, networkId: "main" };

beforeEach(() => {
    rows.clear();
    audits.length = 0;
    gate.refusal = null;
    limited.current = false;
    credentials.current = { ssid: "Home", password: "hunter2hunter2", hidden: false };
});

describe("wifi links", () => {
    it("keeps a hash of the token, never the token or the password", async () => {
        const made = await share.createLink({
            ...target,
            actorId: "a",
            ttl: "1d",
            oneTime: false
        });
        const stored = [...rows.entries()];
        expect(stored).toHaveLength(1);
        expect(stored[0]![0]).toBe(`router.wifi.link.${share.hashToken(made.token)}`);
        expect(JSON.stringify(stored)).not.toContain(made.token);
        expect(JSON.stringify(stored)).not.toContain("hunter2");
    });

    it("opens until it expires, then answers nothing", async () => {
        const made = await share.createLink({
            ...target,
            actorId: "a",
            ttl: "1h",
            oneTime: false,
            now: 1_000
        });
        expect(await share.openLink(made.token, 1_000 + 3_599_000)).toMatchObject({ ssid: "Home" });
        expect(await share.openLink(made.token, 1_000 + 3_600_000)).toBeNull();
        expect(await share.peekLink(made.token, 1_000 + 3_600_000)).toBeNull();
    });

    it("spends a one-time link once, even when two open it together", async () => {
        const made = await share.createLink({ ...target, actorId: "a", ttl: "1d", oneTime: true });
        expect(await share.peekLink(made.token)).toMatchObject({ oneTime: true });
        const [first, second] = await Promise.all([
            share.openLink(made.token),
            share.openLink(made.token)
        ]);
        expect([first, second].filter(Boolean)).toHaveLength(1);
        expect(await share.openLink(made.token)).toBeNull();
    });

    it("stops answering once revoked, and only for its own network", async () => {
        const made = await share.createLink({ ...target, actorId: "a", ttl: "1d", oneTime: false });
        expect(await share.revokeLink(ROUTER, "other", made.id)).toBe(false);
        expect(await share.openLink(made.token)).not.toBeNull();
        expect(await share.revokeLink(ROUTER, "main", made.id)).toBe(true);
        expect(await share.openLink(made.token)).toBeNull();
    });

    it("turns into expired when the network or its password is gone", async () => {
        const made = await share.createLink({ ...target, actorId: "a", ttl: "1d", oneTime: false });
        credentials.current = null;
        expect(await share.openLink(made.token)).toBeNull();
    });

    it("refuses a link to a network with no password, and an unknown token", async () => {
        credentials.current = null;
        await expect(
            share.createLink({ ...target, actorId: "a", ttl: "1d", oneTime: false })
        ).rejects.toMatchObject({ code: "missing" });
        expect(await share.openLink("nope".repeat(10))).toBeNull();
    });

    it("lists only live links of the network and sweeps the dead", async () => {
        await share.createLink({ ...target, actorId: "a", ttl: "1h", oneTime: false, now: 0 });
        await share.createLink({ ...target, actorId: "a", ttl: "1d", oneTime: true, now: 10 });
        const live = await share.listLinks(ROUTER, "main", 3_700_000);
        expect(live).toHaveLength(1);
        expect(live[0]!.oneTime).toBe(true);
        expect(rows.size).toBe(1);
    });
});

describe("wifi share actions", () => {
    it("refuses every secret-bearing action until this session proved itself", async () => {
        gate.refusal = { error: "confirm", stepUp: true };
        expect(await actions.revealWifiAction(target)).toMatchObject({ stepUp: true });
        expect(
            await actions.createWifiLinkAction({ ...target, ttl: "1d", oneTime: false })
        ).toMatchObject({ stepUp: true });
        expect(rows.size).toBe(0);
        expect(audits).toHaveLength(0);
    });

    it("reveals and audits the network id, never the password", async () => {
        const answer = await actions.revealWifiAction(target);
        expect(answer).toMatchObject({ credentials: { password: "hunter2hunter2" } });
        expect(audits).toHaveLength(1);
        expect(audits[0]).toMatchObject({
            action: "router.equipment.wifi.reveal",
            metadata: { networkId: "main" }
        });
        expect(JSON.stringify(audits)).not.toContain("hunter2");
    });

    it("makes a link, audits it and lists it", async () => {
        const answer = await actions.createWifiLinkAction({ ...target, ttl: "7d", oneTime: true });
        expect(answer).toMatchObject({
            url: expect.stringMatching(/^https:\/\/polaris\.test\/w\/.{40,}$/)
        });
        expect(audits[0]).toMatchObject({ action: "router.equipment.wifi.share.create" });
        expect(await actions.listWifiLinksAction(target)).toMatchObject({
            links: [{ oneTime: true }]
        });
    });

    it("refuses input that is not a known expiry or id", async () => {
        expect(
            await actions.createWifiLinkAction({ ...target, ttl: "forever", oneTime: false })
        ).toHaveProperty("error");
        expect(await actions.revealWifiAction({ routerId: "x", networkId: "main" })).toHaveProperty(
            "error"
        );
        expect(rows.size).toBe(0);
    });
});

type Node = { type?: unknown; props?: { children?: unknown } & Record<string, unknown> };

function find(node: unknown, type: unknown): Node["props"] | null {
    if (!node || typeof node !== "object") return null;
    if (Array.isArray(node)) {
        for (const child of node) {
            const hit = find(child, type);
            if (hit) return hit;
        }
        return null;
    }
    const element = node as Node;
    if (element.type === type) return element.props ?? null;
    return find(element.props?.children, type);
}

const visit = async (token: string) => WifiLinkPage({ params: Promise.resolve({ token }) });

describe("wifi link page", () => {
    it("previews a one-time link without spending it, and spends it on the press", async () => {
        const made = await share.createLink({ ...target, actorId: "a", ttl: "1d", oneTime: true });
        const page = await visit(made.token);
        expect(find(page, WifiLinkView)).toMatchObject({ token: made.token, initial: null });
        expect(JSON.parse([...rows.values()][0]!)).toMatchObject({ openedAt: null });
        expect(await share.peekLink(made.token)).toMatchObject({ oneTime: true });
        await visit(made.token);
        expect(await openWifiLinkAction(made.token)).toMatchObject({
            credentials: { password: "hunter2hunter2" }
        });
        expect(await openWifiLinkAction(made.token)).toEqual({ credentials: null });
        expect(find(await visit(made.token), LinkUnavailable)).toMatchObject({
            message: "wifiShare.public.gone"
        });
    });

    it("hands a reusable link's network to the page at once", async () => {
        const made = await share.createLink({ ...target, actorId: "a", ttl: "1d", oneTime: false });
        expect(find(await visit(made.token), WifiLinkView)).toMatchObject({
            initial: { ssid: "Home", password: "hunter2hunter2" }
        });
        expect(await share.peekLink(made.token)).not.toBeNull();
    });

    it("answers a dead or malformed token and a busy address without the network", async () => {
        expect(find(await visit("short"), LinkUnavailable)).toMatchObject({
            message: "wifiShare.public.gone"
        });
        expect(find(await visit("x".repeat(43)), LinkUnavailable)).toMatchObject({
            message: "wifiShare.public.gone"
        });
        const made = await share.createLink({ ...target, actorId: "a", ttl: "1d", oneTime: false });
        limited.current = true;
        const page = await visit(made.token);
        expect(find(page, LinkUnavailable)).toMatchObject({ message: "wifiShare.public.busy" });
        expect(JSON.stringify(page)).not.toContain("hunter2");
        expect(await openWifiLinkAction(made.token)).toEqual({ credentials: null, busy: true });
    });
});
