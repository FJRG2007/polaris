/**
 * Bringing a venue over from another point of sale (Maitre, Numier, or any
 * spreadsheet). A run is uploaded in ordered parts, previewed, committed once
 * and undone once. Every code the old program used is remembered per venue
 * and source in HospitalityImportKey, so the same file committed again
 * matches what it already made instead of adding it twice.
 */

import { z } from "zod";
import type { Actor } from "./audit";
import { createHash } from "node:crypto";
import { audit, ownVenue } from "./audit";
import { venueOnShelf } from "./shelf";
import * as transfer from "./menu-transfer";
import { Prisma, prisma } from "@polaris/db";
import { importCustomers } from "./customers";
import { HospitalityRefusal } from "./outcome";
import type * as mb from "../model/menu-bundle";
import { readRates } from "../model/tax-presets";
import { publishHospitalityChange } from "./live";
import { addServer, removeServer } from "./staff";
import * as pos from "../model/pos-import/bundle";
import { staffInput } from "../model/order-schemas";
import * as adapters from "../model/pos-import/adapters";
import { loadStations, removeStation, saveStation } from "./stations";
import { POS_IMPORT_MAX_CHUNK, POS_IMPORT_MAX_CHUNKS } from "../model/pos-import/requests";

export { POS_IMPORT_MAX_CHUNK, POS_IMPORT_MAX_CHUNKS };

type CreatedEntity = "room" | "table" | "station" | "staff" | "customer";
type Created = Record<CreatedEntity, string[]>;
const NOTHING_CREATED: Created = { room: [], table: [], station: [], staff: [], customer: [] };

/** Where a run stands: uploading until every chunk is in, then committing, committed, and undoing or undone if it is reverted. */
export type PosRunStatus = "uploading" | "committing" | "committed" | "undoing" | "undone";

export interface PosImportRun {
    readonly id: string;
    readonly venueId: string;
    readonly source: pos.PosSource;
    readonly status: PosRunStatus;
    readonly received: number;
    readonly total: number;
    readonly at: Date;
    readonly committedAt: Date | null;
    readonly undoneAt: Date | null;
    readonly summary: PosCommitSummary | null;
}

export interface PosPreview {
    readonly menu: transfer.ImportPreview;
    readonly counts: { readonly stations: number; readonly staff: number; readonly customers: number };
    readonly issues: adapters.PosRowIssue[];
    readonly unread: adapters.PosRead["unread"];
}

export interface PosCommitSummary {
    readonly added: number;
    readonly repriced: number;
    readonly skipped: number;
    readonly stations: number;
    readonly staff: number;
    readonly customers: number;
}

export interface PosCommitOptions {
    readonly areaId: string | null;
    readonly signature: string;
    readonly choices: Readonly<Record<string, mb.ImportAction>>;
    readonly mappings?: pos.PosMappings;
}

/** A commit or undo with no progress for this long was cut off (a restart, a crash). */
const STALE_MS = 10 * 60_000;

const runSelect = {
    id: true,
    venueId: true,
    source: true,
    status: true,
    received: true,
    total: true,
    at: true,
    committedAt: true,
    undoneAt: true,
    summary: true
} as const;

type RunRow = Prisma.HospitalityImportRunGetPayload<{ select: typeof runSelect }>;

function toRun(row: RunRow): PosImportRun {
    const summary = row.summary && typeof row.summary === "object" && "added" in row.summary ? (row.summary as unknown as PosCommitSummary) : null;
    return { ...row, source: row.source as pos.PosSource, status: row.status as PosRunStatus, summary };
}

async function runOrRefuse(runId: string, actor: Actor) {
    const run = await prisma.hospitalityImportRun.findUnique({ where: { id: runId }, select: { ...runSelect, parts: true, menuChangeId: true, created: true } });
    if (!run) throw new HospitalityRefusal("posImport.gone");
    ownVenue(actor, run.venueId);
    // Also refuses another organization's run, and moves the work to that venue's catalog.
    await venueOnShelf(actor, run.venueId);
    return release(run);
}

/**
 * A run cut off half way goes back to where it can be run again: a commit to
 * uploading (its file is still there), an undo to committed. While a run works,
 * `committedAt` (or `undoneAt`) holds the last time it moved on.
 */
