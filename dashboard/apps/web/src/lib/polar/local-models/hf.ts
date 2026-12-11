/**
 * Hugging Face as a model catalog, the way LM Studio's Discover tab reads it:
 * a search over the Hub's model API narrowed to GGUF (or MLX) repositories,
 * then one repository's files grouped into the quantizations a person picks
 * from, each with its size and, where the Hub publishes it, the SHA-256 of the
 * file a download is checked against.
 *
 * Pure: the network half is `hf-service.ts`. Nothing here trusts the Hub's
 * answer - every field is read by comparing it, never by casting, and anything
 * that does not look like what it should is left out rather than failing the
 * whole list.
 */

import * as core from "@polaris/core";

/** The Hub's API, the only host this module builds addresses for. */
export const HF_API = "https://huggingface.co/api";

export const HF_FORMATS = ["gguf", "mlx"] as const;
export type HfFormat = (typeof HF_FORMATS)[number];

export const HF_SORTS = ["downloads", "likes", "trending", "updated"] as const;
export type HfSort = (typeof HF_SORTS)[number];

/** How many results one search asks for. */
export const HF_SEARCH_LIMIT = 30;
/** The longest query sent. */
export const HF_QUERY_MAX = 80;

/** A repository id: `owner/name`, the characters the Hub allows, never a `..`. */
const REPO_PART = "[A-Za-z0-9](?:[A-Za-z0-9._-]{0,94}[A-Za-z0-9_-])?";
export const HF_REPO = new RegExp(`^${REPO_PART}/${REPO_PART}$`);

/** Whether `id` is a repository id this module will build an address for. Pure. */
export function isRepoId(id: unknown): id is string {
    return typeof id === "string" && id.length <= 192 && HF_REPO.test(id) && !id.includes("..");
}

/**
 * The quantizations llama.cpp and Ollama name in a GGUF file name, longest
 * first so `Q4_K_M` is not read as `Q4_K`. Unsloth's dynamic quants carry a
 * `UD-` in front.
 */
const QUANT =
    /(?:^|[-_.])((?:UD-)?(?:IQ[1-4]_(?:XXS|XS|S|M|NL)|Q[2-6]_K(?:_XL|_[SML])?|Q8_K_XL|Q4_0_[48]_[48]|Q[458]_[01]|TQ[12]_0|MXFP4(?:_MOE)?|BF16|F16|F32))(?=[-_.]|$)/i;
const SHARD = /-(\d{5})-of-(\d{5})\.gguf$/i;

/** The quantization a GGUF file name carries, upper-cased, or null. Pure. */
export function quantOf(fileName: string): string | null {
    const base = fileName.split("/").pop() ?? fileName;
    const match = QUANT.exec(base.replace(/\.gguf$/i, ""));
    return match ? match[1]!.toUpperCase() : null;
}

/** Bits per weight of a quantization, for the list's order and the fit when no size is known. Pure. */
export function quantBits(quant: string): number {
    const q = quant.replace(/^UD-/, "").toUpperCase();
    if (q === "F32") return 32;
    if (q === "F16" || q === "BF16") return 16;
    if (q.startsWith("MXFP4")) return 4.25;
    const tq = /^TQ(\d)_0$/.exec(q);
    if (tq) return Number(tq[1]) + 0.7;
    const iq = /^IQ(\d)_/.exec(q);
    if (iq) return Number(iq[1]) + 0.3;
    const k = /^Q(\d)_K/.exec(q);
    if (k) return Number(k[1]) + 0.6;
    const legacy = /^Q(\d)_/.exec(q);
    if (legacy) return Number(legacy[1]) + 0.5;
    return 8;
}

// ---- search ------------------------------------------------------------------

export interface HfSearchQuery {
    readonly query: string;
    readonly format: HfFormat;
    readonly sort: HfSort;
}

/** The query as the cache keys it and the Hub is asked it: trimmed, capped. Pure. */
export function normalizeQuery(input: {
    query?: unknown;
    format?: unknown;
    sort?: unknown;
}): HfSearchQuery {
    const query =
        typeof input.query === "string"
            ? input.query
                  .replace(/[\u0000-\u001f]/g, " ")
                  .trim()
                  .slice(0, HF_QUERY_MAX)
            : "";
    const format = HF_FORMATS.includes(input.format as HfFormat)
        ? (input.format as HfFormat)
        : "gguf";
    const sort = HF_SORTS.includes(input.sort as HfSort) ? (input.sort as HfSort) : "downloads";
    return { query, format, sort };
}

