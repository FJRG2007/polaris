/**
 * The packages a session's machine keeps downloaded, and dropping them to make
 * room. Only what a tool fetches again by itself: never something installed, a
 * build, or a folder that can hold the person's own artifacts.
 *
 * Server-only.
 */

import { inMachine } from "./processes";

/** Each tool's download cache, from the home folder. */
const CACHES = [
    ["npm", ".npm/_cacache"],
    ["pnpm", ".local/share/pnpm/store"],
    ["yarn", ".cache/yarn"],
    ["yarn", ".yarn/berry/cache"],
    ["bun", ".bun/install/cache"],
    ["pip", ".cache/pip"],
    ["uv", ".cache/uv"],
    ["cargo", ".cargo/registry/cache"],
    ["go", ".cache/go-build"],
    ["go", "go/pkg/mod/cache/download"],
    ["gradle", ".gradle/caches"],
    ["composer", ".cache/composer"]
] as const;

export interface MachineCaches {
    readonly caches: readonly { readonly tool: string; readonly bytes: number }[];
}

const EACH = [
    'cd "${HOME:?}" || exit 0',
    `for entry in ${CACHES.map(([tool, path]) => `${tool}:${path}`).join(" ")}; do`,
    "  tool=${entry%%:*} dir=${entry#*:}",
    // A link could lead to a folder that is no cache at all.
    '  [ -d "$dir" ] && [ "$(cd -P "$dir" && pwd)" = "$(pwd -P)/$dir" ] || continue'
];

export const SIZES_SCRIPT = [
    ...EACH,
    '  echo "cache $tool $(du -sk "$dir" 2>/dev/null | cut -f1)"',
    "done"
].join("\n");

export const CLEAR_SCRIPT = [...EACH, '  rm -rf -- "$dir"', "done", "echo cleared"].join("\n");

/** What `SIZES_SCRIPT` printed, a tool with two folders as one. Pure. */
export function readCaches(output: string): MachineCaches {
    const sizes = new Map<string, number>();
    for (const line of output.split("\n")) {
        const row = /^cache (\w+) (\d+)$/.exec(line.trim());
        if (row) sizes.set(row[1]!, (sizes.get(row[1]!) ?? 0) + Number(row[2]) * 1024);
    }
    return {
        caches: [...sizes]
            .map(([tool, bytes]) => ({ tool, bytes }))
            // An empty folder is a few kilobytes of nothing.
            .filter((cache) => cache.bytes >= 1024 * 1024)
            .sort((a, b) => b.bytes - a.bytes)
    };
}

export async function machineCaches(sessionId: string): Promise<MachineCaches | null> {
    const output = await inMachine(sessionId, SIZES_SCRIPT);
    return output === null ? null : readCaches(output);
}

export async function clearCaches(sessionId: string): Promise<"gone" | null> {
    return (await inMachine(sessionId, CLEAR_SCRIPT)) === null ? "gone" : null;
}
