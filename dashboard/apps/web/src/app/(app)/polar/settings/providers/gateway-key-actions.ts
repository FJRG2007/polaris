"use server";

/**
 * One account's gateway key tools: importing keys from a pasted `.env`,
 * exporting its own keys, and how calls spread over one provider's keys. Each
 * action establishes the signed-in person (`accountScope`) and works on their
 * own rows only.
 */

import { accountScope } from "./scope";
import {
    chooseStrategy,
    exportKeys,
    importKeys,
    previewImport,
    type ExportResult,
    type ImportPreview,
    type ImportResult
} from "@/lib/agents/key-transfer-actions";

export async function previewKeyImportAction(input: unknown): Promise<ImportPreview> {
    return previewImport(await accountScope(), input);
}

export async function importKeysAction(input: unknown): Promise<ImportResult> {
    return importKeys(await accountScope(), input);
}

export async function exportKeysAction(input: unknown): Promise<ExportResult> {
    return exportKeys(await accountScope(), input);
}

export async function setKeyStrategyAction(input: unknown): Promise<{ error?: string }> {
    return chooseStrategy(await accountScope(), input);
}
