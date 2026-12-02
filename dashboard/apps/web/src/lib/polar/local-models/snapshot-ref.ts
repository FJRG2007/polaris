/**
 * The name of a safetensors snapshot - `hf.co/<owner>/<name>@<commit>`, one
 * repository at one commit - and where it lives in the models volume. Kept
 * apart from `snapshot.ts` so the screen and the model picker can read it
 * without the download's own imports.
 *
 * Pure: imports nothing.
 */

/** `hf.co/<owner>/<name>@<commit>`: one repository at one commit. */
const REPO_PART = "[A-Za-z0-9](?:[A-Za-z0-9._-]{0,94}[A-Za-z0-9_-])?";
const SNAPSHOT_REF = new RegExp(`^hf\\.co/(${REPO_PART}/${REPO_PART})@([0-9a-f]{40})$`);

/** Whether `ref` names a snapshot. Pure. */
export function isSnapshotRef(ref: unknown): ref is string {
    return typeof ref === "string" && ref.length <= 240 && SNAPSHOT_REF.test(ref) && !ref.includes("..");
}

/** The repository and commit of a snapshot reference. Pure. */
export function readSnapshotRef(ref: string): { repo: string; revision: string } | null {
    const match = isSnapshotRef(ref) ? SNAPSHOT_REF.exec(ref) : null;
    return match ? { repo: match[1]!, revision: match[2]! } : null;
}

/** The reference of one repository at one commit. Pure. */
export function snapshotRef(repo: string, revision: string): string {
    const ref = `hf.co/${repo}@${revision}`;
    if (!isSnapshotRef(ref)) throw new Error("not a snapshot");
    return ref;
}

/** Where the models volume is mounted in a runner or download container. */
export const SNAPSHOT_MOUNT = "/models";
/** The folder of the models volume snapshots live in, beside Ollama's own `models/`. */
export const SNAPSHOT_DIR = "polaris-snapshots";

/** A snapshot's folder inside a container. Only ever built from a checked reference. Pure. */
export function snapshotPath(ref: string): string {
    const read = readSnapshotRef(ref);
    if (!read) throw new Error("not a snapshot");
    return `${SNAPSHOT_MOUNT}/${SNAPSHOT_DIR}/${read.repo}/${read.revision}`;
}
