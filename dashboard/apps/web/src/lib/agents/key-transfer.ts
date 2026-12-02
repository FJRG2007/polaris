/**
 * Moving provider keys in and out of Polaris as text: a pasted `.env` read
 * into the keys it holds, and an owner's keys written out as JSON, `.env` or
 * CSV.
 *
 * Reading follows what dotenv files actually contain: `export` prefixes,
 * comments on their own line and after an unquoted value, single quotes taken
 * literally, double quotes with `\n`, `\"` and `\\` escapes, CRLF line ends,
 * blank lines. Anything else on a line is skipped and counted, never guessed
 * at. A variable is matched to a provider by the catalog's own variable
 * (`envVar`), then by the common other spellings, then by the provider's
 * prefix (`GROQ_API_KEY_2` is a second Groq key), the way a pasted file names
 * several keys of one provider. A Cloudflare account id and token on two lines
 * become the one `account_id:token` key Workers AI is stored as.
 *
 * Writing never carries more than the owner asked for: without secrets, an
 * export is the names, providers, masked hints and limits; a CSV cell that a
 * spreadsheet would run as a formula is written as text.
 *
 * Client-safe and pure: what checks, stores and reveals keys is
 * `key-transfer-actions.ts`.
 */

/** Largest paste read, in characters. A `.env` of keys is a few kilobytes. */
export const IMPORT_TEXT_MOST = 64 * 1024;
/** Most keys one import may hold. */
export const IMPORT_KEYS_MOST = 100;

export interface EnvEntry {
    /** The 1-based line it was read from. */
    line: number;
    name: string;
    value: string;
}

export interface ParsedEnv {
    entries: EnvEntry[];
    /** Lines that were neither blank, a comment nor a variable. */
    skipped: number[];
    /** Whether the text was longer than `IMPORT_TEXT_MOST` and was cut. */
    truncated: boolean;
}

const NAME = /^[A-Za-z_][A-Za-z0-9_.-]*$/;