const SORT_FIELD: Record<HfSort, string> = {
    downloads: "downloads",
    likes: "likes",
    trending: "trendingScore",
    updated: "lastModified"
};

/** The Hub's search address for a query. Pure. */
export function searchUrl(query: HfSearchQuery): string {
    const params = new URLSearchParams();
    if (query.query) params.set("search", query.query);
    params.set("filter", query.format);
    params.set("sort", SORT_FIELD[query.sort]);
    params.set("direction", "-1");
    params.set("limit", String(HF_SEARCH_LIMIT));
    return `${HF_API}/models?${params.toString()}`;
}

export interface HfSearchHit {
    readonly id: string;
    readonly author: string;
    readonly name: string;
    readonly downloads: number;
    readonly likes: number;
    /** ISO date, or null. */
    readonly updated: string | null;
    readonly pipeline: string | null;
    readonly gated: boolean;
    /** Tags the screen draws: `vision`, `tools`, `embedding`, `reasoning`. */
    readonly uses: readonly HfUse[];
    readonly format: HfFormat;
}

export const HF_USES = ["vision", "tools", "embedding", "reasoning", "code"] as const;
export type HfUse = (typeof HF_USES)[number];

const count = (value: unknown): number =>
    typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;

const stringsOf = (value: unknown): string[] =>
    Array.isArray(value)
        ? value.filter((entry): entry is string => typeof entry === "string").slice(0, 200)
        : [];

/** What a repository's tags and pipeline say it is for. Pure. */
export function usesOf(tags: readonly string[], pipeline: string | null, id: string): HfUse[] {
    const lower = new Set(tags.map((tag) => tag.toLowerCase()));
    const name = id.toLowerCase();
    const uses = new Set<HfUse>();
    if (
        pipeline === "image-text-to-text" ||
        lower.has("vision") ||
        lower.has("multimodal") ||
        /\bvl\b|-vl-|vision/.test(name)
    )
        uses.add("vision");
    if (
        pipeline === "feature-extraction" ||
        pipeline === "sentence-similarity" ||
        lower.has("sentence-transformers") ||
        /embed/.test(name)
    )
        uses.add("embedding");
    if (lower.has("tool-use") || lower.has("function-calling") || lower.has("tools"))
        uses.add("tools");
    if (lower.has("reasoning") || /thinking|-r1\b|reason/.test(name)) uses.add("reasoning");
    if (lower.has("code") || /coder|code/.test(name)) uses.add("code");
    return HF_USES.filter((use) => uses.has(use));
}

/** One search's answer as the screen lists it. A hit that is not a model is skipped. Pure. */
export function readSearch(body: unknown, format: HfFormat): HfSearchHit[] {
    if (!Array.isArray(body)) return [];
    const hits: HfSearchHit[] = [];
    for (const raw of body.slice(0, HF_SEARCH_LIMIT * 2)) {
        if (typeof raw !== "object" || raw === null) continue;
        const entry = raw as Record<string, unknown>;
        const id =
            typeof entry.id === "string"
                ? entry.id
                : typeof entry.modelId === "string"
                  ? entry.modelId
                  : null;
        if (!isRepoId(id)) continue;
        // A private repository never answers an anonymous search, and one
        // that somehow did could not be downloaded without a token.
        if (entry.private === true || entry.disabled === true) continue;
        const [author, name] = id.split("/") as [string, string];
        const pipeline =
            typeof entry.pipeline_tag === "string" ? entry.pipeline_tag.slice(0, 60) : null;
        const updated =
            typeof entry.lastModified === "string" && !Number.isNaN(Date.parse(entry.lastModified))
                ? entry.lastModified
                : null;
        hits.push({
            id,
            author,
            name,
            downloads: count(entry.downloads),
            likes: count(entry.likes),
            updated,
            pipeline,
            // `gated` is false or a string ("auto", "manual") on the Hub.
            gated: entry.gated !== undefined && entry.gated !== false,
            uses: usesOf(stringsOf(entry.tags), pipeline, id),
            format
        });
        if (hits.length >= HF_SEARCH_LIMIT) break;
    }
    return hits;
}

