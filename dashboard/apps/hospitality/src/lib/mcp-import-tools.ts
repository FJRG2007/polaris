/**
 * The POS import as MCP tools: start a run, send the export file in parts,
 * preview, commit and undo. Same work as the REST routes under
 * `/api/hospitality/v1/import`, shaped to what a tool answer can carry: text
 * fields are capped at 20000 characters and trimmed, so a part sent as text
 * gets its line break back here, and the preview answers a digest of its
 * signature instead of the signature itself, which the commit checks against a
 * fresh preview.
 *
 * Server-only.
 */

import { asCatalogOwner } from "./catalog-owner";
import { createHash } from "node:crypto";
import { z } from "zod";
import { prisma } from "@polaris/db";
import { hospitalityT } from "./i18n";
import type { Actor } from "./audit";
import { HospitalityRefusal } from "./outcome";
import * as runs from "./pos-import";
import type { AppHostTypes } from "@polaris/app-host";
import { posMappingsSchema } from "../model/pos-import/bundle";
import { posImportAppendInput, posImportCommitInput, posImportPreviewInput, posImportStartInput } from "../model/pos-import/requests";

type AppMcpToolHandler = AppHostTypes["AppMcpToolHandler"];
type Answer = Awaited<ReturnType<AppMcpToolHandler>>;

async function actorOf(userId: string): Promise<Actor> {
    const person = await prisma.user.findUnique({ where: { id: userId }, select: { name: true } });
    return { id: userId, name: person?.name ?? "" };
}

/** Runs `work`, answering a refusal as its sentence and a bad input as "check what you typed". */
async function answer(work: () => Promise<Record<string, unknown>>): Promise<Answer> {
    try {
        // No screen here: the catalog is the one of the venue the call turns out to name.
        return { output: await asCatalogOwner(null, work) };
    } catch (caught) {
        const t = await hospitalityT();
        if (caught instanceof HospitalityRefusal) return { refused: t(caught.key, caught.values) };
        if (caught instanceof z.ZodError || caught instanceof SyntaxError) return { refused: t("errors.checkInput") };
        throw caught;
    }
}

/** A JSON field: empty means the default. */
const json = (value: unknown): unknown => (typeof value === "string" && value.trim() ? JSON.parse(value) : undefined);
const optionalId = (value: unknown) => (typeof value === "string" && value ? value : null);

/** What the preview answers in place of the signature: short enough for a tool answer, and changes whenever the signature does. */
export const signatureDigest = (signature: string) => createHash("sha256").update(signature).digest("hex");

const runOutput = (run: runs.PosImportRun) => ({ runId: run.id, status: run.status, received: run.received, total: run.total });

const start: AppMcpToolHandler = (input, { userId }) =>
    answer(async () => {
        const parsed = posImportStartInput.parse({ venueId: input.venueId, source: input.source ?? "generic", chunks: input.chunks });
        return runOutput(await runs.createRun(parsed.venueId, parsed.source, parsed.chunks, await actorOf(userId)));
    });

/**
 * Text parts are split at line breaks, and the host trims each one, so every
 * part but the last gets its line break back. A part sent as base64 is taken
 * byte for byte.
 */
export function partText(text: string, encoding: unknown, index: number, total: number): string {
    if (encoding === "base64") return Buffer.from(text, "base64").toString("utf8");
    return index < total - 1 ? `${text}\n` : text;
}

const append: AppMcpToolHandler = (input, { userId }) =>
    answer(async () => {
        const actor = await actorOf(userId);
        const runId = z.string().uuid().parse(input.runId);
        const index = z.number().int().min(0).parse(input.index);
        const run = await runs.readRun(runId, actor);
        const parsed = posImportAppendInput.parse({ runId, index, text: partText(String(input.text ?? ""), input.encoding, index, run.total) });
        return runOutput(await runs.appendChunk(parsed.runId, parsed.index, parsed.text, actor));
    });

const previewArgs = (input: Readonly<Record<string, unknown>>) =>
    posImportPreviewInput.parse({ runId: input.runId, areaId: optionalId(input.areaId), mappings: json(input.mappings) ?? posMappingsSchema.parse({ taxes: {}, stations: {} }) });

const preview: AppMcpToolHandler = (input, { userId }) =>
    answer(async () => {
        const args = previewArgs(input);
        const out = await runs.previewRun(args.runId, args.areaId, await actorOf(userId), args.mappings);
        const items = out.menu.plan.items;
        return {
            added: items.filter((i) => i.status === "new").length,
            conflicts: items.filter((i) => i.status !== "new" && i.status !== "same").length,
            unchanged: items.filter((i) => i.status === "same").length,
            stations: out.counts.stations,
            staff: out.counts.staff,
            customers: out.counts.customers,
            issues: out.issues.length,
            signature: signatureDigest(out.menu.signature)
        };
    });

const commit: AppMcpToolHandler = (input, { userId }) =>
    answer(async () => {
        const actor = await actorOf(userId);
        const args = previewArgs(input);
        const digest = z.string().regex(/^[0-9a-f]{64}$/).parse(input.signature);
        const run = await runs.readRun(args.runId, actor);
        let signature = "";
        // A run already applied answers its summary again; it needs no fresh preview.
        if (run.status === "uploading") {
            const fresh = await runs.previewRun(args.runId, args.areaId, actor, args.mappings);
            if (signatureDigest(fresh.menu.signature) !== digest) throw new HospitalityRefusal("menuTransfer.moved");
            signature = fresh.menu.signature;
        }
        const parsed = posImportCommitInput.parse({ ...args, signature, choices: json(input.choices) ?? {} });
        const summary = await runs.commitRun(parsed.runId, { areaId: parsed.areaId, mappings: parsed.mappings, signature: parsed.signature, choices: parsed.choices }, actor);
        return { ...summary };
    });

const undo: AppMcpToolHandler = (input, { userId }) =>
    answer(async () => {
        const runId = z.string().uuid().parse(input.runId);
        return { ...(await runs.undoRun(runId, await actorOf(userId))) };
    });

export const hospitalityImportMcpTools: Readonly<Record<string, AppMcpToolHandler>> = {
    hospitality_import_start: start,
    hospitality_import_append: append,
    hospitality_import_preview: preview,
    hospitality_import_commit: commit,
    hospitality_import_undo: undo
};