/** One double-quoted value's escapes, read. */
function unescapeDouble(raw: string): string {
    return raw.replace(/\\(n|r|t|"|\\)/g, (_, char: string) =>
        char === "n" ? "\n" : char === "r" ? "\r" : char === "t" ? "\t" : char
    );
}

/**
 * Read a pasted `.env`. Variables are kept in the order they appear; a name
 * given twice keeps both, since a file of keys often does that on purpose.
 * Pure.
 */
export function parseEnv(text: string): ParsedEnv {
    const truncated = text.length > IMPORT_TEXT_MOST;
    const lines = (truncated ? text.slice(0, IMPORT_TEXT_MOST) : text).replace(/^﻿/, "").split(/\r?\n/);
    const entries: EnvEntry[] = [];
    const skipped: number[] = [];
    lines.forEach((raw, index) => {
        let line = raw.trim();
        if (line === "" || line.startsWith("#")) return;
        if (/^export\s+/.test(line)) line = line.replace(/^export\s+/, "");
        const eq = line.indexOf("=");
        if (eq <= 0) {
            skipped.push(index + 1);
            return;
        }
        const name = line.slice(0, eq).trim();
        if (!NAME.test(name)) {
            skipped.push(index + 1);
            return;
        }
        let rest = line.slice(eq + 1).trim();
        let value: string;
        if (rest.startsWith('"')) {
            const close = closingQuote(rest, '"');
            if (close < 0) {
                skipped.push(index + 1);
                return;
            }
            value = unescapeDouble(rest.slice(1, close));
        } else if (rest.startsWith("'")) {
            const close = rest.indexOf("'", 1);
            if (close < 0) {
                skipped.push(index + 1);
                return;
            }
            value = rest.slice(1, close);
        } else {
            // A comment after an unquoted value starts at whitespace and `#`;
            // a `#` inside a value (rare in a key) is kept.
            const comment = rest.search(/\s#/);
            if (comment >= 0) rest = rest.slice(0, comment);
            value = rest.trim();
        }
        if (value === "") return;
        entries.push({ line: index + 1, name, value });
    });
    return { entries, skipped, truncated };
}

/** Where a double-quoted value ends, past escaped quotes; -1 when it does not. */
function closingQuote(text: string, quote: string): number {
    for (let at = 1; at < text.length; at++) {
        if (text[at] === "\\") {
            at++;
            continue;
        }
        if (text[at] === quote) return at;
    }
    return -1;
}

/** A provider as the matcher reads it. */
export interface EnvProvider {
    slug: string;
    envVar: string;
}

/** The spellings tools write that are not a catalog variable, to the provider
 *  each one means. */
// i18n-ignore: variable names and slugs, never shown as words.
export const ENV_ALIASES: Readonly<Record<string, string>> = {
    GOOGLE_API_KEY: "google-ai",
    GOOGLE_GENERATIVE_AI_API_KEY: "google-ai",
    GEMINI_KEY: "google-ai",
    CLAUDE_API_KEY: "anthropic",
    HF_TOKEN: "huggingface",
    HUGGING_FACE_HUB_TOKEN: "huggingface",
    HUGGINGFACE_API_KEY: "huggingface",
    HUGGINGFACEHUB_API_TOKEN: "huggingface",
    ZAI_API_KEY: "zai",
    OLLAMA_API_KEY: "ollama-cloud",
    TOGETHER_API_KEY: "togetherai",
    FIREWORKS_API_KEY: "fireworks-ai",
    NVIDIA_NIM_API_KEY: "nvidia",
    NIM_API_KEY: "nvidia",
    OVH_API_KEY: "ovhcloud",
    OVH_AI_ENDPOINTS_ACCESS_TOKEN: "ovhcloud",
    SILICON_FLOW_API_KEY: "siliconflow",
    KILO_API_KEY: "kilo",
    KILOCODE_API_KEY: "kilo",
    AIHORDE_API_KEY: "aihorde",
    HORDE_API_KEY: "aihorde",
    SEA_LION_API_KEY: "sealion",
    AIONLABS_API_KEY: "aion",
    BAIDU_API_KEY: "qianfan",
    ERNIE_API_KEY: "qianfan",
    SPARK_API_KEY: "xfyun",
    IFLYTEK_API_KEY: "xfyun",
    ZHIPUAI_API_KEY: "zhipu",
    VOLCENGINE_API_KEY: "volcengine",
    ARK_API_KEY: "volcengine",
    MODELSCOPE_API_KEY: "modelscope",
    LONGCAT_API_KEY: "longcat"
};

/** The Cloudflare pair that becomes one Workers AI key. */
const CLOUDFLARE_ACCOUNT_VARS = ["CLOUDFLARE_ACCOUNT_ID", "CF_ACCOUNT_ID"];
const CLOUDFLARE_TOKEN_VARS = ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_API_KEY", "CF_API_TOKEN", "CLOUDFLARE_WORKERS_AI_TOKEN"];

/** What makes a variable a credential at all, for the prefix match. */
const CREDENTIAL_WORD = /(KEY|TOKEN|SECRET)/;

/** A catalog variable's prefix: the part before its credential word. */
function prefixOf(envVar: string): string {
    return envVar.replace(/_?(API_KEY|API_TOKEN|ACCESS_TOKEN|KEY|TOKEN|SECRET)$/, "");
}

/**
 * The provider a variable names, or null: its exact catalog variable, then a
 * known alias, then the longest catalog prefix it starts with when what
 * follows still reads as a credential (`MISTRAL_API_KEY_2`,
 * `GROQ_KEY_BACKUP`). Case is ignored. Pure.
 */
export function providerForVariable(name: string, providers: readonly EnvProvider[]): string | null {
    const upper = name.toUpperCase();
    const exact = providers.find((provider) => provider.envVar && provider.envVar.toUpperCase() === upper);
    if (exact) return exact.slug;
    const alias = ENV_ALIASES[upper];
    if (alias && providers.some((provider) => provider.slug === alias)) return alias;
    // A second key of a known variable: `GROQ_API_KEY_2`, `GROQ_API_KEY_WORK`.
    const numbered = providers.find(
        (provider) => provider.envVar && upper.startsWith(`${provider.envVar.toUpperCase()}_`)
    );
    if (numbered) return numbered.slug;
    let best: { slug: string; length: number } | null = null;
    for (const provider of providers) {
        if (!provider.envVar) continue;
        const prefix = prefixOf(provider.envVar.toUpperCase());
        if (prefix.length < 2 || !upper.startsWith(`${prefix}_`)) continue;
        if (!CREDENTIAL_WORD.test(upper.slice(prefix.length))) continue;
        if (!best || prefix.length > best.length) best = { slug: provider.slug, length: prefix.length };
    }
    return best?.slug ?? null;
}

/** One key an import found. */
export interface ImportCandidate {
    /** Its place in the paste, which is how a pick names it. */
    index: number;
    /** The variable (or, for Cloudflare, both variables) it came from. */
    variable: string;
    line: number;
    provider: string | null;
    secret: string;
}

/**
 * The keys a paste holds, each with the provider it was matched to (null when
 * none was). A Cloudflare account id and token are folded into one Workers AI
 * key; the id on its own is not a key and is left out. At most
 * `IMPORT_KEYS_MOST`. Pure.
 */
export function importCandidates(parsed: ParsedEnv, providers: readonly EnvProvider[]): ImportCandidate[] {
    const upper = (entry: EnvEntry) => entry.name.toUpperCase();
    const account = parsed.entries.find((entry) => CLOUDFLARE_ACCOUNT_VARS.includes(upper(entry)));
    const hasWorkersAi = providers.some((provider) => provider.slug === "cloudflare-workers-ai");
    const found: ImportCandidate[] = [];
    for (const entry of parsed.entries) {
        if (found.length >= IMPORT_KEYS_MOST) break;
        const name = upper(entry);
        if (CLOUDFLARE_ACCOUNT_VARS.includes(name)) continue;
        if (CLOUDFLARE_TOKEN_VARS.includes(name) && hasWorkersAi) {
            if (!account || entry.value.includes(":")) {
                found.push({ index: found.length, variable: entry.name, line: entry.line, provider: entry.value.includes(":") ? "cloudflare-workers-ai" : null, secret: entry.value });
                continue;
            }
            found.push({
                index: found.length,
                variable: `${account.name} + ${entry.name}`,
                line: entry.line,
                provider: "cloudflare-workers-ai",
                secret: `${account.value}:${entry.value}`
            });
            continue;
        }
        found.push({
            index: found.length,
            variable: entry.name,
            line: entry.line,
            provider: providerForVariable(entry.name, providers),
            secret: entry.value
        });
    }
    return found;
}

/** The candidates whose secret already appeared earlier in the same paste
 *  for the same provider. Pure. */
export function repeatedInPaste(candidates: readonly ImportCandidate[]): Set<number> {
    const seen = new Set<string>();
    const repeated = new Set<number>();
    for (const candidate of candidates) {
        const key = `${candidate.provider ?? ""}\u0000${candidate.secret.trim()}`;
        if (seen.has(key)) repeated.add(candidate.index);
        else seen.add(key);
    }
    return repeated;
}

/**
 * A key's name from its provider, unique among `taken` (lowercased) and
 * within the store's rule: 3 to 20 letters, digits, `-` and `_`, starting
 * with a letter or digit. `taken` is extended with the name returned. Pure on
 * its inputs.
 */
export function importName(provider: string, taken: Set<string>): string {
    const stem = provider.replace(/[^A-Za-z0-9_-]/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 14) || "key";
    const padded = stem.length < 3 ? `${stem}-key` : stem;
    for (let n = 1; n < 10_000; n++) {
        const name = n === 1 ? padded : `${padded.slice(0, 20 - String(n).length - 1)}-${n}`;
        if (!taken.has(name.toLowerCase())) {
            taken.add(name.toLowerCase());
            return name;
        }
    }
    const fallback = `key-${taken.size}`.slice(0, 20);
    taken.add(fallback);
    return fallback;
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

export const EXPORT_FORMATS = ["json", "env", "csv"] as const;
export type ExportFormat = (typeof EXPORT_FORMATS)[number];

/** One key as an export writes it. `secret` only when the owner asked for it
 *  and proved themselves; `hint` otherwise. */
export interface ExportRow {
    name: string;
    provider: string;
    envVar: string;
    hint: string;
    secret?: string;
    limits: Record<string, number | null>;
}

/** A value as a `.env` writes it: bare when it is safe bare, double-quoted
 *  with escapes otherwise. Pure. */
export function envValue(value: string): string {
    if (/^[A-Za-z0-9_\-.:/+=@,]*$/.test(value) && !value.startsWith("#")) return value;
    return `"${value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n").replace(/\r/g, "\\r")}"`;
}

/** A CSV cell: quoted when it must be, and a leading `=`, `+`, `-`, `@`, tab
 *  or carriage return written as text so a spreadsheet never runs it. Pure. */
export function csvCell(value: string): string {
    const safe = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
    return /[",\n\r]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
}

/** The variable each exported key is written under in a `.env`: the
 *  provider's own, numbered from the second key of a provider on. Pure. */
export function envNames(rows: readonly ExportRow[]): string[] {
    const counts = new Map<string, number>();
    return rows.map((row) => {
        const base = (row.envVar || `${row.provider.toUpperCase().replace(/[^A-Z0-9]/g, "_")}_API_KEY`).toUpperCase();
        const seen = (counts.get(base) ?? 0) + 1;
        counts.set(base, seen);
        return seen === 1 ? base : `${base}_${seen}`;
    });
}

/** The export's file text in one format. Pure. */
export function exportText(rows: readonly ExportRow[], format: ExportFormat, withSecrets: boolean): string {
    if (format === "json") {
        return `${JSON.stringify(
            {
                format: "polaris-model-keys",
                version: 1,
                keys: rows.map((row) => ({
                    name: row.name,
                    provider: row.provider,
                    ...(withSecrets && row.secret !== undefined ? { key: row.secret } : { hint: row.hint }),
                    limits: row.limits
                }))
            },
            null,
            2
        )}\n`;
    }
    if (format === "env") {
        const names = envNames(rows);
        return `${rows
            .map((row, index) =>
                withSecrets && row.secret !== undefined
                    ? `# ${row.name}\n${names[index]}=${envValue(row.secret)}`
                    : `# ${row.name} (${row.hint || "-"})\n# ${names[index]}=`
            )
            .join("\n")}\n`;
    }
    const header = ["name", "provider", withSecrets ? "key" : "hint", "limits"];
    const lines = rows.map((row) =>
        [row.name, row.provider, withSecrets && row.secret !== undefined ? row.secret : row.hint, JSON.stringify(row.limits)]
            .map(csvCell)
            .join(",")
    );
    return `${[header.join(","), ...lines].join("\r\n")}\r\n`;
}

/** The file name and type an export downloads as. Pure. */
export function exportFile(format: ExportFormat, today: Date): { name: string; type: string } {
    const stamp = today.toISOString().slice(0, 10);
    if (format === "json") return { name: `polaris-keys-${stamp}.json`, type: "application/json" };
    if (format === "env") return { name: `polaris-keys-${stamp}.env`, type: "text/plain" };
    return { name: `polaris-keys-${stamp}.csv`, type: "text/csv" };
}
