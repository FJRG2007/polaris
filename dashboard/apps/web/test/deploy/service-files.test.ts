import { beforeEach, describe, expect, it, vi } from "vitest";

interface Row {
    id: string;
    scopeType: string;
    scopeId: string;
    key: string;
    isSecret: boolean;
    value: string | null;
    encryptedValue: Uint8Array | null;
    valueNonce: Uint8Array | null;
    valueKeyId: string | null;
}
const rows = vi.hoisted(() => [] as Row[]);
const volumes = vi.hoisted(() => [] as { mountPath: string }[]);
const matches = (row: Row, where: Partial<Row>) =>
    Object.entries(where).every(([key, value]) => row[key as keyof Row] === value);

vi.mock("@polaris/db", () => ({
    prisma: {
        envVar: {
            findMany: async ({ where }: { where: Partial<Row> }) =>
                rows
                    .filter((row) => matches(row, where))
                    .sort((a, b) => a.key.localeCompare(b.key)),
            findFirst: async ({ where }: { where: Partial<Row> }) =>
                rows.find((row) => matches(row, where)) ?? null,
            count: async ({ where }: { where: Partial<Row> }) =>
                rows.filter((row) => matches(row, where)).length,
            create: async ({ data }: { data: Omit<Row, "id"> }) =>
                rows.push({ ...data, id: `id-${rows.length}` }),
            update: async ({ where, data }: { where: { id: string }; data: Partial<Row> }) =>
                Object.assign(rows.find((row) => row.id === where.id)!, data)
        },
        volume: {
            findFirst: async ({ where }: { where: { mountPath: string } }) =>
                volumes.find((volume) => volume.mountPath === where.mountPath) ?? null
        }
    }
}));
vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_MASTER_KEY: "k" }) }));
vi.mock("@polaris/storage", () => ({
    encryptSecret: (value: string) => ({
        ciphertext: Buffer.from(value).reverse(),
        nonce: Buffer.from("n"),
        keyId: "1"
    }),
    decryptSecret: ({ ciphertext }: { ciphertext: Buffer }) =>
        Buffer.from(ciphertext).reverse().toString()
}));
const capture = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/lib/restore-points/service", () => ({
    capture,
    restoreKeys: { env: (scope: string, id: string) => `${scope}:${id}` }
}));

const files = await import("@/lib/deploy/service-files");
const { filePathProblem, saveServiceFileSchema } = await import(
    "@/lib/deploy/service-files-schema"
);

const save = (input: Partial<Parameters<typeof files.saveServiceFile>[0]>) =>
    files.saveServiceFile({
        applicationId: "app",
        path: "/etc/app.yml",
        content: "a: 1",
        isSecret: false,
        ...input
    });

beforeEach(() => {
    rows.length = 0;
    volumes.length = 0;
    capture.mockClear();
});

describe("where a file may go", () => {
    it.each(["/etc/nginx/nginx.conf", "/app/.env"])("takes %s", (path) =>
        expect(filePathProblem(path)).toBeNull()
    );
    it.each(["", "/", "etc/x", "/etc/", "/a//b", "/a/../b", "/a b", "/a:ro", "/a$B", "/proc/x"])(
        "refuses %j",
        (path) => expect(filePathProblem(path)).toBe("path")
    );
    it("refuses what is not text or is too large", () => {
        const base = {
            applicationId: "0190a1b2-0000-7000-8000-000000000000",
            path: "/x",
            isSecret: false
        };
        const ok = (content: string) =>
            saveServiceFileSchema.safeParse({ ...base, content }).success;
        expect(ok("ñ\n")).toBe(true);
        expect(ok("a\u0000b")).toBe(false);
        expect(ok("x".repeat(256 * 1024 + 1))).toBe(false);
    });
});

describe("a service's files", () => {
    it("reach the plan with their contents, secret or not", async () => {
        await save({});
        await save({ path: "/etc/key.pem", content: "KEY\n", isSecret: true });
        expect(rows[1]).toMatchObject({ isSecret: true, value: null });
        expect(await files.filesForPlan("app")).toEqual([
            { path: "/etc/app.yml", content: "a: 1" },
            { path: "/etc/key.pem", content: "KEY\n" }
        ]);
        expect(await files.listServiceFiles("app")).toMatchObject([
            { path: "/etc/app.yml", bytes: 4 },
            { path: "/etc/key.pem", bytes: null, isSecret: true }
        ]);
        expect(capture).toHaveBeenCalledWith("env", "file:app");
    });

    it("keep their contents when only the path or the secrecy changes", async () => {
        await save({ content: "KEY", isSecret: true });
        await save({ fileId: rows[0]!.id, path: "/etc/b", content: undefined });
        expect(await files.filesForPlan("app")).toEqual([{ path: "/etc/b", content: "KEY" }]);
    });

    it("refuse a path already used by a file or a volume", async () => {
        await save({});
        volumes.push({ mountPath: "/data" });
        await expect(save({})).rejects.toMatchObject({ code: "taken" });
        await expect(save({ path: "/data" })).rejects.toMatchObject({ code: "volume" });
        await expect(save({ fileId: "other", path: "/z" })).rejects.toMatchObject({ code: "gone" });
    });

    it("stop a deploy that would start on a file with no contents", async () => {
        await save({ isSecret: true });
        rows[0]!.encryptedValue = null;
        await expect(files.filesForPlan("app")).rejects.toThrow("/etc/app.yml");
    });
});
