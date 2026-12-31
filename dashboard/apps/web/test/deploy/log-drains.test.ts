/**
 * Sending logs on: each receiver's own shape, a pass that never skips a line a
 * receiver did not take, and a key that only goes where it was going.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { LogDrainConfig } from "@polaris/core";

const { db, configuredRequest } = vi.hoisted(() => ({
    db: {
        logDrain: {
            findMany: vi.fn(),
            findFirst: vi.fn(),
            count: vi.fn(async () => 0),
            create: vi.fn(),
            update: vi.fn(),
            updateMany: vi.fn(async (_input: { data: Record<string, unknown> }) => ({ count: 1 }))
        },
        runtimeLogLine: { findFirst: vi.fn(async () => ({ id: "z" })), findMany: vi.fn() },
        application: { findMany: vi.fn() },
        environment: { count: vi.fn() },
        project: { findUniqueOrThrow: vi.fn(async () => ({ name: "Shop" })) }
    },
    configuredRequest: vi.fn()
}));
vi.mock("@polaris/db", () => ({ prisma: db }));
vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_MASTER_KEY: "k" }) }));
vi.mock("@polaris/storage", () => ({
    encryptSecret: (value: string) => ({
        ciphertext: Buffer.from(value),
        nonce: Buffer.from("n"),
        keyId: "1"
    }),
    decryptSecret: (blob: { ciphertext: Buffer }) => blob.ciphertext.toString()
}));
vi.mock("@/lib/safe-fetch", () => ({
    configuredRequest,
    RefusedAddressError: class RefusedAddressError extends Error {}
}));

const { drainRequest, stampNanos } = await import("@/lib/deploy/log-drain-formats");
const { drainLogs, saveLogDrain } = await import("@/lib/deploy/log-drains");

const line = {
    stamp: "2026-09-10T12:00:00.123456789Z",
    text: "ready",
    project: "Shop, EU",
    environment: "production",
    service: "api",
    container: "polaris-api-1"
};
const loki: LogDrainConfig = { kind: "loki", url: "https://loki.example.com", username: "" };
const answer = (status: number) => new Response(status === 204 ? null : "{}", { status });

const row = (over: Record<string, unknown> = {}) => ({
    id: "drain",
    projectId: "project",
    name: "Logs",
    config: JSON.stringify(loki),
    encryptedToken: null,
    tokenNonce: null,
    tokenKeyId: null,
    environmentIds: [],
    allowPrivate: false,
    enabled: true,
    cursor: "a",
    sentLines: 0n,
    lastSentAt: null,
    failures: 0,
    lastError: null,
    lastStatus: null,
    ...over
});
const kept = (id: string, text = id) => ({
    id,
    applicationId: "app",
    container: "c",
    stamp: line.stamp,
    text
});

beforeEach(() => {
    vi.clearAllMocks();
    db.application.findMany.mockResolvedValue([
        { id: "app", name: "api", environment: { name: "production", project: { name: "Shop" } } }
    ]);
});

describe("what each receiver is sent", () => {
    it("keeps every digit of the time", () => {
        expect(stampNanos(line.stamp)).toBe(`${Date.parse("2026-09-10T12:00:00Z")}123456789`.replace(/000(?=\d{9}$)/, ""));
    });

    it("gives Loki one stream per container, on its own path once", () => {
        const sent = drainRequest(loki, null, [line, { ...line, container: "other" }]);
        expect(sent.url).toBe("https://loki.example.com/loki/api/v1/push");
        expect(JSON.parse(sent.body).streams).toHaveLength(2);
        const full = { ...loki, url: sent.url };
        expect(drainRequest(full, null, [line]).url).toBe(sent.url);
    });

    it("signs in the way the place asks: a user, a header of its own, or a key", () => {
        const otlp = { kind: "otlp" as const, url: "https://o.example.com", username: "", header: "" };
        const auth = (config: LogDrainConfig) => drainRequest(config, "key", [line]).headers;
        expect(auth(otlp).authorization).toBe("Bearer key");
        expect(auth({ ...otlp, username: "7" }).authorization).toBe(
            `Basic ${Buffer.from("7:key").toString("base64")}`
        );
        expect(auth({ ...otlp, header: "api-key" })["api-key"]).toBe("key");
    });

    it("does not let a name add a Datadog tag", () => {
        const sent = drainRequest({ kind: "datadog", site: "datadoghq.eu" }, "key", [line]);
        expect(sent.url).toBe("https://http-intake.logs.datadoghq.eu/api/v2/logs");
        expect(JSON.parse(sent.body)[0].ddtags).toBe("project:Shop_EU,env:production");
    });
});

describe("a pass", () => {
    it("sends what was kept since, then marks the end", async () => {
        db.logDrain.findMany.mockResolvedValue([row()]);
        db.runtimeLogLine.findMany.mockResolvedValueOnce([kept("b"), kept("c")]).mockResolvedValueOnce([]);
        configuredRequest.mockResolvedValue(answer(204));
        await expect(drainLogs()).resolves.toEqual({ drains: 1, lines: 2, failed: 0 });
        const cursors = db.logDrain.updateMany.mock.calls.map(([call]) => call.data.cursor);
        expect(cursors).toEqual(["c", "z"]);
    });

    it("keeps its place when the receiver is down, and waits before asking again", async () => {
        db.logDrain.findMany.mockResolvedValue([row({ failures: 2 })]);
        db.runtimeLogLine.findMany.mockResolvedValue([kept("b")]);
        configuredRequest.mockResolvedValue(answer(503));
        await drainLogs(() => 0);
        expect(configuredRequest).toHaveBeenCalledOnce();
        const [call] = db.logDrain.updateMany.mock.calls[0]!;
        expect(call.data).toEqual({
            failures: 3,
            lastError: "http",
            lastStatus: 503,
            retryAt: new Date(4 * 60_000)
        });
    });

    it("leaves out a batch the receiver keeps calling bad, not the first time", async () => {
        db.runtimeLogLine.findMany.mockResolvedValue([kept("b")]);
        configuredRequest.mockResolvedValue(answer(400));
        db.logDrain.findMany.mockResolvedValue([row()]);
        await drainLogs();
        expect(db.logDrain.updateMany.mock.calls[0]![0].data).not.toHaveProperty("cursor");
        db.logDrain.findMany.mockResolvedValue([row({ failures: 2 })]);
        await drainLogs();
        expect(db.logDrain.updateMany.mock.calls[1]![0].data).toMatchObject({ cursor: "b", retryAt: null });
    });

    it("splits what does not fit in one request", async () => {
        db.logDrain.findMany.mockResolvedValue([row()]);
        const long = "x".repeat(240_000);
        const page = Array.from({ length: 10 }, (_, at) => kept(`b${at}`, long));
        db.runtimeLogLine.findMany.mockResolvedValueOnce(page).mockResolvedValueOnce([]);
        configuredRequest.mockResolvedValue(answer(204));
        await expect(drainLogs()).resolves.toMatchObject({ lines: 8 });
    });
});

describe("saving a place", () => {
    const input = {
        projectId: "project",
        id: "drain",
        name: "Logs",
        environmentIds: [],
        config: loki
    };

    it("keeps nothing that did not take the test line", async () => {
        db.logDrain.findFirst.mockResolvedValue(row());
        configuredRequest.mockResolvedValue(answer(401));
        await expect(saveLogDrain(input, { allowPrivate: false })).resolves.toEqual({
            failure: { code: "auth", status: 401 }
        });
        expect(db.logDrain.update).not.toHaveBeenCalled();
    });

    it("never hands the stored key to another address", async () => {
        db.logDrain.findFirst.mockResolvedValue(
            row({ encryptedToken: Buffer.from("key"), tokenNonce: Buffer.from("n") })
        );
        const elsewhere = { ...input, config: { ...loki, url: "https://other.example.com" } };
        await expect(saveLogDrain(elsewhere, { allowPrivate: false })).rejects.toThrow("token");
        expect(configuredRequest).not.toHaveBeenCalled();
    });

    it("lets a change by somebody else keep a local address, not set a new one", async () => {
        db.logDrain.findFirst.mockResolvedValue(row({ allowPrivate: true }));
        configuredRequest.mockResolvedValue(answer(401));
        await saveLogDrain(input, { allowPrivate: false });
        expect(configuredRequest.mock.lastCall![2]).toEqual({ allowPrivate: true });
        await saveLogDrain(
            { ...input, config: { ...loki, url: "https://other.example.com" } },
            { allowPrivate: false }
        );
        expect(configuredRequest.mock.lastCall![2]).toEqual({ allowPrivate: false });
    });
});
