/**
 * The shell that hands a notebook's process a request, starting it when there
 * is none. Says how it went on the marked line `checkout-scripts.ts` reads.
 */

import { createHash } from "node:crypto";
import { MARK } from "./checkout-scripts";
import { shellQuote } from "./session-hooks";
import { NOTEBOOK_KERNEL } from "./notebook-kernel";
import type { NotebookStep } from "@/lib/polar/workbench/notebook-run";

const q = shellQuote;

/** Where a notebook's process keeps what it needs on the machine. */
export const folderOf = (path: string) =>
    `/tmp/polaris-notebook-${createHash("sha256").update(path).digest("hex").slice(0, 24)}`;

/** Base64 in lines a shell reads without trouble. */
const packed = (text: string) =>
    Buffer.from(text, "utf8")
        .toString("base64")
        .replace(/.{1,4096}/g, "$&\n");

/** Hands the notebook's process a request, starting it when there is none. */
export function notebookScript(
    workdir: string,
    path: string,
    step: NotebookStep
): string {
    const folder = path.includes("/") ? path.slice(0, path.lastIndexOf("/")) : ".";
    const head = [
        `say() { printf '%s %s\\n' ${q(MARK)} "$1"; }`,
        `d=${q(folderOf(path))}`,
        `root=${q(workdir)}`,
        // The process of this notebook, and not one that took its number since.
        'alive() { pid=$(cat "$d/pid" 2>/dev/null) && [ -n "$pid" ] && tr "\\0" " " < "/proc/$pid/cmdline" 2>/dev/null | grep -qF "$d/kernel.py"; }'
    ];
    if (step.do === "restart")
        return [
            ...head,
            'alive && kill -9 "$pid" 2>/dev/null',
            'rm -rf -- "$d"',
            "say done"
        ].join("\n");
    const request = step.do === "run" ? { op: "run", cells: step.cells } : { op: "interrupt" };
    return [
        ...head,
        ...(step.do === "interrupt" ? ["alive || { say done; exit 0; }"] : []),
        `cd "$root" 2>/dev/null && cd ${q(`./${folder}`)} 2>/dev/null || { say gone; exit 0; }`,
        // The project's own environment first, whose packages the cells import.
        "py=",
        'for each in "$PWD/.venv/bin/python" "$PWD/venv/bin/python" "$root/.venv/bin/python" "$root/venv/bin/python" "$(command -v python3)" "$(command -v python)"; do',
        '    [ -n "$each" ] && [ -x "$each" ] && { py=$each; break; }',
        "done",
        '[ -n "$py" ] || { say noPython; exit 0; }',
        'umask 077; mkdir -p "$d" && [ ! -L "$d" ] || { say failed; exit 0; }',
        "trap 'rm -f \"$d/ask.$$\"' EXIT",
        "base64 -d > \"$d/ask.$$\" <<'POLARIS_FILE' || { say failed; exit 0; }",
        `${packed(JSON.stringify(request))}POLARIS_FILE`,
        'ask() { [ "$("$py" "$d/kernel.py" "$d" ask < "$d/ask.$$" 2>/dev/null)" = ok ]; }',
        "if alive; then ask && say done || say unreachable; exit 0; fi",
        'base64 -d > "$d/kernel.$$" <<\'POLARIS_FILE\' && mv -f "$d/kernel.$$" "$d/kernel.py" || { say failed; exit 0; }',
        `${packed(NOTEBOOK_KERNEL)}POLARIS_FILE`,
        'rm -f "$d/sock" "$d/state.json"',
        'nohup "$py" "$d/kernel.py" "$d" > /dev/null 2> "$d/log" < /dev/null &',
        "tries=0",
        'while [ "$tries" -lt 50 ]; do',
        '    [ -S "$d/sock" ] && ask && { say done; exit 0; }',
        "    tries=$((tries + 1)); sleep 0.2",
        "done",
        "say failed"
    ].join("\n");
}
