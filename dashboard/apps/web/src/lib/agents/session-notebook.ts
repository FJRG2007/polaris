/**
 * Running the cells of a Python notebook on a session's machine: one process
 * per notebook keeps its variables (`notebook-kernel.ts`), a request is handed
 * to it, and what its cells show is read from the file it keeps.
 *
 * It runs whatever the cells say, so only for whoever started the session, and
 * only where the machine is the session's own.
 */

import { z } from "zod";
import { folderOf, notebookScript } from "./notebook-script";
import type { SessionView } from "./session-service";
import { checkoutOf, readAll } from "./session-files";
import * as notebook from "@/lib/polar/workbench/notebook-run";
import { checkedPaths, run, type CheckoutProblem } from "./session-checkout";

const MAX_STATE_BYTES = 24 * 1024 * 1024;

const mayRun = (session: SessionView, userId: string) =>
    session.place === "local" && session.ownerId === userId;

/** What the cells of a notebook showed since `since`, or no run when its
 *  process never started here. */
export async function notebookState(
    session: SessionView,
    input: { path: string; since?: { kernel: string; turn: number } },
    userId: string
): Promise<notebook.NotebookAnswer> {
    const [path] = checkedPaths([input.path]) ?? [];
    if (!path) return { ok: false, problem: "path" };
    if (!mayRun(session, userId)) return { ok: true, may: false, run: null };
    const checkout = await checkoutOf(session.id).catch(() => null);
    if (!checkout) return { ok: false, problem: "unreachable" };
    let body: Buffer | null;
    try {
        body = await checkout.use(async (ports) =>
            readAll(
                await ports.readFile(checkout.containerId, `${folderOf(path)}/state.json`),
                MAX_STATE_BYTES
            )
        );
    } catch {
        // No file: nothing ran, or the machine is another one since.
        return { ok: true, may: true, run: null };
    }
    // A machine answers a file that is not there with nothing at all, too.
    if (body?.length === 0) return { ok: true, may: true, run: null };
    const state = notebook.readRun(body?.toString("utf8") ?? "");
    if (!state) return { ok: false, problem: "unreachable" };
    const after = state.kernel === input.since?.kernel ? input.since.turn : 0;
    const changed = Object.entries(state.cells).filter(([, cell]) => cell.turn > after);
    return { ok: true, may: true, run: { ...state, cells: Object.fromEntries(changed) } };
}

const ANSWERS = z.enum(["done", "noPython", "gone", "unreachable", "failed"]);

export async function stepNotebook(
    session: SessionView,
    input: { path: string; step: notebook.NotebookStep },
    userId: string
): Promise<{ ok: boolean; problem?: CheckoutProblem | "missing" | "noPython" }> {
    const [path] = checkedPaths([input.path]) ?? [];
    if (!path) return { ok: false, problem: "path" };
    if (!mayRun(session, userId)) return { ok: false, problem: "missing" };
    const ran = await run(session, (workdir) => notebookScript(workdir, path, input.step));
    if ("problem" in ran) return { ok: false, problem: ran.problem };
    const word = ANSWERS.catch("failed").parse(ran.said.word);
    return word === "done" ? { ok: true } : { ok: false, problem: word };
}
