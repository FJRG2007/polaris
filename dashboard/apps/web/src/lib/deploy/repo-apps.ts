/**
 * The apps a repository holds in folders of its own, so several of them can be
 * deployed in one go. A folder counts when something there can be run: it has a
 * Dockerfile, a start script or a stack the builder knows.
 */

import { detectBuild, LANGUAGE_FILES, slugify, type PackageManifest } from "@polaris/deploy";

export interface RepoApp {
    /** Its folder, which is also what the service's root directory is set to. */
    readonly directory: string;
    readonly name: string;
    /** What it is made with, or null when only its Dockerfile knows. */
    readonly framework: string | null;
    readonly builder: "dockerfile" | "nixpacks";
}

interface Reader {
    text(path: string): Promise<string | undefined>;
}

/** Folders deep an app is looked for: `apps/team/web`. */
const DEEPEST = 3;
/** Folders read: each one is a call or two to the server it is on. */
const FOLDERS_MOST = 24;
/** Where nothing is meant to be deployed. */
const NEVER = /(^|\/)(node_modules|vendor|dist|build|out|target|tests?|__tests__|e2e|fixtures?|examples?|docs?|scripts|templates?|\.[^/]+)(\/|$)/i;
/** Where the shared code usually is: only what starts by itself is an app there. */
const SHARED = /(^|\/)(packages|libs?|crates|modules)(\/|$)/i;

function manifestOf(text: string | undefined): PackageManifest | null {
    try {
        const read: unknown = text ? JSON.parse(text) : null;
        return read && typeof read === "object" && !Array.isArray(read) ? (read as PackageManifest) : null;
    } catch {
        return null;
    }
}

/** The apps in `tree`, closest to the top first. Empty unless there are several:
 *  one alone is the repository's own app, and the form already asks for it. */
export async function appsIn(
    reader: Reader,
    tree: ReadonlyMap<string, "blob" | "tree">
): Promise<RepoApp[]> {
    const markers = new Set<string>(["Dockerfile", "package.json", ...LANGUAGE_FILES]);
    const folders = new Map<string, string[]>();
    for (const path of tree.keys()) {
        const cut = path.lastIndexOf("/");
        const directory = cut < 0 ? "" : path.slice(0, cut);
        const names = folders.get(directory);
        if (names) names.push(path.slice(cut + 1));
        else folders.set(directory, [path.slice(cut + 1)]);
    }
    const depth = (directory: string) => directory.split("/").length;
    const candidates = [...folders]
        .filter(
            ([directory, names]) =>
                directory !== "" &&
                depth(directory) <= DEEPEST &&
                !NEVER.test(directory) &&
                names.some((name) => markers.has(name))
        )
        .sort(([left], [right]) => depth(left) - depth(right) || left.localeCompare(right))
        .slice(0, FOLDERS_MOST);
    if (candidates.length < 2) return [];
    const found = await Promise.all(candidates.map((entry) => appAt(reader, ...entry)));
    const apps = found.filter((app): app is RepoApp => app !== null);
    return apps.length > 1 ? withOwnNames(apps) : [];
}

/** Two apps called `server` would ask for the same service: each takes its whole
 *  folder as its name instead. */
function withOwnNames(apps: readonly RepoApp[]): RepoApp[] {
    const times = new Map<string, number>();
    for (const app of apps) times.set(slugify(app.name), (times.get(slugify(app.name)) ?? 0) + 1);
    return apps.map((app) => {
        const slug = slugify(app.name);
        return slug && times.get(slug) === 1
            ? app
            : { ...app, name: app.directory.replaceAll("/", "-") };
    });
}

async function appAt(reader: Reader, directory: string, names: string[]): Promise<RepoApp | null> {
    const texts: Record<string, string> = {};
    await Promise.all(
        names
            .filter((name) => name === "package.json" || (LANGUAGE_FILES as readonly string[]).includes(name))
            .map(async (name) => {
                const text = await reader.text(`${directory}/${name}`);
                if (text !== undefined) texts[name] = text;
            })
    );
    const manifest = manifestOf(texts["package.json"]);
    const starts = Boolean(manifest?.scripts?.start);
    const detected = detectBuild(
        { levels: [{ path: directory, files: names, manifest: manifest ?? undefined, texts }] },
        { languages: true }
    );
    const dockerfile = names.includes("Dockerfile");
    const runs = starts || Boolean(detected?.start ?? detected?.image);
    if (!dockerfile && !(SHARED.test(directory) ? starts : runs)) return null;
    const own = typeof manifest?.name === "string" ? manifest.name.split("/").pop()?.trim() : "";
    return {
        directory,
        name: own || (directory.split("/").pop() ?? directory),
        framework: detected?.framework ?? (manifest ? "Node.js" : null),
        builder: dockerfile ? "dockerfile" : "nixpacks"
    };
}
