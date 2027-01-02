/**
 * A checkout's paths as the rows of a folder tree. Pure, and flat: only the
 * rows of open folders exist, so a repository of any size draws a window.
 */

export interface TreeRow {
    readonly path: string;
    readonly name: string;
    readonly depth: number;
    readonly folder: boolean;
    readonly open: boolean;
}

interface Folder {
    readonly folders: Map<string, Folder>;
    readonly files: string[];
}

const byName = new Intl.Collator("en", { numeric: true, sensitivity: "base" }).compare;

/** `empty` names folders with no file in them, which a list of files cannot. */
/** Whether a path is a dotfile, or sits in a folder that is one. */
export function isDotPath(path: string): boolean {
    return path.split("/").some((part) => part.startsWith("."));
}

export function treeOf(paths: readonly string[], empty: readonly string[] = []): Folder {
    const root: Folder = { folders: new Map(), files: [] };
    const folderAt = (parts: readonly string[]): Folder => {
        let at = root;
        for (const part of parts) {
            let next = at.folders.get(part);
            if (!next) at.folders.set(part, (next = { folders: new Map(), files: [] }));
            at = next;
        }
        return at;
    };
    for (const path of paths) {
        const parts = path.split("/").filter(Boolean);
        const name = parts.pop();
        if (name) folderAt(parts).files.push(name);
    }
    for (const path of empty) folderAt(path.split("/").filter(Boolean));
    return root;
}

/** The rows on screen: folders first, by name. A folder holding only another
 *  folder shares its row ("src/lib"), so depth is not spent on empty steps. */
export function treeRows(root: Folder, open: ReadonlySet<string>): TreeRow[] {
    const rows: TreeRow[] = [];
    const walk = (folder: Folder, prefix: string, depth: number): void => {
        for (const first of [...folder.folders.keys()].sort(byName)) {
            let name = first;
            let at = folder.folders.get(first)!;
            while (at.files.length === 0 && at.folders.size === 1) {
                const [only, inside] = at.folders.entries().next().value!;
                name = `${name}/${only}`;
                at = inside;
            }
            const path = prefix + name;
            const isOpen = open.has(path);
            rows.push({ path, name, depth, folder: true, open: isOpen });
            if (isOpen) walk(at, `${path}/`, depth + 1);
        }
        for (const name of [...folder.files].sort(byName))
            rows.push({ path: prefix + name, name, depth, folder: false, open: false });
    };
    walk(root, "", 0);
    return rows;
}

/** The files a search finds, a match in the name before one in its folders. */
export function searchFiles(paths: readonly string[], text: string, most: number): TreeRow[] {
    const words = text.toLowerCase().split(/\s+/).filter(Boolean);
    const inName: string[] = [];
    const inPath: string[] = [];
    for (const path of paths) {
        const low = path.toLowerCase();
        if (!words.every((word) => low.includes(word))) continue;
        const name = low.slice(low.lastIndexOf("/") + 1);
        (words.every((word) => name.includes(word)) ? inName : inPath).push(path);
        if (inName.length >= most) break;
    }
    return [...inName, ...inPath].slice(0, most).map((path) => ({
        path,
        name: path.slice(path.lastIndexOf("/") + 1),
        depth: 0,
        folder: false,
        open: false
    }));
}
