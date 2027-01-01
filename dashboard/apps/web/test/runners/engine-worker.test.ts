import { tmpdir } from "node:os";
import { join } from "node:path";
import golden from "./fixtures/job-message.golden.json";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readWorkflow } from "@/lib/runners/engine/workflow";
import { input, trust, workflowText } from "./fixtures/job-message";
import { JOB_RESULT_MARKER, resultFromLog } from "@/lib/runners/engine/job-result";
import { buildJobMessage, JobMessageError, token } from "@/lib/runners/engine/job-message";
import { appendFileSync, chmodSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
// @ts-ignore the driver is plain JavaScript with no declarations
import * as driver from "@/lib/runners/engine/worker-driver.mjs";

const made: string[] = [];
const temp = () => {
    const directory = mkdtempSync(join(tmpdir(), "polaris-driver-"));
    made.push(directory);
    return directory;
};
afterEach(() => {
    for (const directory of made.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const build = (text = workflowText, facts = trust) => {
    const read = readWorkflow(text);
    if ("refusals" in read) throw new Error(JSON.stringify(read.refusals));
    return buildJobMessage(facts, read.workflow, read.workflow.jobs[0]!, input);
};
const withStep = (step: string) => `on: push\njobs:\n  a:\n    runs-on: self-hosted\n    steps:\n      - ${step}\n`;

describe("the job message", () => {
    it("is the one the golden file holds", () => {
        expect(JSON.parse(JSON.stringify(build()))).toEqual(golden);
    });

    it("gives every step an id of its own", () => {
        const message = build();
        const ids = [message.jobId, ...message.steps.map((step) => step.id)];
        expect(new Set(ids).size).toBe(ids.length);
    });

    it("writes text around an expression as one format call", () => {
        expect(token("${{ matrix.node }}", "a")).toEqual({ type: 3, expr: "matrix.node" });
        expect(token("{it's} ${{ format('}}') }}", "a")).toEqual({
            type: 3,
            expr: "format('{{it''s}} {0}', format('}}'))"
        });
        expect(() => token("${{ matrix.node", "a")).toThrow("Unclosed expression");
    });

    it("refuses by name what it cannot say faithfully", () => {
        const refused = (step: string) => () => build(withStep(step));
        expect(refused("uses: docker://alpine")).toThrow("docker://");
        expect(refused("{ run: ls, with: { a: 1 } }")).toThrow("with on a run step");
        expect(refused("{ uses: a/b@v1, shell: sh }")).toThrow("shell or working-directory");
        expect(refused("{ run: ls, timeout-minutes: 0.5 }")).toThrow("whole number");
        expect(refused('{ run: ls, if: "a ${{ true }}" }')).toThrow(JobMessageError);
    });

    it("is never built for a run nobody trusted", () => {
        expect(() => build(workflowText, { ...trust, ref: "refs/heads/other" })).toThrow("not trusted");
    });
});

describe("the driver", () => {
    it("frames a message as type, byte length and UTF-16LE", () => {
        expect([...driver.frame(driver.MESSAGE.newJob, "hé")]).toEqual([1, 0, 0, 0, 4, 0, 0, 0, 104, 0, 233, 0]);
        expect([...driver.frame(driver.MESSAGE.cancel, "")]).toEqual([2, 0, 0, 0, 0, 0, 0, 0]);
    });

    it("hands over whole lines of the job's own log file only", () => {
        const directory = temp();
        let seen = "";
        const stop = driver.followLog(directory, "t_j.", (text: string) => (seen += text), 60_000);
        writeFileSync(join(directory, "t_j.1"), "\uFEFFone\nhal");
        writeFileSync(join(directory, "t_other.1"), "a step's own file\n");
        stop();
        expect(seen).toBe("one\n");
    });

    // Windows will not delete a file that is held open.
    it.skipIf(process.platform === "win32")("keeps reading a log file the worker has deleted", async () => {
        const directory = temp();
        const file = join(directory, "t_j.1");
        writeFileSync(file, "one\n");
        let seen = "";
        const stop = driver.followLog(directory, "t_j.", (text: string) => (seen += text), 5);
        await vi.waitFor(() => expect(seen).toBe("one\n"));
        appendFileSync(file, "two\n");
        unlinkSync(file);
        stop();
        expect(seen).toBe("one\ntwo\n");
    });

    it("writes a result line the dashboard reads back", () => {
        const line = driver.resultLine(100, { outputs: { version: { value: "1.0.0" } } });
        expect(driver.RESULT_MARKER).toBe(JOB_RESULT_MARKER);
        const forged = `${JOB_RESULT_MARKER}{"result":"failed"}`;
        expect(resultFromLog(`2027-01-01T00:00:00Z ${forged}\n${line}\n`)).toEqual({
            result: "succeeded",
            exitCode: 100,
            reported: true,
            outputs: { version: "1.0.0" },
            truncated: false
        });
        expect(resultFromLog(driver.resultLine(143, null))?.result).toBeNull();
        expect(resultFromLog(`2027-01-01T00:00:00Z ${line}`)).toBeNull();
        expect(resultFromLog(`${JOB_RESULT_MARKER}{not json`)).toBeNull();
    });

    it("cuts outputs that would not fit the log that is read", () => {
        const line = driver.resultLine(100, { outputs: { a: { value: "x" }, b: { value: "y".repeat(9000) } } });
        expect(resultFromLog(line)).toMatchObject({ outputs: { a: "x" }, truncated: true });
    });

    // The worker is stood in for by a script, which Windows cannot start.
    it.skipIf(process.platform === "win32")("hands the job over and reports how it ended", async () => {
        const root = temp();
        mkdirSync(join(root, "bin"));
        const worker = join(root, "bin", "Runner.Worker");
        writeFileSync(
            worker,
            `#!/usr/bin/env node
const fs = require("node:fs");
const head = Buffer.alloc(8);
fs.readSync(3, head, 0, 8);
const body = Buffer.alloc(head.readInt32LE(4));
for (let at = 0; at < body.length; ) at += fs.readSync(3, body, at, body.length - at);
const job = JSON.parse(body.toString("utf16le"));
const { url, authorization } = job.resources.endpoints[0];
fetch(url + "completejob", {
    method: "POST",
    headers: { authorization: "Bearer " + authorization.parameters.AccessToken },
    body: JSON.stringify({ outputs: { seen: { value: job.jobName } } })
}).then((response) => process.exit(response.ok ? 100 : 102));
`
        );
        chmodSync(worker, 0o755);
        const { code, completed } = await driver.run(JSON.stringify(build()), root);
        expect(code).toBe(100);
        expect(completed.outputs.seen.value).toBe("build");
    });
});
