/**
 * The safetensors snapshot of a Hugging Face repository, which vLLM and
 * SGLang run: which repositories qualify, which of a model's quantized
 * versions (AWQ, GPTQ, FP8) fits the machine, the download plan, the small
 * program that downloads it on the model server's machine, and what that
 * program says as it works.
 *
 * - A snapshot is every file the engines read - the weights, the
 *   configuration, the tokenizer - at one commit of the repository, so what
 *   was checked is what runs. Nothing else is fetched: no pickled weights,
 *   no code (`trust_remote_code` stays off), no README.
 * - Every file is checked against the hash the Hub publishes for it: the
 *   SHA-256 of its LFS object for the weights, the git blob SHA-1 for the
 *   small files git keeps itself. A file that does not match is deleted and
 *   the download fails rather than leaving a model nobody can trust.
 * - The download runs in a container on the model server's own machine,
 *   writing into the models volume, and resumes from the part of each file
 *   already there. It prints one JSON line at a time, never the files' bytes;
 *   the dashboard reads those lines and nothing else.
 *
 * Pure: the network half is `snapshots.ts`.
 */

import * as fit from "./fit";
import * as core from "@polaris/core";
import { shortHash, type ComposeSpec } from "@polaris/deploy";
import { isRepoId, paramsOf, type HfUse, usesOf } from "./hf";
import { snapshotPath, SNAPSHOT_MOUNT } from "./snapshot-ref";


// ---- one repository -------------------------------------------------------------------

/** How a repository's weights are stored, as its `quantization_config` names it. */
export type WeightFormat = "bf16" | "fp8" | "awq" | "gptq" | "int8" | "int4" | "mxfp4";

export interface SnapshotFile {
    readonly path: string;
    readonly sizeBytes: number;
    /** The LFS object's SHA-256, for a file git keeps in LFS. */
    readonly sha256: string | null;
    /** The git blob SHA-1, for a file git keeps itself. */
    readonly gitSha1: string | null;
}

export interface SnapshotRepo {
    readonly id: string;
    /** The commit the files were listed at. */
    readonly revision: string;
    readonly gated: boolean;
    readonly format: WeightFormat;
    /** Bits a weight, for the order a person reads them in. */
    readonly bits: number;
    readonly paramsB: number | null;
    readonly architecture: string | null;
    readonly uses: readonly HfUse[];
    readonly files: readonly SnapshotFile[];
    /** The weights' files together. */
    readonly weightsBytes: number;
    /** Every file of the snapshot together. */
    readonly totalBytes: number;
    /** Why it cannot be run on these engines, or null when it can. */
    readonly blocked: "no-safetensors" | "no-config" | "format" | "unverifiable" | "too-many-files" | null;
}

const SHA256 = /^[0-9a-f]{64}$/;
const SHA1 = /^[0-9a-f]{40}$/;
/** The most files one snapshot downloads. A model's are a few dozen; a thousand is something else. */
export const MAX_SNAPSHOT_FILES = 400;
const SAFE_PATH = /^[A-Za-z0-9._-]+(?:\/[A-Za-z0-9._-]+){0,3}$/;

/** Whether a file of a repository belongs to its snapshot: what the engines read, nothing else. Pure. */
export function snapshotWants(path: string): boolean {
    if (!SAFE_PATH.test(path) || path.split("/").some((part) => part === "." || part === ".." || part.startsWith("."))) return false;
    // Llama's repositories carry the original checkpoint again under `original/`.
    if (path.startsWith("original/") || path.includes("/original/")) return false;
    const name = path.split("/").pop()!.toLowerCase();
    if (name.endsWith(".safetensors")) return true;
    if (name.endsWith(".json")) return true;
    return /^(tokenizer\.model|.*\.tiktoken|merges\.txt|vocab\.txt|spiece\.model|sentencepiece\.bpe\.model|chat_template\.jinja|.*\.jinja)$/.test(name);
}

const count = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0);

