/**
 * Putting a copy back: the run says what it is doing and what came back, a volume's
 * archive is streamed into its container, and a restore cut short is closed as failed.
 */

import { Readable } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
    updates: [] as { where: unknown; data: Record<string, unknown> }[],
    closed: [] as { where: { type?: unknown }; data: Record<string, unknown> }[],
    ran: [] as string[][],
    written: null as { path: string; size: number; held: number } | null,
    arrives: (sent: number) => sent,
    stream: null as unknown as () => ReadableStream<Uint8Array>,
    size: 0,
    files: "3",
    unpack: 0,
    disposed: 0
}));

const resource = {
    id: "res",
    ownerId: "owner",
    kind: "deploy-volume",
    selector: "volume:vol-1",
    name: "uploads",
    config: null
};
vi.mock("@polaris/db", () => ({
    Prisma: {},
    prisma: {
        recoveryPointCopy: {
            findFirst: async () => ({
                path: "uploads/copy.tar.gz",
                sizeBytes: BigInt(state.size),
                status: "available",
                sealedWith: null,
                destination: { id: "nas", name: "NAS", kind: "connection", connectionId: "c", hostId: null, basePath: "" },
                point: { id: "point", metadata: "{}", resource }
            })
        },
        recoveryPoint: { updateMany: async () => ({ count: 0 }) },
        backupJob: {
            create: async () => ({ id: "job" }),
            findMany: async () => [],
            update: async (entry: (typeof state.updates)[number]) => state.updates.push(entry),
            updateMany: async (entry: (typeof state.closed)[number]) => state.closed.push(entry)
        }
    }
}));
vi.mock("@/lib/backups/destination", async (original) => ({
    ...(await original<typeof import("@/lib/backups/destination")>()),
    openDestination: async () => ({
        get: async () => state.stream(),
        dispose: async () => void (state.disposed += 1)
    })
}));
vi.mock("@/lib/deploy-volume-service", () => ({
    volumeRuntime: async () => ({ container: "svc", target: {}, volume: { name: "uploads", mountPath: "/data" } })
}));
vi.mock("@/lib/deploy/runtime", () => ({
    getPorts: async () => ({
        runIn: async (_container: string, argv: string[]) => {
            state.ran.push(argv);
            const script = argv[2] ?? "";
            if (script.startsWith("wc")) return { code: 0, output: `${state.arrives(state.written!.held)}\n` };
            if (script.startsWith("tar -xzf")) return { code: state.unpack, output: "no space left" };
            if (script.startsWith("tar -tzf")) return { code: 0, output: `${state.files}\n` };
            return { code: 0, output: "" };
        },
        ...(true
            ? {
                  writeFile: async (_container: string, path: string, body: Readable, size: number) => {
                      let held = 0;
                      for await (const chunk of body) held += (chunk as Buffer).length;
                      state.written = { path, size, held };
                  }
              }
            : {}),
        dispose: async () => undefined
    })
}));

const { restoreCopy } = await import("@/lib/backups/manage");
const { closeAbandonedRuns } = await import("@/lib/backups/runs");
const { parseProgress } = await import("@/lib/backups/progress");

const bytes = (size: number) =>
    new ReadableStream<Uint8Array>({
        start(controller) {
            for (let left = size; left > 0; left -= 65_536)
                controller.enqueue(new Uint8Array(Math.min(left, 65_536)));
            controller.close();
        }
    });
const last = () => state.updates.at(-1)!.data;
const progress = () =>
    parseProgress(state.updates.filter((entry) => entry.data.progress).at(-1)!.data.progress as string)!;

beforeEach(() => {
    Object.assign(state, {
        updates: [],
        closed: [],
        ran: [],
        written: null,
        arrives: (sent: number) => sent,
        size: 300_000,
        files: "3",
        unpack: 0,
        disposed: 0,
        stream: () => bytes(300_000)
    });
});

describe("putting a volume's copy back", () => {
    it("streams it in whole, unpacks it, and says how many files came back", async () => {
        await restoreCopy("owner", "copy", "owner");
        expect(state.written).toMatchObject({ size: 300_000, held: 300_000 });
        expect(state.ran.map((argv) => argv[2])).toEqual([
            'wc -c < "$1"',
            'tar -xzf "$1" -C "$2"',
            'tar -tzf "$1" | grep -vc "/$"',
            "--"
        ]);
        expect(last()).toMatchObject({ status: "succeeded", bytes: 300_000n });
        expect(progress().steps.map((step) => step.code)).toEqual([
            "fetching",
            "fetched",
            "restoring",
            "restored"
        ]);
        expect(progress().restored).toMatchObject({ unit: "files", count: 3 });
        expect(state.disposed).toBe(1);
    });

    it("changes nothing when the archive did not arrive whole", async () => {
        state.arrives = (sent) => sent - 1;
        await expect(restoreCopy("owner", "copy", "owner")).rejects.toThrow(/did not arrive whole/);
        expect(state.ran.some((argv) => argv[2]?.startsWith("tar"))).toBe(false);
        // The part that did arrive is cleared out of the container.
        expect(state.ran.at(-1)).toEqual(["rm", "-f", "--", state.written!.path]);
        expect(last()).toMatchObject({ status: "failed" });
        expect(progress().steps.at(-1)!.code).toBe("restoreFailed");
    });

    it("lets go of the destination and records it when the copy breaks off while it is read", async () => {
        state.stream = () =>
            new ReadableStream<Uint8Array>({
                pull(controller) {
                    controller.error(new Error("connection reset"));
                }
            });
        await expect(restoreCopy("owner", "copy", "owner")).rejects.toThrow("connection reset");
        expect(state.disposed).toBe(1);
        expect(state.ran).toEqual([]);
        expect(last()).toMatchObject({ status: "failed", error: "connection reset" });
    });

    it("is still a restore when the files could not be counted", async () => {
        state.files = "";
        await restoreCopy("owner", "copy", "owner");
        expect(last()).toMatchObject({ status: "succeeded" });
        expect(progress().restored).toBeUndefined();
    });
});

it("closes a restore the process left behind, like a backup", async () => {
    await closeAbandonedRuns();
    expect(state.closed.map((entry) => entry.where.type)).toContainEqual({ in: ["backup", "restore"] });
});
