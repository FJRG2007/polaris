/**
 * The model a repository runs on, as stored and as shown.
 *
 * A repository either names one (`provider/model`) or is left on Automatic:
 * the stored word is `auto`, and Polaris resolves it to the best model the
 * owner has a key for each time a run starts, so a repository added with no
 * choices at all still runs. Pure and client-safe.
 */

/** What an Automatic repository stores in its model column. */
export const AUTOMATIC_REPO_MODEL = "auto";

/** Whether a stored model means "Polaris picks". An empty one reads the same. */
export function isAutomaticRepoModel(model: string | null | undefined): boolean {
    const value = (model ?? "").trim().toLowerCase();
    return value === "" || value === AUTOMATIC_REPO_MODEL;
}

/**
 * Why a source cannot run a repository's work, as a code the screen has words for.
 *
 * `address`: the run is on GitHub's runners and this instance has no public
 * address they could call. `polar`: the account is not allowed Polar, which the
 * instance's model API needs.
 */
export type RepoSourceRefusal = "plan" | "machine" | "server" | "address" | "polar";

/** What a model stored for a run that calls THROUGH this instance starts with. */
export const INSTANCE_MODEL_PREFIX = "polaris";

/** A character a stored model slug may keep as it is; every other one is `_XX` (so `_` itself too). */
const PLAIN = /[A-Za-z0-9.-]/;

function escapeModel(model: string): string {
    // A segment must start with a letter or digit. One that does not (or that
    // starts with the marker letter itself) leads with `Z` and escapes its
    // first character, which `unescapeModel` undoes.
    const lead = !/^[A-Za-z0-9]/.test(model) || model.startsWith("Z");
    let out = lead ? "Z" : "";
    let first = lead;
    for (const char of model) {
        if (PLAIN.test(char) && !first) {
            out += char;
            continue;
        }
        first = false;
        for (const byte of new TextEncoder().encode(char))
            out += `_${byte.toString(16).toUpperCase().padStart(2, "0")}`;
    }
    return out;
}

function unescapeModel(raw: string): string | null {
    const text = raw.startsWith("Z") ? raw.slice(1) : raw;
    if (/_(?![0-9A-F]{2})/.test(text)) return null;
    const bytes: number[] = [];
    for (let at = 0; at < text.length; ) {
        if (text[at] === "_") {
            bytes.push(parseInt(text.slice(at + 1, at + 3), 16));
            at += 3;
        } else {
            bytes.push(text.charCodeAt(at));
            at += 1;
        }
    }
    try {
        return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bytes));
    } catch {
        return null;
    }
}

/**
 * The stored slug of a model this instance serves - a plan, a computer, a
 * deployment server: `polaris/<provider>/<model>`. A run on it calls the
 * instance's own model API (`compatModelOf`), so no sign-in leaves Polaris.
 * Null when it does not fit a slug (too long).
 */
export function instanceModelSlug(provider: string, model: string): string | null {
    const slug = `${INSTANCE_MODEL_PREFIX}/${provider}/${escapeModel(model)}`;
    return slug.length <= 120 ? slug : null;
}

/** The `provider/model` the instance's API names, for a stored instance slug; else null. */
export function compatModelOf(slug: string): string | null {
    const parts = slug.split("/");
    if (parts.length !== 3 || parts[0] !== INSTANCE_MODEL_PREFIX || !parts[1] || !parts[2]) return null;
    const model = unescapeModel(parts[2]);
    return model === null || model === "" ? null : `${parts[1]}/${model}`;
}

/** Whether a stored model is one a run reaches through this instance. */
export function isInstanceModel(slug: string): boolean {
    return compatModelOf(slug) !== null;
}

/** The one key a pick is stored under in a model-choices answer. */
export function repoSlugKey(sourceKey: string, model: string | null): string {
    return `${sourceKey}|${model ?? ""}`;
}

/**
 * The sources a repository run on this execution cannot use, with why. On
 * GitHub's runners a source served through this instance needs the instance to
 * have an address they can call; on a pool's own machines and on the server
 * the run reaches it as it reaches everything else. Pure.
 */
export function unavailableFor(
    choices: {
        unavailable: Record<string, RepoSourceRefusal>;
        viaInstance: readonly string[];
        publicAddress: boolean;
    },
    execution: string | null | undefined
): Record<string, RepoSourceRefusal> {
    const out = { ...choices.unavailable };
    if (execution === "actions" && !choices.publicAddress)
        for (const key of choices.viaInstance) out[key] ??= "address";
    return out;
}
