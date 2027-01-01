// Hands one job to the official runner's worker process and reports how it ended.
// Runs inside the job's container. The job message arrives on standard input and
// is the only place its secrets are: nothing here puts them in the environment,
// on a command line, in a file or in the log. The log printed here is the one
// the worker has already masked, and each of its lines starts with its time, so
// only the result line starts with the marker.
//
// Stopping this process (SIGTERM or SIGINT) cancels the job.

import { join } from "node:path";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import { closeSync, existsSync, openSync, readdirSync, readSync, writeFileSync } from "node:fs";

export const RESULT_MARKER = "::polaris-result::";
export const MESSAGE = { newJob: 1, cancel: 2 };

const RESULTS = ["succeeded", "succeededWithIssues", "failed", "canceled", "skipped", "abandoned"];
const MAX_BODY = 8 * 1024 * 1024;
const MAX_OUTPUTS = 8000;

/**
 * Follows the job's whole log as the worker writes it and hands over each whole
 * line. The worker masks a line before writing it and, with no results service
 * to send it to, deletes each file once it is done with it, so a file is held
 * open from the first time it is seen: what was written stays readable.
 */
export function followLog(directory, prefix, write, every = 100) {
    const open = new Map();
    const buffer = Buffer.alloc(64 * 1024);
    let last = 0;
    const drain = (file) => {
        let read;
        while ((read = readSync(file.fd, buffer, 0, buffer.length, file.at)) > 0) {
            file.at += read;
            const bytes = Buffer.concat([file.rest, buffer.subarray(0, read)]);
            const end = bytes.lastIndexOf(10) + 1;
            if (end > 0) write(bytes.subarray(0, end).toString("utf8").replaceAll("\uFEFF", ""));
            file.rest = Buffer.from(bytes.subarray(end));
        }
    };
    const look = () => {
        let names;
        try {
            names = readdirSync(directory);
        } catch {
            return;
        }
        const numbers = names
            .filter((name) => name.startsWith(prefix))
            .map((name) => Number(name.slice(prefix.length)))
            .filter((number) => number > last)
            .sort((a, b) => a - b);
        for (const number of numbers) {
            try {
                open.set(number, { fd: openSync(join(directory, prefix + number), "r"), at: 0, rest: Buffer.alloc(0) });
                last = number;
            } catch {
                // Gone between the listing and here.
            }
        }
        for (const [number, file] of open) {
            drain(file);
            // A file with a successor is finished.
            if (number < last) {
                closeSync(file.fd);
                open.delete(number);
            }
        }
    };
    const timer = setInterval(look, every);
    return () => {
        clearInterval(timer);
        look();
        for (const file of open.values()) closeSync(file.fd);
        open.clear();
    };
}

/** One message for the worker: type, length in bytes, then UTF-16LE. */
export function frame(type, body) {
    const text = Buffer.from(body, "utf16le");
    const head = Buffer.alloc(8);
    head.writeInt32LE(type, 0);
    head.writeInt32LE(text.length, 4);
    return Buffer.concat([head, text]);
}

/** The line the dashboard reads out of the container's log. */
export function resultLine(code, completed) {
    const conclusion = RESULTS[code - 100] ?? null;
    const outputs = {};
    let size = 0;
    let truncated = false;
    for (const [name, value] of Object.entries(completed?.outputs ?? {})) {
        const text = String(value?.value ?? "");
        size += name.length + text.length;
        if (size > MAX_OUTPUTS) {
            truncated = true;
            break;
        }
        outputs[name] = text;
    }
    return `${RESULT_MARKER}${JSON.stringify({
        result: conclusion,
        exitCode: code,
        reported: completed !== null,
        outputs,
        truncated
    })}`;
}

const connection = (job) =>
    job.resources.endpoints.find((endpoint) => endpoint.name === "SystemVssConnection");

/** Answers the one call a job cannot finish without. */
function services(token, onComplete) {
    return createServer((request, response) => {
        const chunks = [];
        let size = 0;
        request.on("data", (chunk) => {
            size += chunk.length;
            if (size > MAX_BODY) request.destroy();
            else chunks.push(chunk);
        });
        request.on("end", () => {
            const known = request.method === "POST" && request.url === "/completejob";
            const allowed = request.headers.authorization === `Bearer ${token}`;
            if (known && allowed) {
                try {
                    onComplete(JSON.parse(Buffer.concat(chunks).toString("utf8")));
                } catch {
                    response.writeHead(400).end();
                    return;
                }
                response.writeHead(200, { "content-type": "application/json" }).end("{}");
                return;
            }
            response.writeHead(known ? 401 : 404).end();
        });
    });
}

export async function run(text, root, write = () => {}) {
    const job = JSON.parse(text);
    const endpoint = connection(job);
    const token = endpoint.authorization.parameters.AccessToken;

    // The worker reads the runner's stored settings; a machine never registered has none.
    const settings = join(root, ".runner");
    if (!existsSync(settings)) writeFileSync(settings, JSON.stringify({ agentName: "polaris", workFolder: "_work" }));

    let completed = null;
    const server = services(token, (body) => (completed = body));
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    endpoint.url = `http://127.0.0.1:${server.address().port}/`;

    const stop = followLog(join(root, "_diag", "blocks"), `${job.timeline.id}_${job.jobId}.`, write);

    const worker = spawn(join(root, "bin", "Runner.Worker"), ["spawnclient", "3", "4"], {
        windowsHide: true,
        cwd: root,
        stdio: ["ignore", "ignore", "ignore", "pipe", "pipe"]
    });
    const toWorker = worker.stdio[3];
    toWorker.on("error", () => {});
    worker.stdio[4].resume();
    const cancel = () => toWorker.write(frame(MESSAGE.cancel, ""));
    process.once("SIGTERM", cancel);
    process.once("SIGINT", cancel);
    // The service enforces a job's time limit, so here the driver does.
    const deadline = setTimeout(cancel, (job.polarisTimeoutMinutes ?? 360) * 60_000);
    toWorker.write(frame(MESSAGE.newJob, JSON.stringify(job)));

    const code = await new Promise((resolve) => {
        worker.on("error", () => resolve(-1));
        worker.on("exit", (exit) => resolve(exit ?? -1));
    });
    clearTimeout(deadline);
    stop();
    process.removeListener("SIGTERM", cancel);
    process.removeListener("SIGINT", cancel);
    // A process a step left behind still holds the worker's ends of these.
    toWorker.destroy();
    worker.stdio[4].destroy();
    server.closeAllConnections();
    server.close();
    return { code, completed };
}

async function main(root) {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    const { code, completed } = await run(Buffer.concat(chunks).toString("utf8"), root, (text) =>
        process.stdout.write(text)
    );
    process.stdout.write(`${resultLine(code, completed)}\n`);
    process.exitCode = code === 100 || code === 101 ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main(process.argv[2] ?? "/home/runner").catch(() => {
        // The error's text could quote the message, which holds secrets.
        process.stdout.write(`${resultLine(-1, null)}\n`);
        process.exitCode = 1;
    });
}