/** The weights' format and bits from the Hub's `config.quantization_config`. Null for one these engines do not read. Pure. */
export function weightFormatOf(config: unknown, id: string): { format: WeightFormat; bits: number } | null {
    const quant = (typeof config === "object" && config !== null ? (config as { quantization_config?: unknown }).quantization_config : undefined) as
        | { quant_method?: unknown; bits?: unknown; weight_bits?: unknown; config_groups?: unknown; fmt?: unknown }
        | undefined;
    if (!quant || typeof quant !== "object") return { format: "bf16", bits: 16 };
    const method = typeof quant.quant_method === "string" ? quant.quant_method.toLowerCase() : "";
    const bits = count(quant.bits) || count(quant.weight_bits);
    if (method === "awq") return { format: "awq", bits: bits || 4 };
    if (method === "gptq") return { format: "gptq", bits: bits || 4 };
    if (method === "fp8" || method === "fbgemm_fp8") return { format: "fp8", bits: 8 };
    if (method === "mxfp4") return { format: "mxfp4", bits: 4.25 };
    if (method === "compressed-tensors") {
        const text = JSON.stringify(quant.config_groups ?? {}).toLowerCase() + id.toLowerCase();
        if (/fp8|float8/.test(text)) return { format: "fp8", bits: 8 };
        if (/"num_bits":\s*4|w4a16|int4/.test(text)) return { format: "int4", bits: 4 };
        return { format: "int8", bits: 8 };
    }
    // bitsandbytes, HQQ, EETQ and the rest: not what these images are set up to load fast.
    return null;
}

/** One repository's model info as a snapshot these engines can run. Null when it is not a model. Pure. */
export function readSnapshotRepo(body: unknown): SnapshotRepo | null {
    if (typeof body !== "object" || body === null) return null;
    const entry = body as Record<string, unknown>;
    const id = typeof entry.id === "string" ? entry.id : null;
    const revision = typeof entry.sha === "string" && SHA1.test(entry.sha) ? entry.sha : null;
    if (!isRepoId(id) || !revision || entry.private === true || entry.disabled === true) return null;
    const siblings = Array.isArray(entry.siblings) ? entry.siblings.slice(0, 5000) : [];
    let unverifiable = false;
    const files: SnapshotFile[] = [];
    for (const raw of siblings) {
        if (typeof raw !== "object" || raw === null) continue;
        const sibling = raw as { rfilename?: unknown; size?: unknown; blobId?: unknown; lfs?: unknown };
        if (typeof sibling.rfilename !== "string" || !snapshotWants(sibling.rfilename)) continue;
        const lfs = (typeof sibling.lfs === "object" && sibling.lfs !== null ? sibling.lfs : null) as { sha256?: unknown; size?: unknown } | null;
        const sha256 = lfs && typeof lfs.sha256 === "string" && SHA256.test(lfs.sha256.toLowerCase()) ? lfs.sha256.toLowerCase() : null;
        const gitSha1 = !lfs && typeof sibling.blobId === "string" && SHA1.test(sibling.blobId.toLowerCase()) ? sibling.blobId.toLowerCase() : null;
        const sizeBytes = count(lfs?.size) || count(sibling.size);
        if (!sha256 && !gitSha1) unverifiable = true;
        files.push({ path: sibling.rfilename, sizeBytes, sha256, gitSha1 });
    }
    const weights = files.filter((file) => file.path.toLowerCase().endsWith(".safetensors"));
    const config = entry.config;
    const architectures = (typeof config === "object" && config !== null ? (config as { architectures?: unknown }).architectures : null) as unknown;
    const architecture = Array.isArray(architectures) && typeof architectures[0] === "string" ? architectures[0].slice(0, 80) : null;
    const weightFormat = weightFormatOf(config, id);
    const tags = Array.isArray(entry.tags) ? entry.tags.filter((tag): tag is string => typeof tag === "string").slice(0, 200) : [];
    const pipeline = typeof entry.pipeline_tag === "string" ? entry.pipeline_tag : null;
    const total = (entry.safetensors as { total?: unknown } | undefined)?.total;
    const named = paramsOf(null, id);
    const blocked: SnapshotRepo["blocked"] =
        weights.length === 0
            ? "no-safetensors"
            : !files.some((file) => file.path === "config.json")
              ? "no-config"
              : !weightFormat
                ? "format"
                : unverifiable || files.some((file) => file.sizeBytes === 0 && file.sha256 !== null)
                  ? "unverifiable"
                  : files.length > MAX_SNAPSHOT_FILES
                    ? "too-many-files"
                    : null;
    return {
        id,
        revision,
        gated: entry.gated !== undefined && entry.gated !== false,
        format: weightFormat?.format ?? "bf16",
        bits: weightFormat?.bits ?? 16,
        // The name's size first: a packed 4-bit checkpoint counts its int32 words as parameters.
        paramsB: named ?? (typeof total === "number" && total > 1e6 ? Math.round((total / 1e9) * 100) / 100 : null),
        architecture,
        uses: usesOf(tags, pipeline, id),
        files,
        weightsBytes: weights.reduce((sum, file) => sum + file.sizeBytes, 0),
        totalBytes: files.reduce((sum, file) => sum + file.sizeBytes, 0),
        blocked
    };
}

