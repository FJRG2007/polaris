"use server";

/**
 * The import from another point of sale, as the settings screen drives it:
 * start a run, send the file in ordered parts, preview, commit, undo. Every
 * step needs `hospitality.manage` and validates its input before any work.
 */

import * as run from "../lib/pos-import";
import { invalid, outcome, type Outcome } from "../lib/outcome";
import {
    posImportAppendInput,
    posImportCommitInput,
    posImportLatestInput,
    posImportPreviewInput,
    posImportRunInput,
    posImportStartInput
} from "../model/pos-import/requests";

export async function startPosImportAction(raw: unknown): Promise<Outcome<{ run: run.PosImportRun }>> {
    const input = posImportStartInput.safeParse(raw);
    if (!input.success) return invalid();
    const { venueId, source, chunks } = input.data;
    return outcome("hospitality.menu.write", async (user) => ({ run: await run.createRun(venueId, source, chunks, user) }));
}

export async function appendPosImportAction(raw: unknown): Promise<Outcome<{ run: run.PosImportRun }>> {
    const input = posImportAppendInput.safeParse(raw);
    if (!input.success) return invalid();
    const { runId, index, text } = input.data;
    return outcome("hospitality.menu.write", async (user) => ({ run: await run.appendChunk(runId, index, text, user) }));
}

export async function readPosImportAction(raw: unknown): Promise<Outcome<{ run: run.PosImportRun }>> {
    const input = posImportRunInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", async (user) => ({ run: await run.readRun(input.data.runId, user) }));
}

/** The venue's last import that got past its upload, or null. */
export async function latestPosImportAction(raw: unknown): Promise<Outcome<{ run: run.PosImportRun | null }>> {
    const input = posImportLatestInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", async (user) => ({ run: await run.latestRun(input.data.venueId, user) }));
}

export async function previewPosImportAction(raw: unknown): Promise<Outcome<run.PosPreview>> {
    const input = posImportPreviewInput.safeParse(raw);
    if (!input.success) return invalid();
    const { runId, areaId, mappings } = input.data;
    return outcome("hospitality.menu.write", (user) => run.previewRun(runId, areaId, user, mappings));
}

export async function commitPosImportAction(raw: unknown): Promise<Outcome<run.PosCommitSummary>> {
    const input = posImportCommitInput.safeParse(raw);
    if (!input.success) return invalid();
    const { runId, ...options } = input.data;
    return outcome("hospitality.menu.write", (user) => run.commitRun(runId, options, user));
}

export async function undoPosImportAction(raw: unknown): Promise<Outcome<{ removed: number; kept: number }>> {
    const input = posImportRunInput.safeParse(raw);
    if (!input.success) return invalid();
    return outcome("hospitality.menu.write", (user) => run.undoRun(input.data.runId, user));
}