async function release<T extends { id: string; status: string; committedAt: Date | null; undoneAt: Date | null }>(run: T): Promise<T> {
    if (run.status !== "committing" && run.status !== "undoing") return run;
    const field = run.status === "committing" ? "committedAt" : "undoneAt";
    const beat = run[field];
    if (beat && Date.now() - beat.getTime() < STALE_MS) return run;
    const back = { status: run.status === "committing" ? "uploading" : "committed", [field]: null };
    // Only the state that was read is moved: a run that beat in between stays.
    const moved = await prisma.hospitalityImportRun.updateMany({ where: { id: run.id, status: run.status, [field]: beat }, data: back });
    return moved.count === 0 ? run : { ...run, ...back };
}

/** A stable id for a code that was never imported: the same file on the same venue always lands on the same row. */
export function derivedId(source: string, venueId: string, entity: string, code: string): string {
    const h = createHash("sha256").update(`${source}|${venueId}|${entity}|${code}`).digest("hex");
    const variant = ((parseInt(h[16]!, 16) & 0x3) | 0x8).toString(16);
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-${variant}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** Reads the run's file: a Polaris import bundle, or the person's sheets with the columns they mapped. */
function readFile(text: string): adapters.PosRead {
    const bundle = pos.readPosImport(text);
    if (bundle) return { bundle, issues: [], unread: {} };
    try {
        const sheets = adapters.posSourceInputSchema.safeParse(JSON.parse(text));
        if (sheets.success) return adapters.readPosSheets(sheets.data);
    } catch {
        // Not JSON at all: refused below like any other unreadable file.
    }
    throw new HospitalityRefusal("posImport.file");
}

async function keyTable(venueId: string, source: string): Promise<Map<string, string>> {
    const rows = await prisma.hospitalityImportKey.findMany({ where: { venueId, source }, select: { entity: true, code: true, targetId: true } });
    return new Map(rows.map((r) => [`${r.entity}|${r.code}`, r.targetId]));
}

async function fallbackBp(venueId: string): Promise<number> {
    const venue = await prisma.hospitalityVenue.findUnique({ where: { id: venueId }, select: { taxRates: true } });
    if (!venue) throw new HospitalityRefusal("posImport.gone");
    return readRates(venue.taxRates)?.standard ?? 1000;
}

export async function createRun(venueId: string, source: pos.PosSource, chunkCount: number, actor: Actor): Promise<PosImportRun> {
    ownVenue(actor, venueId);
    const venue = await prisma.hospitalityVenue.findUnique({ where: { id: venueId }, select: { id: true } });
    if (!venue) throw new HospitalityRefusal("posImport.gone");
    await venueOnShelf(actor, venueId);
    if (!Number.isInteger(chunkCount) || chunkCount < 1 || chunkCount > POS_IMPORT_MAX_CHUNKS) throw new HospitalityRefusal("posImport.file");
    // What a commit that never finished had already made is taken over, so this run's Undo covers it.
    const unfinished = await prisma.hospitalityImportRun.findFirst({
        where: { venueId, source, status: { in: ["uploading", "committing"] } },
        orderBy: { at: "desc" },
        select: { id: true, status: true, committedAt: true, undoneAt: true, created: true, menuChangeId: true }
    });
    const left = unfinished ? await release(unfinished) : null;
    const taken = left?.status === "uploading" ? left : null;
    const row = await prisma.hospitalityImportRun.create({
        data: {
            venueId,
            source,
            total: chunkCount,
            actorId: actor.device ? null : actor.id,
            actorName: actor.name,
            created: (taken?.created ?? NOTHING_CREATED) as Prisma.InputJsonValue,
            menuChangeId: taken?.menuChangeId ?? null
        },
        select: runSelect
    });
    return toRun(row);
}

/**
 * Adds part `index` (counted from 0). A part already received is ignored, so a
 * retried request is harmless; a part ahead of the next expected one is refused.
 */
export async function appendChunk(runId: string, index: number, text: string, actor: Actor): Promise<PosImportRun> {
    const run = await runOrRefuse(runId, actor);
    if (run.status !== "uploading") throw new HospitalityRefusal("posImport.done");
    if (text.length > POS_IMPORT_MAX_CHUNK) throw new HospitalityRefusal("posImport.file");
    if (!Number.isInteger(index) || index < 0 || index >= run.total) throw new HospitalityRefusal("posImport.chunk", { index: index + 1, expected: run.received + 1 });
    if (index < run.received) return toRun(run);
    if (index > run.received) throw new HospitalityRefusal("posImport.chunk", { index: index + 1, expected: run.received + 1 });
    // Only the part that is next moves the run on: two copies of it racing push it once.
    const moved = await prisma.hospitalityImportRun.updateMany({
        where: { id: runId, status: "uploading", received: index },
        data: { parts: { push: text }, received: { increment: 1 } }
    });
    if (moved.count === 0) return readRun(runId, actor);
    return toRun({ ...run, received: index + 1 });
}

export async function readRun(runId: string, actor: Actor): Promise<PosImportRun> {
    return toRun(await runOrRefuse(runId, actor));
}

/** The venue's most recent import that got past its upload, for the settings screen's "last import" and its undo; null when there is none. */
export async function latestRun(venueId: string, actor: Actor): Promise<PosImportRun | null> {
    ownVenue(actor, venueId);
    const row = await prisma.hospitalityImportRun.findFirst({
        where: { venueId, status: { not: "uploading" } },
        orderBy: { at: "desc" },
        select: runSelect
    });
    return row ? toRun(await release(row)) : null;
}

async function readyRun(runId: string, actor: Actor) {
    const run = await runOrRefuse(runId, actor);
    if (run.status !== "uploading") throw new HospitalityRefusal("posImport.done");
    if (run.received < run.total) throw new HospitalityRefusal("posImport.notReady");
    return { run, read: readFile(run.parts.join("")) };
}

/** The station key each imported station's code goes to: a mapped existing station, or the one this import makes. */
async function stationKeysFor(venueId: string, bundle: pos.PosImport, mappings: pos.PosMappings, keyOf: pos.KeyOf): Promise<Map<string, string>> {
    const stations = await loadStations(prisma, venueId);
    const byId = new Map(stations.map((s) => [s.id, s.key]));
    const keys = new Set(stations.map((s) => s.key));
    const out = new Map<string, string>();
    for (const s of bundle.stations) {
        const mapped = mappings.stations[s.code];
        const key = mapped && keys.has(mapped) ? mapped : byId.get(keyOf("station", s.code));
        if (key) out.set(s.code, key);
    }
    return out;
}

async function menuFor(run: { venueId: string; source: string }, bundle: pos.PosImport, mappings: pos.PosMappings) {
    const known = await keyTable(run.venueId, run.source);
    const keyOf: pos.KeyOf = (entity, code) => known.get(`${entity}|${code}`) ?? derivedId(run.source, run.venueId, entity, code);
    const stationKeys = await stationKeysFor(run.venueId, bundle, mappings, keyOf);
    const menu = pos.toMenuBundle(bundle, keyOf, { mappings, fallbackBp: await fallbackBp(run.venueId), stationKeys });
    return { known, keyOf, menu };
}

export async function previewRun(runId: string, areaId: string | null, actor: Actor, mappings: pos.PosMappings = { taxes: {}, stations: {} }): Promise<PosPreview> {
    const { run, read } = await readyRun(runId, actor);
    const { known, menu } = await menuFor(run, read.bundle, mappings);
    const fresh = (entity: string, codes: readonly string[]) => codes.filter((c) => !known.has(`${entity}|${c}`)).length;
    return {
        menu: await transfer.previewMenuImport(menu, { venueId: run.venueId, areaId }),
        counts: {
            stations: fresh("station", read.bundle.stations.filter((s) => !mappings.stations[s.code]).map((s) => s.code)),
            staff: fresh("staff", read.bundle.staff.map((s) => s.code)),
            customers: fresh("customer", read.bundle.customers.map((c) => c.code))
        },
        issues: read.issues,
        unread: read.unread
    };
}

async function remember(venueId: string, source: string, runId: string, entity: string, entries: readonly (readonly [string, string])[]) {
    for (const [code, targetId] of entries) {
        await prisma.hospitalityImportKey.upsert({
            where: { venueId_source_entity_code: { venueId, source, entity, code } },
            create: { venueId, source, entity, code, targetId, runId },
            update: { targetId, runId }
        });
    }
}

/**
 * Commits the run as previewed. Codes already imported are matched, not added
 * again, so a commit that failed half way can simply be run again. A run
 * already committed answers its summary again and creates nothing.
 */
export async function commitRun(runId: string, options: PosCommitOptions, actor: Actor): Promise<PosCommitSummary> {
    const done = toRun(await runOrRefuse(runId, actor));
    if (done.status === "committed" && done.summary) return done.summary;
    const { run, read } = await readyRun(runId, actor);
    const claimed = await prisma.hospitalityImportRun.updateMany({ where: { id: runId, status: "uploading" }, data: { status: "committing", committedAt: new Date() } });
    if (claimed.count === 0) throw new HospitalityRefusal("posImport.done");
    try {
        const summary = await commitClaimed(run, read.bundle, options, actor);
        return summary;
    } catch (error) {
        await prisma.hospitalityImportRun.updateMany({ where: { id: runId, status: "committing" }, data: { status: "uploading", committedAt: null } });
        throw error;
    }
}

async function commitClaimed(
    run: { id: string; venueId: string; source: string; created: unknown; menuChangeId: string | null },
    bundle: pos.PosImport,
    options: PosCommitOptions,
    actor: Actor
): Promise<PosCommitSummary> {
    const mappings = options.mappings ?? { taxes: {}, stations: {} };
    const { venueId, source } = run;
    const known = await keyTable(venueId, source);
    const keyOf: pos.KeyOf = (entity, code) => known.get(`${entity}|${code}`) ?? derivedId(source, venueId, entity, code);
    // An earlier attempt at this commit keeps its place in what was created.
    const earlier = createdSchema.parse(run.created);
    const created: Created = { room: [], table: [], station: [...earlier.station], staff: [...earlier.staff], customer: [] };
    /** Saved as it goes: a commit cut off here still knows what it made, and that it is alive. */
    const beat = async (menuChangeId?: string | null) => {
        await prisma.hospitalityImportRun.update({
            where: { id: run.id },
            data: { committedAt: new Date(), created: created as unknown as Prisma.InputJsonValue, ...(menuChangeId ? { menuChangeId } : {}) }
        });
    };

    // Stations first: the menu's products name the station they print at.
    const existing = new Set((await loadStations(prisma, venueId)).map((s) => s.id));
    const stationKeys: [string, string][] = [];
    for (const s of bundle.stations) {
        if (mappings.stations[s.code]) continue;
        const id = keyOf("station", s.code);
        if (!existing.has(id)) {
            await saveStation({ venueId, id, name: s.name, kind: s.kind, roomIds: [] }, actor);
            created.station.push(id);
            await beat();
        }
        stationKeys.push([s.code, id]);
    }
    await remember(venueId, source, run.id, "station", stationKeys);

    for (const s of bundle.staff) {
        if (known.has(`staff|${s.code}`)) continue;
        const withPin = staffInput.safeParse({ venueId, name: s.name, role: s.role, pin: s.pin ?? undefined });
        const input = withPin.success ? withPin.data : staffInput.parse({ venueId, name: s.name, role: s.role });
        const id = await addServer(input, actor);
        created.staff.push(id);
        // Remembered one by one: this is the only thing that stops a second attempt adding the person again.
        await remember(venueId, source, run.id, "staff", [[s.code, id]]);
        await beat();
    }

    const newCustomers = bundle.customers.filter((c) => !known.has(`customer|${c.code}`));
    const customerRows = newCustomers.map((c) => ({
        id: keyOf("customer", c.code),
        name: c.name,
        phone: c.phone,
        email: c.email,
        note: c.note,
        marketingConsent: c.marketingConsent
    }));
    const customers = await importCustomers(venueId, customerRows, actor);
    created.customer.push(...customerRows.map((c) => c.id));
    await remember(venueId, source, run.id, "customer", newCustomers.map((c) => [c.code, keyOf("customer", c.code)] as const));

    const { menu } = await menuFor(run, bundle, mappings);
    const outcome = await transfer.applyMenuImport(menu, { venueId, areaId: options.areaId }, options.signature, options.choices, actor);
    // A second attempt adds nothing new: the change that did stays the one Undo takes back.
    const menuChangeId = outcome.added > 0 || outcome.repriced > 0 || !run.menuChangeId ? outcome.changeId : run.menuChangeId;
    await beat(menuChangeId);
    const byKey = (entity: pos.PosEntity, codes: readonly string[], ids: Record<string, string> | undefined) =>
        codes.flatMap((code) => {
            const target = ids?.[keyOf(entity, code)];
            return target ? [[code, target] as const] : [];
        });
    await remember(venueId, source, run.id, "category", byKey("category", bundle.categories.map((c) => c.code), outcome.ids?.categories));
    await remember(venueId, source, run.id, "modifierSet", byKey("modifierSet", bundle.modifierSets.map((s) => s.code), outcome.ids?.modifierSets));
    await remember(venueId, source, run.id, "product", byKey("product", bundle.products.map((p) => p.code), outcome.ids?.products));

    const summary: PosCommitSummary = {
        added: outcome.added,
        repriced: outcome.repriced,
        skipped: outcome.skipped,
        stations: created.station.length,
        staff: created.staff.length,
        customers
    };
    await prisma.$transaction(async (tx) => {
        await tx.hospitalityImportRun.update({
            where: { id: run.id },
            data: {
                status: "committed",
                parts: [],
                committedAt: new Date(),
                menuChangeId,
                created: created as unknown as Prisma.InputJsonValue,
                summary: summary as unknown as Prisma.InputJsonValue
            }
        });
        await audit(tx, actor, { venueId, kind: "posImport.commit", subjectId: run.id, payload: { source, ...summary } });
    });
    await publishHospitalityChange({ venueId, actorId: actor.id, topic: "floor" });
    return summary;
}

const createdSchema = z.object({ station: z.array(z.string()).default([]), staff: z.array(z.string()).default([]) }).catch({ station: [], staff: [] });

/**
 * Takes back what the run added: its new items, and the stations and staff it
 * made. Customers stay, since they may have ordered since. Rows still in use
 * (a station with a live check, a product on an open order) are kept.
 */
export async function undoRun(runId: string, actor: Actor): Promise<{ removed: number; kept: number }> {
    const run = await runOrRefuse(runId, actor);
    if (run.status !== "committed") throw new HospitalityRefusal(run.status === "uploading" ? "posImport.notReady" : "posImport.done");
    const claimed = await prisma.hospitalityImportRun.updateMany({ where: { id: runId, status: "committed" }, data: { status: "undoing", undoneAt: new Date() } });
    if (claimed.count === 0) throw new HospitalityRefusal("posImport.done");
    let removed = 0;
    let kept = 0;
    try {
        if (run.menuChangeId) {
            const menu = await transfer.undoMenuImport(run.menuChangeId, actor);
            removed += menu.removed;
            kept += menu.kept;
        }
        const created = createdSchema.parse(run.created);
        for (const id of created.station) {
            try {
                await removeStation({ venueId: run.venueId, id }, actor);
                removed += 1;
            } catch (error) {
                if (!(error instanceof HospitalityRefusal)) throw error;
                kept += 1;
            }
        }
        for (const id of created.staff) {
            await removeServer(run.venueId, id, actor);
            removed += 1;
        }
    } catch (error) {
        await prisma.hospitalityImportRun.updateMany({ where: { id: runId, status: "undoing" }, data: { status: "committed", undoneAt: null } });
        throw error;
    }
    await prisma.$transaction(async (tx) => {
        // What the run made is gone, so its codes are forgotten; the customers it brought stay matched.
        await tx.hospitalityImportKey.deleteMany({ where: { runId, NOT: { entity: "customer" } } });
        await tx.hospitalityImportKey.updateMany({ where: { runId }, data: { runId: null } });
        await tx.hospitalityImportRun.update({ where: { id: runId }, data: { status: "undone", undoneAt: new Date() } });
        await audit(tx, actor, { venueId: run.venueId, kind: "posImport.undo", subjectId: runId, payload: { removed, kept } });
    });
    await publishHospitalityChange({ venueId: run.venueId, actorId: actor.id, topic: "floor" });
    return { removed, kept };
}
