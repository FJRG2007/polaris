/**
 * Running a notebook's cells: what goes back into its text, and the process
 * itself, started by the script a session's machine is given.
 */

import { join } from "node:path";
import { tmpdir } from "node:os";
import { spawnSync } from "node:child_process";
import { saidBy } from "@/lib/agents/checkout-scripts";
import * as book from "@/lib/polar/workbench/notebook-run";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { folderOf, notebookScript } from "@/lib/agents/notebook-script";
import { outputsOf, parseNotebook } from "@/lib/polar/workbench/notebook";

const TEXT = `${JSON.stringify(
    {
        cells: [
            {
                cell_type: "code",
                execution_count: null,
                id: "a",
                metadata: {},
                outputs: [],
                source: ["x = 2\n", "x"]
            },
            { cell_type: "markdown", id: "b", metadata: {}, source: ["# Title"] }
        ],
        metadata: {},
        nbformat: 4,
        nbformat_minor: 5
    },
    null,
    1
)}\n`;

const ran = (source: string, state: "done" | "running" = "done"): book.NotebookRun => ({
    kernel: "k",
    turn: 3,
    running: state === "running" ? "0" : null,
    queue: [],
    cells: {
        "0": {
            state,
            count: 1,
            source,
            turn: 3,
            outputs: [{ output_type: "stream", name: "stdout", text: "hi\n" }]
        }
    }
});

describe("a notebook's text", () => {
    it("takes what a cell showed, and nothing else changes", () => {
        const next = book.withResults(TEXT, ran("x = 2\nx"));
        expect(parseNotebook(next)?.cells[0]).toMatchObject({
            count: 1,
            outputs: [{ kind: "text", text: "hi\n", error: false }]
        });
        expect(next.endsWith("\n")).toBe(true);
        expect(next.split("\n")[1]).toBe(' "cells": [');
        expect(book.withResults(next, ran("x = 2\nx"))).toBe(next);
    });

    it("leaves out the result of a cell edited since, or still running", () => {
        expect(book.withResults(TEXT, ran("x = 3"))).toBe(TEXT);
        expect(book.withResults(TEXT, ran("x = 2\nx", "running"))).toBe(TEXT);
    });

    it("has its cells changed, added and removed", () => {
        const edited = book.withSource(TEXT, 0, "a\n\nb");
        expect(JSON.parse(edited).cells[0].source).toEqual(["a\n", "\n", "b"]);
        const added = book.withCell(TEXT, 1, "code", "new1");
        expect(JSON.parse(added).cells[1]).toMatchObject({ id: "new1", outputs: [], source: [] });
        expect(JSON.parse(book.withoutCell(TEXT, 0)).cells).toHaveLength(1);
        const old = TEXT.replace('"nbformat_minor": 5', '"nbformat_minor": 4');
        expect(JSON.parse(book.withCell(old, 0, "markdown", "n")).cells[0].id).toBeUndefined();
    });

    it("starts afresh when its process is another one", () => {
        const known = ran("x");
        const next = { ...ran("y"), cells: {} };
        expect(book.mergeRun(known, next).cells["0"]?.source).toBe("x");
        expect(book.mergeRun(known, { ...next, kernel: "other" }).cells).toEqual({});
    });
});

const runs = process.platform === "linux" && spawnSync("python3", ["--version"], { windowsHide: true }).status === 0;

describe.skipIf(!runs)("the process that runs the cells", () => {
    const path = `it's/note-${process.pid}.ipynb`;
    let root = "";
    beforeAll(() => {
        root = mkdtempSync(join(tmpdir(), "notebook-"));
        spawnSync("mkdir", ["-p", join(root, "it's")], { windowsHide: true });
    });
    const send = (step: book.NotebookStep) => {
        const done = spawnSync("sh", ["-c", notebookScript(root, path, step)], {
            windowsHide: true,
            encoding: "utf8",
            timeout: 30_000
        });
        return saidBy(done.stdout)?.word;
    };
    afterAll(() => {
        send({ do: "restart" });
        rmSync(root, { recursive: true, force: true });
    });
    const state = () => book.readRun(readFileSync(`${folderOf(path)}/state.json`, "utf8"));
    const settled = async () => {
        for (let tries = 0; tries < 150; tries++) {
            const now = state();
            if (now && !book.isBusy(now)) return now;
            await new Promise((resolve) => setTimeout(resolve, 100));
        }
        throw new Error("the cells never finished");
    };
    const cells = (...sources: string[]) =>
        send({ do: "run", cells: sources.map((source, id) => ({ id: String(id), source })) });

    it("keeps variables from one request to the next, and shows values", async () => {
        expect(cells("x = 20\nprint('hi')", "x + 1")).toBe("done");
        const first = await settled();
        expect(outputsOf(first.cells["0"]!.outputs)).toEqual([
            { kind: "text", text: "hi\n", error: false }
        ]);
        expect(outputsOf(first.cells["1"]!.outputs)).toEqual([
            { kind: "text", text: "21", error: false }
        ]);
        expect(cells("import os\nx * 2, os.path.basename(os.getcwd())")).toBe("done");
        const second = await settled();
        expect(second.kernel).toBe(first.kernel);
        expect(outputsOf(second.cells["0"]!.outputs)[0]).toMatchObject({
            text: `(40, "it's")`
        });
    }, 40_000);

    it("stops at the cell that fails and runs none after it", async () => {
        expect(cells("1 / 0", "print('no')")).toBe("done");
        const over = await settled();
        expect(over.cells["0"]).toMatchObject({ state: "failed" });
        expect(outputsOf(over.cells["0"]!.outputs)[0]).toMatchObject({ error: true });
        expect(over.cells["1"]?.state).not.toBe("done");
    }, 40_000);

    it("is stopped in the middle of a cell, and starts over when asked", async () => {
        expect(cells("import time\ntime.sleep(60)")).toBe("done");
        await new Promise((resolve) => setTimeout(resolve, 500));
        expect(send({ do: "interrupt" })).toBe("done");
        const stopped = await settled();
        expect(stopped.cells["0"]).toMatchObject({ state: "failed" });
        expect(send({ do: "restart" })).toBe("done");
        expect(cells("x")).toBe("done");
        const fresh = await settled();
        expect(fresh.kernel).not.toBe(stopped.kernel);
        expect(JSON.stringify(fresh.cells["0"]!.outputs)).toContain("NameError");
    }, 60_000);
});
