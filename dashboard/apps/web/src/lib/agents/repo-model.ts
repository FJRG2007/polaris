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

/** Why a source cannot run a repository's work, as a code the screen has words for. */
export type RepoSourceRefusal = "plan" | "machine" | "server";

/** The one key a pick is stored under in a model-choices answer. */
export function repoSlugKey(sourceKey: string, model: string | null): string {
    return `${sourceKey}|${model ?? ""}`;
}
