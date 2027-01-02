"use client";

/**
 * Running a notebook's cells from the screen: what its process says is read
 * when the notebook opens and while something runs, and what finished is put
 * into the notebook's text, to be saved like anything typed.
 */

import * as book from "@/lib/polar/workbench/notebook-run";
import { useCallback, useEffect, useRef, useState } from "react";
import * as checkout from "@/components/agents/sessions/checkout-client";

const ASK_MS = 800;
/** How many times in a row the machine may not answer before it is said. */
const MOST_MISSES = 5;
/** The longest file the editor saves. */
const MAX_BYTES = 512 * 1024;

export type RunProblem = Exclude<checkout.NotebookStepAnswer["problem"], undefined> | "offline";

export function useNotebookRun(input: {
    sessionId: string;
    path: string;
    text: string;
    /** Whether the file can be changed from here. */
    onChange?: (text: string) => void;
}) {
    const { sessionId, path, text, onChange } = input;
    const [may, setMay] = useState(false);
    const [run, setRun] = useState<book.NotebookRun | null>(null);
    const [problem, setProblem] = useState<RunProblem | null>(null);
    const [starting, setStarting] = useState(false);
    const [tooBig, setTooBig] = useState(false);
    const known = useRef<book.NotebookRun | null>(null);
    /** The cells whose results belong in the file: what ran while it was open. */
    const asked = useRef(new Set<string>());

    const read = useCallback(
        async (signal?: AbortSignal) => {
            const since = known.current
                ? { kernel: known.current.kernel, turn: known.current.turn }
                : undefined;
            const answer = await checkout.notebookState(sessionId, { path, since }, signal);
            if (signal?.aborted) return false;
            if (!answer.ok) throw new Error(answer.problem);
            setMay(answer.may);
            known.current = answer.run ? book.mergeRun(known.current, answer.run) : null;
            for (const id of known.current
                ? [known.current.running ?? "", ...known.current.queue]
                : [])
                if (id) asked.current.add(id);
            setRun(known.current);
            return true;
        },
        [sessionId, path]
    );

    useEffect(() => {
        const controller = new AbortController();
        known.current = null;
        asked.current.clear();
        setRun(null);
        // Nothing is said when this one fails: the notebook is still there to read.
        read(controller.signal).catch(() => undefined);
        return () => controller.abort();
    }, [read]);

    const busy = book.isBusy(run);
    useEffect(() => {
        if (!busy) return;
        const controller = new AbortController();
        let misses = 0;
        let timer: ReturnType<typeof setTimeout>;
        const again = async () => {
            if (!document.hidden)
                try {
                    await read(controller.signal);
                    misses = 0;
                } catch {
                    if (controller.signal.aborted) return;
                    misses += 1;
                    if (misses === MOST_MISSES) setProblem("unreachable");
                }
            if (!controller.signal.aborted) timer = setTimeout(again, ASK_MS * (1 + misses));
        };
        timer = setTimeout(again, ASK_MS);
        return () => {
            controller.abort();
            clearTimeout(timer);
        };
    }, [busy, read]);

    // What finished goes into the file, once.
    useEffect(() => {
        if (!run || !onChange || asked.current.size === 0) return;
        const over = Object.entries(run.cells).filter(
            ([id, cell]) =>
                asked.current.has(id) && (cell.state === "done" || cell.state === "failed")
        );
        if (over.length === 0) return;
        for (const [id] of over) asked.current.delete(id);
        const next = book.withResults(text, { ...run, cells: Object.fromEntries(over) });
        if (next === text) return;
        const fits = new Blob([next]).size <= MAX_BYTES;
        setTooBig(!fits);
        if (fits) onChange(next);
    }, [run, text, onChange]);

    const step = async (what: book.NotebookStep) => {
        setProblem(null);
        setStarting(true);
        try {
            const answer = await checkout.stepNotebook(sessionId, { path, step: what });
            if (!answer.ok) return setProblem(answer.problem ?? "failed");
            if (what.do === "run") for (const cell of what.cells) asked.current.add(cell.id);
            else if (what.do === "restart") {
                known.current = null;
                asked.current.clear();
            }
            await read();
        } catch {
            setProblem("offline");
        } finally {
            setStarting(false);
        }
    };

    return { may, run, busy, starting, problem, tooBig, step };
}