/** The Hub's search for the quantized versions of one model, in safetensors. Pure. */
export function quantizedSearchUrl(baseRepo: string): string {
    if (!isRepoId(baseRepo)) throw new Error("not a repository id");
    const params = new URLSearchParams();
    params.append("filter", `base_model:quantized:${baseRepo}`);
    params.append("filter", "safetensors");
    params.set("sort", "downloads");
    params.set("direction", "-1");
    params.set("limit", "30");
    return `https://huggingface.co/api/models?${params.toString()}`;
}

/** The model a repository is a quantized version of, from its card, or null. Pure. */
export function baseModelOf(body: unknown): string | null {
    const card = (typeof body === "object" && body !== null ? (body as { cardData?: unknown }).cardData : null) as { base_model?: unknown } | null;
    const base = card?.base_model;
    const first = Array.isArray(base) ? base[0] : base;
    return isRepoId(first) ? first : null;
}

// ---- which version fits ------------------------------------------------------------------

/** The least compute capability each format's fast kernels need on these engines. */
const FORMAT_COMPUTE: Record<WeightFormat, number> = { bf16: 7.5, fp8: 8.0, awq: 7.5, gptq: 7.5, int8: 7.5, int4: 7.5, mxfp4: 8.0 };

export interface VariantRating {
    readonly id: string;
    readonly estimate: core.FitEstimate | null;
    /** Why this machine cannot run it on these engines, or null. */
    readonly refusal: "blocked" | "too-large" | "compute" | null;
}

/** Each version rated for one machine at one context, on vLLM's rule: the whole model on the cards. Pure. */
export function rateVariants(
    variants: readonly Pick<SnapshotRepo, "id" | "weightsBytes" | "paramsB" | "format" | "blocked">[],
    hardware: core.LocalHardware | null,
    context: number,
    computeCapability: number | null
): VariantRating[] {
    return variants.map((variant) => {
        if (variant.blocked || variant.weightsBytes === 0) return { id: variant.id, estimate: null, refusal: "blocked" };
        if (computeCapability !== null && computeCapability < FORMAT_COMPUTE[variant.format]) return { id: variant.id, estimate: null, refusal: "compute" };
        if (!hardware) return { id: variant.id, estimate: null, refusal: null };
        const estimate = fit.estimateLoad({ weightsBytes: variant.weightsBytes, paramsB: variant.paramsB, context }, hardware, "vllm");
        return { id: variant.id, estimate, refusal: estimate.placement === "gpu" && estimate.fit !== "no" ? null : "too-large" };
    });
}

/**
 * The version to download for a machine: of those that fit whole on its cards
 * at this context, the most precise - a model in bf16 over its FP8 over its
 * 4-bit AWQ or GPTQ - since all of them answer about as fast from the cards
 * and the larger keeps more of the model; then the model's own publisher's;
 * then the smaller download. Null when none fits. Pure.
 */
export function chooseVariant(
    variants: readonly Pick<SnapshotRepo, "id" | "weightsBytes" | "paramsB" | "format" | "bits" | "blocked">[],
    hardware: core.LocalHardware | null,
    context: number,
    computeCapability: number | null,
    publisher: string | null
): string | null {
    const ratings = new Map(rateVariants(variants, hardware, context, computeCapability).map((rating) => [rating.id, rating]));
    const fitting = variants.filter((variant) => {
        const rating = ratings.get(variant.id);
        return rating !== undefined && rating.refusal === null && rating.estimate !== null;
    });
    fitting.sort(
        (a, b) =>
            b.bits - a.bits ||
            Number(publisher !== null && b.id.startsWith(`${publisher}/`)) - Number(publisher !== null && a.id.startsWith(`${publisher}/`)) ||
            a.weightsBytes - b.weightsBytes ||
            a.id.localeCompare(b.id)
    );
    return fitting[0]?.id ?? null;
}

// ---- the download -------------------------------------------------------------------------

export interface DownloadPlan {
    readonly repo: string;
    readonly revision: string;
    readonly files: readonly SnapshotFile[];
}

/** The plan for one snapshot, or null for one that cannot be downloaded as listed. Pure. */
export function planDownload(repo: SnapshotRepo): DownloadPlan | null {
    if (repo.blocked) return null;
    for (const file of repo.files) if (!snapshotWants(file.path) || (!file.sha256 && !file.gitSha1)) return null;
    return { repo: repo.id, revision: repo.revision, files: repo.files };
}

/** The image the download runs in: Docker's official Python, small and pinned by digest. */
export const DOWNLOADER_IMAGE = "python:3.13-alpine3.24@sha256:9ef1a599f863231c3d91e941389bfdc4a2d6070557243d54df1a4e57015b960e";

