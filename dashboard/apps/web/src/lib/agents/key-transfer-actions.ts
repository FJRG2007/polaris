/**
 * The gateway key tools behind both AI providers screens: importing keys from
 * a pasted `.env`, exporting them, and choosing how calls spread over one
 * provider's keys.
 *
 * Like `model-key-actions.ts`, nothing here decides who anybody is: each
 * screen's actions file establishes the owner and hands the scope down, and
 * every read and write here names that owner. What this adds is the care the
 * two acts that move keys in bulk need:
 *
 * - An import is capped in size and in keys, rate limited per person, and
 *   every key goes through the same `addKey` a pasted one does - checked with
 *   the provider, refused as a duplicate, encrypted, audited. The preview
 *   never sends a secret back to the browser, only its masked hint.
 * - An export of the keys themselves needs a step-up proof from this session
 *   in the last two minutes (`model-key-export`), is rate limited tighter than
 *   one without them, and is audited with what was taken (never the keys).
 *
 * Server-only.
 */

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { rateLimit } from "@/lib/rate-limit-service";
import { readerWords } from "@/lib/i18n/reader-words";
import { stepUpGranted } from "@/lib/step-up-grant";
import { keyHint } from "@/lib/agents/key-hint";
import { modelProviders } from "@/lib/agents/agent-providers";
import { modelProviderName } from "@/lib/agents/model-key-providers";
import { providerIsCheckable } from "@/lib/agents/provider-key-check";
import { ensureProviderCatalog } from "@/lib/integrations/provider-catalog";
import { auditKeyWrite } from "@/lib/agents/key-audit";
import { addKey, type KeyScope } from "@/lib/agents/model-key-actions";
import { setKeyStrategy } from "@/lib/agents/key-strategy";
import { KEY_STRATEGIES } from "@/lib/polar/router/distribution";
import { KEY_LIMIT_FIELDS } from "@/lib/agents/key-limits";
import {
    isStorableProvider,
    listModelKeys,
    modelKeyNames,
    revealModelKeys,
    storedSecretIndexes
} from "@/lib/agents/model-keys";
import {
    EXPORT_FORMATS,
    IMPORT_KEYS_MOST,
    IMPORT_TEXT_MOST,
    exportFile,
    exportText,
    importCandidates,
    importName,
    parseEnv,
    repeatedInPaste,
    type ExportRow,
    type ImportCandidate
} from "@/lib/agents/key-transfer";

const MINUTE = 60_000;

/** Previews one person may ask for a minute: each is a parse and one query. */
export const PREVIEWS_PER_MINUTE = 20;
/** Imports one person may run in ten minutes: each checks up to a hundred keys. */
export const IMPORTS_PER_WINDOW = 5;
/** Exports with the keys in them, per person per hour. */
export const SECRET_EXPORTS_PER_HOUR = 5;
/** Exports without them, per person per hour. */
export const PLAIN_EXPORTS_PER_HOUR = 30;
/** Strategy changes per person per minute. */
export const STRATEGY_WRITES_PER_MINUTE = 30;
/** Most keys one export carries. */
export const EXPORT_KEYS_MOST = 1_000;
/** Keys checked with their providers at once during an import. */
const IMPORT_PARALLEL = 4;

/** One row of the import preview: what was found, never the key. */
export interface ImportPreviewRow {
    index: number;
    variable: string;
    line: number;
    provider: string | null;
    providerName: string | null;
    hint: string;
    /** Already stored for this owner, or given earlier in the same paste. */
    duplicate: "stored" | "paste" | null;
    checkable: boolean;
}

export interface ImportPreview {
    rows?: ImportPreviewRow[];
    /** Lines that were not a variable, by number. */
    skipped?: number[];
    truncated?: boolean;
    error?: string;
}

const textSchema = z.string().max(IMPORT_TEXT_MOST + 1);

async function words() {
    return readerWords("polar");
}

/** The candidates a paste holds that this deployment can store, matched to
 *  the providers it knows. */
async function candidatesOf(text: string) {
    await ensureProviderCatalog();
    const parsed = parseEnv(text);
    const providers = modelProviders().map((provider) => ({
        slug: provider.slug,
        envVar: provider.envVar
    }));
    const candidates = importCandidates(parsed, providers).map((candidate) =>
        candidate.provider && !isStorableProvider(candidate.provider)
            ? { ...candidate, provider: null }
            : candidate
    );
    return { parsed, candidates };
}