// ---- one repository -----------------------------------------------------------

/** The Hub's address for one repository with its files' sizes and hashes. Pure. */
export function repoUrl(id: string): string {
    if (!isRepoId(id)) throw new Error("not a repository id");
    return `${HF_API}/models/${id}?blobs=true`;
}

export interface HfFile {
    readonly path: string;
    readonly sizeBytes: number;
    /** Lower-case hex, when the Hub keeps the file in LFS and says so. */
    readonly sha256: string | null;
}

export interface HfQuant {
    /** As Ollama's `hf.co/<repo>:<quant>` names it. */
    readonly quant: string;
    readonly bits: number;
    readonly files: readonly HfFile[];
    /** Every file of it together, a projector not included. */
    readonly sizeBytes: number;
    /** Split across `-0000N-of-0000M` files. */
    readonly sharded: boolean;
    /** Why Polaris's model server cannot download it, or null when it can. */
    readonly blocked: "sharded" | "ambiguous" | "mlx" | null;
}

export interface HfRepo {
    readonly id: string;
    readonly format: HfFormat;
    readonly gated: boolean;
    /** Parameters, in billions, when the Hub read them off the GGUF. */
    readonly paramsB: number | null;
    readonly architecture: string | null;
    /** The context the model was trained for, when the GGUF says. */
    readonly contextLength: number | null;
    readonly uses: readonly HfUse[];
    readonly license: string | null;
    /** The vision projector, when there is one: added to the memory a vision model needs. */
    readonly projector: HfFile | null;
    readonly quants: readonly HfQuant[];
    /** For MLX: the whole repository's weights. */
    readonly totalBytes: number;
}

const SHA256 = /^[0-9a-f]{64}$/;

function fileOf(raw: unknown): HfFile | null {
    if (typeof raw !== "object" || raw === null) return null;
    const entry = raw as { rfilename?: unknown; size?: unknown; lfs?: unknown };
    if (typeof entry.rfilename !== "string" || entry.rfilename.length > 300) return null;
    // A path that climbs out of the repository is not a file of it.
    if (entry.rfilename.split("/").some((part) => part === ".." || part === "")) return null;
    const lfs = (typeof entry.lfs === "object" && entry.lfs !== null ? entry.lfs : {}) as {
        sha256?: unknown;
        size?: unknown;
    };
    const size = count(entry.size) || count(lfs.size);
    const sha =
        typeof lfs.sha256 === "string" && SHA256.test(lfs.sha256.toLowerCase())
            ? lfs.sha256.toLowerCase()
            : null;
    return { path: entry.rfilename, sizeBytes: size, sha256: sha };
}

/** Parameters, in billions, from the Hub's GGUF summary or the repository's name. Pure. */
export function paramsOf(gguf: unknown, id: string): number | null {
    const total = (gguf as { total?: unknown } | null)?.total;
    if (typeof total === "number" && Number.isFinite(total) && total > 1e6)
        return Math.round((total / 1e9) * 100) / 100;
    // "Qwen3-30B-A3B", "Llama-3.2-1B", "gemma-3-270m": the first size in the name.
    const named = /(?:^|[-_.])(\d+(?:\.\d+)?)([bm])(?=[-_.]|$)/i.exec(id.split("/").pop() ?? "");
    if (!named) return null;
    const value = Number(named[1]);
    return named[2]!.toLowerCase() === "m" ? Math.round((value / 1000) * 1000) / 1000 : value;
}