/**
 * The program the download container runs. Standard library only: TLS is
 * verified against the image's certificates, a redirect off the Hub's own
 * host never carries the token, each file is resumed from its `.part` (whose
 * bytes are hashed again first), checked, then renamed into place, and a
 * file already checked is recorded so a resume skips it.
 */
export const DOWNLOADER_SCRIPT = String.raw`import base64, hashlib, json, os, sys, time, shutil, errno, urllib.request, urllib.error, urllib.parse
plan = json.loads(base64.b64decode(os.environ["POLARIS_PLAN"]).decode())
token = os.environ.get("HF_TOKEN") or None
root = plan["dir"]
def say(obj):
    print(json.dumps(obj), flush=True)
class Fail(Exception):
    pass
if plan.get("remove"):
    shutil.rmtree(root, ignore_errors=True)
    say({"t": "removed"})
    sys.exit(0)
class Stay(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None
opener = urllib.request.build_opener(Stay)
def fetch(url, start):
    for hop in range(10):
        parts = urllib.parse.urlsplit(url)
        if parts.scheme != "https":
            raise Fail("registry")
        headers = {"User-Agent": "polaris-snapshot"}
        if start:
            headers["Range"] = "bytes=%d-" % start
        if token and parts.hostname == "huggingface.co":
            headers["Authorization"] = "Bearer " + token
        try:
            return opener.open(urllib.request.Request(url, headers=headers), timeout=60)
        except urllib.error.HTTPError as error:
            if error.code in (301, 302, 303, 307, 308) and error.headers.get("Location"):
                url = urllib.parse.urljoin(url, error.headers.get("Location"))
                continue
            if error.code in (401, 403):
                raise Fail("auth")
            if error.code == 404:
                raise Fail("not-found")
            raise Fail("registry")
    raise Fail("registry")
def main():
    os.makedirs(root, exist_ok=True)
    real = os.path.realpath(root)
    marks = os.path.join(root, ".polaris-verified.json")
    try:
        with open(marks) as handle:
            checked = json.load(handle)
    except Exception:
        checked = {}
    files = plan["files"]
    total = sum(item["size"] for item in files)
    before = 0
    said = 0.0
    for index, item in enumerate(files):
        final = os.path.join(root, item["path"])
        if not os.path.realpath(final).startswith(real + os.sep):
            raise Fail("registry")
        expect = item.get("sha256") or item.get("sha1")
        if checked.get(item["path"]) == expect and os.path.isfile(final) and os.path.getsize(final) == item["size"]:
            before += item["size"]
            continue
        os.makedirs(os.path.dirname(final), exist_ok=True)
        part = final + ".part"
        url = "https://huggingface.co/%s/resolve/%s/%s" % (plan["repo"], plan["revision"], urllib.parse.quote(item["path"]))
        tries = 0
        while True:
            have = os.path.getsize(part) if os.path.isfile(part) else 0
            if have > item["size"]:
                os.remove(part)
                have = 0
            digest = hashlib.sha256() if item.get("sha256") else hashlib.sha1(b"blob %d\0" % item["size"])
            if have:
                with open(part, "rb") as handle:
                    for chunk in iter(lambda: handle.read(1 << 20), b""):
                        digest.update(chunk)
            try:
                if have < item["size"]:
                    response = fetch(url, have)
                    if have and response.status != 206:
                        have = 0
                        digest = hashlib.sha256() if item.get("sha256") else hashlib.sha1(b"blob %d\0" % item["size"])
                    with open(part, "ab" if have else "wb") as handle:
                        while True:
                            chunk = response.read(1 << 20)
                            if not chunk:
                                break
                            if have + len(chunk) > item["size"]:
                                raise Fail("size")
                            handle.write(chunk)
                            digest.update(chunk)
                            have += len(chunk)
                            now = time.monotonic()
                            if now - said >= 2:
                                said = now
                                say({"t": "p", "r": before + have, "n": total, "f": index})
                    if have < item["size"]:
                        # The connection closed early: resumed like any other break.
                        raise OSError("short read")
                break
            except Fail:
                raise
            except OSError as error:
                if getattr(error, "errno", None) in (errno.ENOSPC, errno.EDQUOT):
                    raise Fail("disk")
                tries += 1
                if tries > 6:
                    raise Fail("offline")
                time.sleep(min(30, 2 ** tries))
        if have != item["size"]:
            raise Fail("size")
        if digest.hexdigest() != expect:
            os.remove(part)
            raise Fail("checksum")
        os.replace(part, final)
        checked[item["path"]] = expect
        with open(marks + ".tmp", "w") as handle:
            json.dump(checked, handle)
        os.replace(marks + ".tmp", marks)
        before += item["size"]
        say({"t": "p", "r": before, "n": total, "f": index})
    say({"t": "ok", "r": total, "n": total})
try:
    main()
except Fail as failure:
    say({"t": "err", "c": str(failure)})
    sys.exit(1)
except OSError as error:
    say({"t": "err", "c": "disk" if getattr(error, "errno", None) in (errno.ENOSPC, errno.EDQUOT) else "registry"})
    sys.exit(1)
`;

