import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";

const VENUE = "0196f1d2-0000-7000-8000-000000000001";

class Refusal extends Error {
    constructor(
        readonly key: string,
        readonly values?: Record<string, unknown>
    ) {
        super(key);
    }
}

type Run = Record<string, unknown> & { id: string; parts: string[]; received: number; status: string };

/** Only what the import run reads and writes: one run table, the venue lookup and the key table. */
const db = vi.hoisted(() => {
    const state = { runs: [] as Run[], venues: [] as { id: string; taxRates: unknown }[], seq: 0 };
    const find = (where: Record<string, unknown>) => state.runs.find((r) => Object.entries(where).every(([k, v]) => r[k] === v));
    const prisma = {
        hospitalityVenue: {
            findUnique: vi.fn(async ({ where }: { where: { id: string } }) => state.venues.find((v) => v.id === where.id) ?? null),
            findFirst: vi.fn(async ({ where }: { where: { id: string } }) => state.venues.find((v) => v.id === where.id) ?? null)
        },
        hospitalityImportRun: {
            findUnique: vi.fn(async ({ where }: { where: { id: string } }) => {
                const run = find({ id: where.id });
                return run ? { ...run, parts: [...run.parts] } : null;
            }),
            findFirst: vi.fn(async ({ where }: { where: { venueId: string; status: { not?: string; in?: string[] } } }) => {
                const runs = state.runs.filter((r) => r.venueId === where.venueId && (where.status.in ? where.status.in.includes(r.status) : r.status !== where.status.not));
                const run = runs.sort((a, b) => (b.at as Date).getTime() - (a.at as Date).getTime())[0];
                return run ? { ...run, parts: [...run.parts] } : null;
            }),
            create: vi.fn(async ({ data }: { data: Record<string, unknown> }) => {
                const run: Run = {
                    id: `0196f1d2-0000-7000-8000-${String(++state.seq).padStart(12, "0")}`,
                    status: "uploading",
                    received: 0,
                    parts: [],
                    at: new Date(),
                    committedAt: null,
                    undoneAt: null,
                    summary: null,
                    menuChangeId: null,
                    ...data
                };
                state.runs.push(run);
                return { ...run };
            }),
            updateMany: vi.fn(async ({ where, data }: { where: Record<string, unknown>; data: Record<string, unknown> }) => {
                const run = find(where);
                if (!run) return { count: 0 };
                for (const [k, v] of Object.entries(data)) {
                    if (v && typeof v === "object" && "push" in v) run.parts.push((v as { push: string }).push);
                    else if (v && typeof v === "object" && "increment" in v) run[k] = (run[k] as number) + (v as { increment: number }).increment;
                    else run[k] = v;
                }
                return { count: 1 };
            }),
            update: vi.fn(async ({ where, data }: { where: { id: string }; data: Record<string, unknown> }) => Object.assign(find({ id: where.id })!, data))
        },
        hospitalityImportKey: { findMany: vi.fn(async () => []), deleteMany: vi.fn(async () => ({ count: 0 })), updateMany: vi.fn(async () => ({ count: 0 })) },
        $transaction: vi.fn(async (work: (tx: unknown) => Promise<unknown>) => work(prisma))
    };
    return { state, prisma, publish: vi.fn(), removeStation: vi.fn(), removeServer: vi.fn(), undoMenu: vi.fn() };
});

