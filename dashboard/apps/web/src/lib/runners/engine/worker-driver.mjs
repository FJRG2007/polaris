// Hands one job to the official runner's worker process and reports how it ended.
// Runs inside the job's container. The job message is written into the container
// as a file, read once and deleted before the worker starts: it is never in the
// container's environment, on a command line or in the log. The log printed here
// is the one the worker has already masked, and each of its lines starts with
// its time, so only the result line starts with the marker.
//
// Stopping this process (SIGTERM or SIGINT) cancels the job.

import { join } from "node:path";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { spawn } from "node:child_process";
import {
    closeSync,
    existsSync,
    mkdirSync,
    openSync,
    readdirSync,
    readFileSync,
    readSync,
    renameSync,
    unlinkSync,
    writeFileSync
} from "node:fs";

export const RESULT_MARKER = "::polaris-result::";
export const MESSAGE = { newJob: 1, cancel: 2 };
/** Beside the runner's binaries, where Polaris writes the job and the actions. */
export const FILES = { driver: ".polaris-driver.mjs", job: ".polaris-job.json", go: ".polaris-go", actions: ".polaris-actions" };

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

/** Each delivered archive where the worker's archive cache looks for it. */
export function placeActions(root, actions) {
    for (const { name, sha, file } of Object.values(actions)) {
        if (!file || !existsSync(join(root, file))) continue;
        const folder = join(root, FILES.actions, name.replaceAll("/", "_"));
        mkdirSync(folder, { recursive: true });
        renameSync(join(root, file), join(folder, `${sha}.tar.gz`));
    }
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
        // As the log holds it: the engine splits a line past 16 KiB.
        size += Buffer.byteLength(JSON.stringify([name, text]));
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

/**
 * The launch service's answer: where each action is. The archive itself is
 * already in the worker's archive cache, so nothing is downloaded. An action
 * Polaris did not deliver is refused by name, which the worker does not retry.
 */
function resolveActions(request, actions) {
    const found = {};
    const errors = {};
    for (const { action, version } of request?.actions ?? []) {
        const key = `${action}@${version}`;
        const held = Object.hasOwn(actions, key) ? actions[key] : null;
        if (!held) {
            errors[key] = { message: `Polaris has no copy of ${key}` };
            continue;
        }
        found[key] = {
            name: action,
            resolved_name: held.name,
            resolved_sha: held.sha,
            version,
            // Never fetched: the archive cache answers first.
            tar_url: "http://127.0.0.1:9/",
            zip_url: "http://127.0.0.1:9/"
        };
    }
    return Object.keys(errors).length > 0 ? { status: 422, body: { errors } } : { status: 200, body: { actions: found } };
}

const RESOLVE = /^\/actions\/build\/[\w-]+\/jobs\/[\w-]+\/runnerresolve\/actions$/;

/** Answers the calls a job cannot run without. */
function services(token, actions, onComplete) {
    return createServer((request, response) => {
        const chunks = [];
        let size = 0;
        request.on("data", (chunk) => {
            size += chunk.length;
            if (size > MAX_BODY) request.destroy();
            else chunks.push(chunk);
        });
        request.on("end", () => {
            const post = request.method === "POST";
            const complete = post && request.url === "/completejob";
            const resolve = post && RESOLVE.test(request.url ?? "");
            if (!complete && !resolve) {
                response.writeHead(404).end();
                return;
            }
            if (request.headers.authorization !== `Bearer ${token}`) {
                response.writeHead(401).end();
                return;
            }
            let answer = { status: 200, body: {} };
            try {
                const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
                if (complete) onComplete(body);
                else answer = resolveActions(body, actions);
            } catch {
                response.writeHead(400).end();
                return;
            }
            response.writeHead(answer.status, { "content-type": "application/json" }).end(JSON.stringify(answer.body));
        });
    });
}

export async function run(text, root, write = () => {}) {
    // What is Polaris's own in the message stays here; the worker gets the rest.
    const { polarisEnv = {}, polarisActions = {}, ...job } = JSON.parse(text);
    const endpoint = connection(job);
    const token = endpoint.authorization.parameters.AccessToken;

    // The worker reads the runner's stored settings; a machine never registered has none.
    const settings = join(root, ".runner");
    if (!existsSync(settings)) writeFileSync(settings, JSON.stringify({ agentName: "polaris", workFolder: "_work" }));

    placeActions(root, polarisActions);

    let completed = null;
    const server = services(token, polarisActions, (body) => (completed = body));
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    endpoint.url = `http://127.0.0.1:${server.address().port}/`;
    job.variables = {
        ...job.variables,
        "system.github.launch_endpoint": { value: endpoint.url },
        // Without it the worker does not read why an action could not be had.
        actions_display_helpful_actions_download_errors: { value: "true" }
    };

    const stop = followLog(join(root, "_diag", "blocks"), `${job.timeline.id}_${job.jobId}.`, write);

    const worker = spawn(join(root, "bin", "Runner.Worker"), ["spawnclient", "3", "4"], {
        windowsHide: true,
        cwd: root,
        env: { ...process.env, ...polarisEnv, ACTIONS_RUNNER_ACTION_ARCHIVE_CACHE: join(root, FILES.actions) },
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

/** The job, read once: gone from disk before anything of the job's starts. */
export function takeJob(root) {
    const path = join(root, FILES.job);
    try {
        return readFileSync(path, "utf8");
    } finally {
        if (existsSync(path)) unlinkSync(path);
    }
}

async function main(root) {
    const { code, completed } = await run(takeJob(root), root, (text) => process.stdout.write(text));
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
