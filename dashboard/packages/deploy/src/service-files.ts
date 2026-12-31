/**
 * Files a service is given at a path of its own: a configuration file, a
 * certificate, a key. Each is written on the machine under the mount root and
 * mounted read-only, named by a digest of what it holds - so a file that
 * changed is a mount that changed, and compose replaces the container.
 *
 * The host daemon does the same on Polaris's own machine
 * (`crates/polaris-hostd/src/service_files.rs`); this is the half a server
 * reached over SSH runs.
 */

import { createHash } from "node:crypto";

/** The folder under the mount root that holds them, one folder per project. */
export const SERVICE_FILES_DIR = ".service-files";

/** A file as a plan names it. */
export interface ServiceFile {
    readonly path: string;
    readonly content: string;
}

/** The same, with the name it is written under. */
export interface ComposeSpecFile extends ServiceFile {
    readonly id: string;
}

export function composeFiles(files: readonly ServiceFile[]): ComposeSpecFile[] {
    return files.map(({ path, content }) => ({
        id: createHash("sha256").update(`${path}\0${content}`).digest("hex").slice(0, 32),
        path,
        content
    }));
}

/** The folder of one project's files. */
export function serviceFilesDir(mountRoot: string, project: string): string {
    return `${mountRoot}/${SERVICE_FILES_DIR}/${project}`;
}

const HEX_ID = /^[0-9a-f]{32}$/;

/**
 * The script that writes a project's files on a server, and what it reads: a
 * line per file with its id and its content in base64. On stdin because a
 * command line is readable by everybody on the machine and bounded in length.
 *
 * What neither `files` nor the compose file being replaced names is removed; a
 * container still running until compose replaces it keeps its own. Null when
 * the project has no file to write.
 */
export function writeFilesScript(
    dir: string,
    composeFile: string,
    files: readonly ComposeSpecFile[],
    quote: (value: string) => string
): { readonly script: string; readonly input: string } | null {
    if (files.length === 0) return null;
    if (files.some((file) => !HEX_ID.test(file.id))) throw new Error("invalid file id");
    const wanted = files.map((file) => file.id).join(" ");
    const script = [
        "set -e",
        "umask 077",
        `d=${quote(dir)}`,
        `c=${quote(composeFile)}`,
        'mkdir -p "$d"',
        'while read -r id data; do printf %s "$data" | base64 -d > "$d/$id.new"; chmod 444 "$d/$id.new"; mv -f "$d/$id.new" "$d/$id"; done',
        `for f in "$d"/*; do n=\${f##*/}; case " ${wanted} " in *" $n "*) continue;; esac; grep -qsF "$n" "$c" || rm -f "$f"; done`
    ].join("\n");
    const input = files
        .map((file) => `${file.id} ${Buffer.from(file.content, "utf8").toString("base64")}\n`)
        .join("");
    return { script, input };
}