/** The compose project (and container) of one snapshot's download. Pure. */
export function downloadProject(engineId: string, ref: string): string {
    return `polaris-snapshot-${shortHash(`${engineId}\n${ref}`, 8)}`;
}

/**
 * The container that downloads one snapshot into the models volume - or,
 * with `remove`, deletes its folder - and exits. The plan rides the
 * environment as base64, the program the command line the same way, so no
 * value carries a newline to the host daemon; the token, when there is one,
 * rides the environment only. Pure.
 */
export function downloadSpec(input: {
    readonly project: string;
    readonly ref: string;
    readonly plan: DownloadPlan | null;
    readonly volume: string;
    readonly token: string | null;
    readonly remove?: boolean;
}): ComposeSpec {
    const dir = snapshotPath(input.ref);
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(input.project)) throw new Error("not a download name");
    if (input.token !== null && !/^[A-Za-z0-9_-]{8,256}$/.test(input.token)) throw new Error("not a token");
    const plan = input.remove
        ? { dir, remove: true }
        : {
              dir,
              repo: input.plan!.repo,
              revision: input.plan!.revision,
              files: input.plan!.files.map((file) => ({
                  path: file.path,
                  size: file.sizeBytes,
                  ...(file.sha256 ? { sha256: file.sha256 } : { sha1: file.gitSha1 })
              }))
          };
    const script = Buffer.from(DOWNLOADER_SCRIPT, "utf8").toString("base64");
    return {
        project: input.project,
        services: [
            {
                name: input.project,
                image: DOWNLOADER_IMAGE,
                pullPolicy: "missing",
                env: {
                    POLARIS_PLAN: Buffer.from(JSON.stringify(plan), "utf8").toString("base64"),
                    ...(input.token ? { HF_TOKEN: input.token } : {})
                },
                ports: [],
                volumes: [{ source: input.volume, target: SNAPSHOT_MOUNT, kind: "volume" }],
                labels: { "polaris.role": "polar-snapshot" },
                entrypoint: ["python3", "-c", `import base64;exec(base64.b64decode('${script}').decode())`],
                networks: [],
                restart: "no"
            }
        ],
        volumes: [],
        networks: [],
        externalVolumes: [input.volume]
    };
}

export const SNAPSHOT_FAILURES = ["offline", "checksum", "disk", "not-found", "registry", "size", "auth"] as const;
export type SnapshotFailure = (typeof SNAPSHOT_FAILURES)[number];

export type DownloadProgress =
    | { readonly state: "running"; readonly received: number; readonly total: number }
    | { readonly state: "done"; readonly received: number; readonly total: number }
    | { readonly state: "failed"; readonly code: SnapshotFailure; readonly received: number }
    | { readonly state: "removed" };

/** The last thing the download program said, from the end of its output, or null before its first line. Pure. */
export function readProgress(output: string): DownloadProgress | null {
    const lines = output.split("\n").slice(-200).reverse();
    let received = 0;
    for (const raw of lines) {
        const line = raw.trim().replace(/^\S+\s+\|\s+/, "");
        if (!line.startsWith("{")) continue;
        let parsed: { t?: unknown; r?: unknown; n?: unknown; c?: unknown };
        try {
            parsed = JSON.parse(line) as typeof parsed;
        } catch {
            continue;
        }
        if (parsed.t === "p" || parsed.t === "ok") {
            const value = { received: count(parsed.r), total: count(parsed.n) };
            if (parsed.t === "ok") return { state: "done", ...value };
            return { state: "running", ...value };
        }
        if (parsed.t === "err") {
            const code = (SNAPSHOT_FAILURES as readonly string[]).includes(String(parsed.c)) ? (parsed.c as SnapshotFailure) : "registry";
            // The bytes before the failure, from the line before it.
            for (const before of lines.slice(lines.indexOf(raw) + 1)) {
                const match = /"r":\s*(\d+)/.exec(before);
                if (match) {
                    received = Number(match[1]);
                    break;
                }
            }
            return { state: "failed", code, received };
        }
        if (parsed.t === "removed") return { state: "removed" };
    }
    return null;
}