/** Which candidates are duplicates, of the store and of the paste itself. */
async function duplicatesOf(owner: KeyScope["owner"], candidates: readonly ImportCandidate[]) {
    const known = candidates.filter((candidate) => candidate.provider);
    const stored = await storedSecretIndexes(
        owner,
        known.map((candidate) => ({ provider: candidate.provider!, secret: candidate.secret }))
    );
    const storedIndexes = new Set([...stored].map((at) => known[at]!.index));
    return { stored: storedIndexes, paste: repeatedInPaste(candidates) };
}

/** Read a paste into the rows its preview shows. */
export async function previewImport(scope: KeyScope, input: unknown): Promise<ImportPreview> {
    const t = await words();
    const parsed = z.object({ text: textSchema }).safeParse(input);
    if (!parsed.success) return { error: t("gatewayKeys.errors.tooLong") };
    const limited = await rateLimit(
        `model-key-import-preview:${scope.actorId}`,
        PREVIEWS_PER_MINUTE,
        MINUTE
    );
    if (!limited.ok) return { error: t("gatewayKeys.errors.slowDown") };
    const { parsed: env, candidates } = await candidatesOf(parsed.data.text);
    const duplicates = await duplicatesOf(scope.owner, candidates);
    return {
        rows: candidates.map((candidate) => ({
            index: candidate.index,
            variable: candidate.variable,
            line: candidate.line,
            provider: candidate.provider,
            providerName: candidate.provider ? modelProviderName(candidate.provider) : null,
            hint: keyHint(candidate.secret),
            duplicate: duplicates.stored.has(candidate.index)
                ? "stored"
                : duplicates.paste.has(candidate.index)
                  ? "paste"
                  : null,
            checkable: candidate.provider ? providerIsCheckable(candidate.provider) : false
        })),
        skipped: env.skipped.slice(0, 50),
        truncated: env.truncated
    };
}

/** What happened to one picked key. */
export interface ImportOutcome {
    index: number;
    state: "added" | "warning" | "refused" | "duplicate" | "unknown";
    message?: string;
}

export interface ImportResult {
    outcomes?: ImportOutcome[];
    error?: string;
}

/**
 * Store the picked keys of a paste, each through `addKey` - checked with its
 * provider, refused if it is already stored, encrypted. The paste is read
 * again here rather than trusted from the preview, and the picks name rows by
 * their place in it.
 */
export async function importKeys(scope: KeyScope, input: unknown): Promise<ImportResult> {
    const t = await words();
    const parsed = z
        .object({
            text: textSchema,
            picks: z
                .array(z.number().int().min(0).max(IMPORT_KEYS_MOST))
                .min(1)
                .max(IMPORT_KEYS_MOST)
        })
        .safeParse(input);
    if (!parsed.success) return { error: t("gatewayKeys.errors.pickSome") };
    const limited = await rateLimit(
        `model-key-import:${scope.actorId}`,
        IMPORTS_PER_WINDOW,
        10 * MINUTE
    );
    if (!limited.ok) return { error: t("gatewayKeys.errors.slowDown") };

    const { candidates } = await candidatesOf(parsed.data.text);
    const duplicates = await duplicatesOf(scope.owner, candidates);
    const picks = new Set(parsed.data.picks);
    const chosen = candidates.filter((candidate) => picks.has(candidate.index));
    const taken = await modelKeyNames(scope.owner);
    const outcomes: ImportOutcome[] = [];
    const queue = chosen.map((candidate) => ({
        candidate,
        name: candidate.provider ? importName(candidate.provider, taken) : ""
    }));
    let next = 0;
    const lane = async () => {
        for (;;) {
            const item = queue[next++];
            if (!item) return;
            const { candidate, name } = item;
            if (!candidate.provider) {
                outcomes.push({
                    index: candidate.index,
                    state: "unknown",
                    message: t("gatewayKeys.import.noProvider")
                });
                continue;
            }
            if (duplicates.stored.has(candidate.index) || duplicates.paste.has(candidate.index)) {
                outcomes.push({
                    index: candidate.index,
                    state: "duplicate",
                    message: t("gatewayKeys.import.duplicate")
                });
                continue;
            }
            try {
                const result = await addKey(scope, {
                    provider: candidate.provider,
                    name,
                    secret: candidate.secret
                });
                outcomes.push(
                    result.error
                        ? { index: candidate.index, state: "refused", message: result.error }
                        : result.warning
                          ? { index: candidate.index, state: "warning", message: result.warning }
                          : { index: candidate.index, state: "added" }
                );
            } catch {
                outcomes.push({
                    index: candidate.index,
                    state: "refused",
                    message: t("gatewayKeys.errors.failed")
                });
            }
        }
    };
    await Promise.all(Array.from({ length: Math.min(IMPORT_PARALLEL, queue.length) }, lane));
    outcomes.sort((a, b) => a.index - b.index);
    await auditKeyWrite(scope, {
        action: `${scope.audit}.ai-key.imported`,
        targetType: "modelKey",
        metadata: {
            picked: chosen.length,
            added: outcomes.filter(
                (outcome) => outcome.state === "added" || outcome.state === "warning"
            ).length
        }
    });
    revalidatePath(scope.path);
    return { outcomes };
}