/** One repository's model info as the quantizations a person picks from. Null when it is not a model. Pure. */
export function readRepo(body: unknown, format: HfFormat = "gguf"): HfRepo | null {
    if (typeof body !== "object" || body === null) return null;
    const entry = body as Record<string, unknown>;
    const id = typeof entry.id === "string" ? entry.id : null;
    if (!isRepoId(id) || entry.private === true || entry.disabled === true) return null;
    const files = (Array.isArray(entry.siblings) ? entry.siblings.slice(0, 2000) : []).flatMap(
        (raw) => {
            const file = fileOf(raw);
            return file ? [file] : [];
        }
    );
    const gguf =
        typeof entry.gguf === "object" && entry.gguf !== null
            ? (entry.gguf as Record<string, unknown>)
            : null;
    const card =
        typeof entry.cardData === "object" && entry.cardData !== null
            ? (entry.cardData as Record<string, unknown>)
            : {};
    const pipeline = typeof entry.pipeline_tag === "string" ? entry.pipeline_tag : null;
    const tags = stringsOf(entry.tags);
    const isMlx = format === "mlx" || tags.includes("mlx");
    const ggufFiles = files.filter((file) => /\.gguf$/i.test(file.path));
    const projector = ggufFiles.find((file) => /(^|\/)mmproj/i.test(file.path)) ?? null;
    const byQuant = new Map<string, HfFile[]>();
    for (const file of ggufFiles) {
        if (file === projector || /(^|\/)mmproj/i.test(file.path)) continue;
        const quant = quantOf(file.path);
        if (!quant) continue;
        byQuant.set(quant, [...(byQuant.get(quant) ?? []), file]);
    }
    const quants: HfQuant[] = [...byQuant.entries()].map(([quant, list]) => {
        const sharded = list.some((file) => SHARD.test(file.path));
        // Two unsplit files with one quantization: `hf.co/<repo>:<quant>`
        // cannot say which one, so it is not offered rather than guessed.
        const ambiguous = !sharded && list.length > 1;
        return {
            quant,
            bits: quantBits(quant),
            files: list,
            sizeBytes: list.reduce((sum, file) => sum + file.sizeBytes, 0),
            sharded,
            // Ollama pulls one GGUF per model from the Hub; a split one it cannot join.
            blocked: isMlx ? "mlx" : sharded ? "sharded" : ambiguous ? "ambiguous" : null
        };
    });
    quants.sort(
        (a, b) => a.bits - b.bits || a.sizeBytes - b.sizeBytes || a.quant.localeCompare(b.quant)
    );
    const context =
        typeof gguf?.context_length === "number" && gguf.context_length > 0
            ? Math.floor(gguf.context_length)
            : null;
    const weights = files.filter((file) => /\.(safetensors|gguf|bin|npz)$/i.test(file.path));
    const listed = usesOf(tags, pipeline, id);
    return {
        id,
        format: isMlx ? "mlx" : "gguf",
        gated: entry.gated !== undefined && entry.gated !== false,
        paramsB: paramsOf(gguf, id),
        architecture:
            typeof gguf?.architecture === "string" ? gguf.architecture.slice(0, 60) : null,
        contextLength: context,
        uses: projector
            ? HF_USES.filter((use) => use === "vision" || listed.includes(use))
            : listed,
        license: typeof card.license === "string" ? card.license.slice(0, 60) : null,
        projector,
        quants,
        totalBytes: weights.reduce((sum, file) => sum + file.sizeBytes, 0)
    };
}

/**
 * Ollama's name for one quantization of a Hub repository, which is also what
 * it pulls: `hf.co/<owner>/<name>:<quant>`. Null for one it cannot pull. Pure.
 */
export function ollamaRef(
    repo: Pick<HfRepo, "id">,
    quant: Pick<HfQuant, "quant" | "blocked">
): string | null {
    if (quant.blocked || !isRepoId(repo.id)) return null;
    return `hf.co/${repo.id}:${quant.quant}`;
}

/** An `hf.co/<owner>/<name>:<quant>` reference, as Ollama lists it once pulled. */
export const HF_REF = core.HF_REF;

/** Whether `tag` names a model pulled from the Hub. Pure. */
export function isHfRef(tag: unknown): tag is string {
    return typeof tag === "string" && tag.length <= 240 && HF_REF.test(tag) && !tag.includes("..");
}

/** The repository and quantization of a Hub reference. Pure. */
export function readHfRef(tag: string): { repo: string; quant: string } | null {
    if (!isHfRef(tag)) return null;
    const colon = tag.lastIndexOf(":");
    return { repo: tag.slice("hf.co/".length, colon), quant: tag.slice(colon + 1) };
}