vi.mock("@polaris-app/hospitality/src/lib/shelf", () => ({ venueOnShelf: vi.fn() }));
vi.mock("@polaris/db", () => ({ prisma: db.prisma, Prisma: {} }));
vi.mock("@polaris-app/hospitality/src/lib/outcome", () => ({ HospitalityRefusal: Refusal }));
vi.mock("@polaris-app/hospitality/src/lib/live", () => ({ publishHospitalityChange: db.publish }));
vi.mock("@polaris-app/hospitality/src/lib/audit", () => ({ audit: vi.fn(), ownVenue: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/staff", () => ({ addServer: vi.fn(), removeServer: db.removeServer }));
vi.mock("@polaris-app/hospitality/src/lib/stations", () => ({ loadStations: vi.fn(), saveStation: vi.fn(), removeStation: db.removeStation }));
vi.mock("@polaris-app/hospitality/src/lib/customers", () => ({ importCustomers: vi.fn() }));
vi.mock("@polaris-app/hospitality/src/lib/menu-transfer", () => ({ undoMenuImport: db.undoMenu }));
vi.mock("@polaris-app/hospitality/src/lib/i18n", () => ({ hospitalityT: (key: string) => key }));

const runs = await import("@polaris-app/hospitality/src/lib/pos-import");
const { partText, signatureDigest } = await import("@polaris-app/hospitality/src/lib/mcp-import-tools");

const actor = { id: "user-1", name: "Ana", device: false } as never;
const refusal = (key: string) => expect.objectContaining({ key });

beforeEach(() => {
    db.state.seq = 0;
    db.state.runs = [];
    db.state.venues = [{ id: VENUE, taxRates: null }];
    db.removeStation.mockReset();
    db.removeServer.mockReset();
    db.undoMenu.mockReset();
    db.publish.mockReset();
});

describe("createRun", () => {
    it("opens a run waiting for its parts", async () => {
        const run = await runs.createRun(VENUE, "generic", 3, actor);
        expect(run).toMatchObject({ venueId: VENUE, status: "uploading", received: 0, total: 3, summary: null });
    });

    it("refuses a part count outside 1..40 and a venue that does not exist", async () => {
        await expect(runs.createRun(VENUE, "generic", 0, actor)).rejects.toEqual(refusal("posImport.file"));
        await expect(runs.createRun(VENUE, "generic", 41, actor)).rejects.toEqual(refusal("posImport.file"));
        await expect(runs.createRun(VENUE, "generic", 1.5, actor)).rejects.toEqual(refusal("posImport.file"));
        await expect(runs.createRun("0196f1d2-0000-7000-8000-000000000999", "generic", 1, actor)).rejects.toEqual(refusal("posImport.gone"));
        expect(db.state.runs).toHaveLength(0);
    });
});

describe("appendChunk", () => {
    it("takes the parts in order and ignores one sent again", async () => {
        const { id } = await runs.createRun(VENUE, "generic", 3, actor);
        expect((await runs.appendChunk(id, 0, "a", actor)).received).toBe(1);
        expect((await runs.appendChunk(id, 0, "a", actor)).received).toBe(1);
        expect((await runs.appendChunk(id, 1, "b", actor)).received).toBe(2);
        expect(db.state.runs[0]!.parts).toEqual(["a", "b"]);
    });

    it("refuses a part ahead of the next one, naming the one that is due", async () => {
        const { id } = await runs.createRun(VENUE, "generic", 3, actor);
        await runs.appendChunk(id, 0, "a", actor);
        await expect(runs.appendChunk(id, 2, "c", actor)).rejects.toMatchObject({ key: "posImport.chunk", values: { index: 3, expected: 2 } });
        await expect(runs.appendChunk(id, 3, "d", actor)).rejects.toEqual(refusal("posImport.chunk"));
        await expect(runs.appendChunk(id, -1, "d", actor)).rejects.toEqual(refusal("posImport.chunk"));
        expect(db.state.runs[0]!.parts).toEqual(["a"]);
    });

    it("refuses a part longer than the limit, an unknown run and a run past uploading", async () => {
        const { id } = await runs.createRun(VENUE, "generic", 2, actor);
        await expect(runs.appendChunk(id, 0, "x".repeat(1_000_001), actor)).rejects.toEqual(refusal("posImport.file"));
        await expect(runs.appendChunk("0196f1d2-0000-7000-8000-000000000999", 0, "a", actor)).rejects.toEqual(refusal("posImport.gone"));
        db.state.runs[0]!.status = "committed";
        await expect(runs.appendChunk(id, 0, "a", actor)).rejects.toEqual(refusal("posImport.done"));
    });

    it("answers the run as it stands when a racing copy already moved it on", async () => {
        const { id } = await runs.createRun(VENUE, "generic", 2, actor);
        db.prisma.hospitalityImportRun.updateMany.mockImplementationOnce(async () => {
            db.state.runs[0]!.parts.push("a");
            db.state.runs[0]!.received = 1;
            return { count: 0 };
        });
        expect((await runs.appendChunk(id, 0, "a", actor)).received).toBe(1);
        expect(db.state.runs[0]!.parts).toEqual(["a"]);
    });
});

describe("previewRun and commitRun", () => {
    it("refuses to read a file whose parts have not all arrived", async () => {
        const { id } = await runs.createRun(VENUE, "generic", 2, actor);
        await runs.appendChunk(id, 0, "a", actor);
        await expect(runs.previewRun(id, null, actor)).rejects.toEqual(refusal("posImport.notReady"));
        await expect(runs.commitRun(id, { areaId: null, signature: "s", choices: {} }, actor)).rejects.toEqual(refusal("posImport.notReady"));
    });

    it("refuses a file that is neither a bundle nor sheets", async () => {
        const { id } = await runs.createRun(VENUE, "generic", 1, actor);
        await runs.appendChunk(id, 0, "not an export", actor);
        await expect(runs.previewRun(id, null, actor)).rejects.toEqual(refusal("posImport.file"));
    });

    it("answers a commit sent again after the run applied with its summary, creating nothing", async () => {
        const { id } = await runs.createRun(VENUE, "generic", 1, actor);
        const summary = { added: 4, repriced: 1, skipped: 2, stations: 1, staff: 3, customers: 5 };
        Object.assign(db.state.runs[0]!, { status: "committed", summary, received: 1, parts: ["x"] });
        const calls = db.prisma.hospitalityImportRun.updateMany.mock.calls.length;
        expect(await runs.commitRun(id, { areaId: null, signature: "other", choices: {} }, actor)).toEqual(summary);
        expect(db.prisma.hospitalityImportRun.updateMany.mock.calls.length).toBe(calls);
    });

    it("refuses a commit on a run that was undone", async () => {
        const { id } = await runs.createRun(VENUE, "generic", 1, actor);
        Object.assign(db.state.runs[0]!, { status: "undone", received: 1, parts: ["x"] });
        await expect(runs.commitRun(id, { areaId: null, signature: "s", choices: {} }, actor)).rejects.toEqual(refusal("posImport.done"));
    });
});

describe("undoRun", () => {
    it("refuses a run still uploading or already undone", async () => {
        const { id } = await runs.createRun(VENUE, "generic", 1, actor);
        await expect(runs.undoRun(id, actor)).rejects.toEqual(refusal("posImport.notReady"));
        db.state.runs[0]!.status = "undone";
        await expect(runs.undoRun(id, actor)).rejects.toEqual(refusal("posImport.done"));
    });

    it("removes what the run made and keeps a station that is in use", async () => {
        const { id } = await runs.createRun(VENUE, "generic", 1, actor);
        Object.assign(db.state.runs[0]!, { status: "committed", menuChangeId: "change-1", created: { station: ["s1", "s2"], staff: ["p1"] } });
        db.undoMenu.mockResolvedValue({ removed: 3, kept: 1 });
        db.removeStation.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Refusal("stations.inUse"));
        expect(await runs.undoRun(id, actor)).toEqual({ removed: 5, kept: 2 });
        expect(db.removeServer).toHaveBeenCalledWith(VENUE, "p1", actor);
        expect(db.state.runs[0]!.status).toBe("undone");
        expect(db.publish).toHaveBeenCalledOnce();
        await expect(runs.undoRun(id, actor)).rejects.toEqual(refusal("posImport.done"));
    });

    it("puts the run back to applied when undoing fails part way", async () => {
        const { id } = await runs.createRun(VENUE, "generic", 1, actor);
        Object.assign(db.state.runs[0]!, { status: "committed", created: { station: [], staff: ["p1"] } });
        db.removeServer.mockRejectedValue(new Error("socket closed"));
        await expect(runs.undoRun(id, actor)).rejects.toThrow("socket closed");
        expect(db.state.runs[0]!.status).toBe("committed");
    });
});

describe("latestRun", () => {
    it("answers null for a venue that has not imported anything past its upload", async () => {
        expect(await runs.latestRun(VENUE, actor)).toBeNull();
        await runs.createRun(VENUE, "generic", 1, actor);
        expect(await runs.latestRun(VENUE, actor)).toBeNull();
    });

    it("answers the newest run that got past its upload, skipping one still uploading", async () => {
        await runs.createRun(VENUE, "maitre", 1, actor);
        await runs.createRun(VENUE, "numier", 1, actor);
        await runs.createRun(VENUE, "generic", 1, actor);
        Object.assign(db.state.runs[0]!, { status: "undone", at: new Date("2026-01-01T10:00:00Z") });
        Object.assign(db.state.runs[1]!, { status: "committed", at: new Date("2026-01-02T10:00:00Z") });
        Object.assign(db.state.runs[2]!, { at: new Date("2026-01-03T10:00:00Z") });
        expect(await runs.latestRun(VENUE, actor)).toMatchObject({ id: db.state.runs[1]!.id, status: "committed", source: "numier" });
    });
});

describe("MCP part helpers", () => {
    it("gives every text part but the last its line break back", () => {
        expect(partText("a,b", "text", 0, 3)).toBe("a,b\n");
        expect(partText("c,d", undefined, 1, 3)).toBe("c,d\n");
        expect(partText("e,f", "text", 2, 3)).toBe("e,f");
        expect(partText("a,b", "text", 0, 1)).toBe("a,b");
    });

    it("decodes a base64 part to its exact bytes, with no line break added", () => {
        const raw = "Café;1,50\r\nTé";
        expect(partText(Buffer.from(raw, "utf8").toString("base64"), "base64", 0, 2)).toBe(raw);
    });

    it("digests a signature to 64 hex characters, the same for the same input", () => {
        const long = "x".repeat(50_000);
        expect(signatureDigest(long)).toMatch(/^[0-9a-f]{64}$/);
        expect(signatureDigest(long)).toBe(createHash("sha256").update(long).digest("hex"));
        expect(signatureDigest(long)).not.toBe(signatureDigest(`${long}y`));
    });
});

describe("a run cut off half way", () => {
    const cutOff = async (status: string, beat: Date | null) => {
        const { id } = await runs.createRun(VENUE, "generic", 1, actor);
        await runs.appendChunk(id, 0, "a", actor);
        Object.assign(db.state.runs.find((r) => r.id === id)!, { status, committedAt: beat, created: { station: ["s1"], staff: ["p1"] } });
        return id;
    };

    it("can be run again once a commit has stopped moving", async () => {
        const id = await cutOff("committing", new Date(Date.now() - 60 * 60_000));
        expect((await runs.readRun(id, actor)).status).toBe("uploading");
    });

    it("is left alone while its commit is still moving", async () => {
        const id = await cutOff("committing", new Date());
        expect((await runs.readRun(id, actor)).status).toBe("committing");
    });

    it("hands what it had made to the run that replaces it", async () => {
        await cutOff("committing", new Date(Date.now() - 60 * 60_000));
        const next = await runs.createRun(VENUE, "generic", 1, actor);
        expect(db.state.runs.find((r) => r.id === next.id)!.created).toEqual({ station: ["s1"], staff: ["p1"] });
    });
});