export interface ExportResult {
    file?: { name: string; type: string; text: string };
    error?: string;
    /** Set when the export needs a fresh proof from this session first. */
    stepUp?: boolean;
}

/**
 * Write this owner's keys out. Without `secrets`, the names, providers, hints
 * and limits; with it, the keys too - only after this session proved itself
 * for `model-key-export` in the last two minutes.
 */
export async function exportKeys(scope: KeyScope, input: unknown): Promise<ExportResult> {
    const t = await words();
    const parsed = z
        .object({ format: z.enum(EXPORT_FORMATS), secrets: z.boolean() })
        .safeParse(input);
    if (!parsed.success) return { error: t("gatewayKeys.errors.failed") };
    const { format, secrets } = parsed.data;
    if (
        secrets &&
        !(
            scope.sessionId &&
            (await stepUpGranted(scope.actorId, scope.sessionId, "model-key-export"))
        )
    ) {
        return { error: t("gatewayKeys.export.confirmFirst"), stepUp: true };
    }
    const limited = await rateLimit(
        `model-key-export${secrets ? "-secrets" : ""}:${scope.actorId}`,
        secrets ? SECRET_EXPORTS_PER_HOUR : PLAIN_EXPORTS_PER_HOUR,
        60 * MINUTE
    );
    if (!limited.ok) return { error: t("gatewayKeys.errors.slowDown") };

    await ensureProviderCatalog();
    const envVars = new Map(
        modelProviders().map((provider) => [provider.slug, provider.envVar] as const)
    );
    const limitsOf = (limits: Record<string, number | null | undefined>) =>
        Object.fromEntries(KEY_LIMIT_FIELDS.map((field) => [field, limits[field] ?? null]));
    let rows: ExportRow[];
    if (secrets) {
        const revealed = await revealModelKeys(scope.owner, EXPORT_KEYS_MOST);
        rows = revealed
            .filter((row) => row.secret !== null && row.secret !== "")
            .map((row) => ({
                name: row.name,
                provider: row.provider,
                envVar: envVars.get(row.provider) ?? "",
                hint: keyHint(row.secret ?? ""),
                secret: row.secret ?? undefined,
                limits: limitsOf(row.limits)
            }));
    } else {
        const listed = (await listModelKeys(scope.owner)).slice(0, EXPORT_KEYS_MOST);
        rows = listed.map((row) => ({
            name: row.name,
            provider: row.provider,
            envVar: envVars.get(row.provider) ?? "",
            hint: row.keyHint,
            limits: limitsOf(row.limits)
        }));
    }
    await auditKeyWrite(scope, {
        action: `${scope.audit}.ai-key.exported`,
        targetType: "modelKey",
        metadata: { format, secrets, count: rows.length }
    });
    const file = exportFile(format, new Date());
    return { file: { ...file, text: exportText(rows, format, secrets) } };
}

/** Choose how calls spread over one provider's keys for this owner. */
export async function chooseStrategy(scope: KeyScope, input: unknown): Promise<{ error?: string }> {
    const t = await words();
    const parsed = z
        .object({
            provider: z
                .string()
                .trim()
                .min(2)
                .max(60)
                .regex(/^[a-z0-9][a-z0-9-]*$/),
            strategy: z.enum(KEY_STRATEGIES)
        })
        .safeParse(input);
    if (!parsed.success || !isStorableProvider(parsed.data.provider))
        return { error: t("gatewayKeys.errors.failed") };
    const limited = await rateLimit(
        `model-key-strategy:${scope.actorId}`,
        STRATEGY_WRITES_PER_MINUTE,
        MINUTE
    );
    if (!limited.ok) return { error: t("gatewayKeys.errors.slowDown") };
    await setKeyStrategy(scope.owner, parsed.data.provider, parsed.data.strategy);
    await auditKeyWrite(scope, {
        action: `${scope.audit}.ai-key.strategy`,
        targetType: "modelProvider",
        targetId: parsed.data.provider,
        metadata: { strategy: parsed.data.strategy }
    });
    revalidatePath(scope.path);
    return {};
}
