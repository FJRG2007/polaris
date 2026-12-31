/**
 * Sending a project's logs somewhere else as well.
 *
 * Polaris keeps a week of what each service prints (`runtime-logs.ts`), and this
 * hands the same lines on: each place has the id of the last line it was sent,
 * and a pass every minute sends what was kept after it. So a receiver that is
 * down for a night gets the night when it is back, as long as that is within the
 * week, and nothing about the services themselves changes.
 *
 * Lines arrive at least once: a pass that dies after sending and before writing
 * down where it got to sends that one batch again.
 */

import { z } from "zod";
import * as core from "@polaris/core";
import { prisma } from "@polaris/db";
import { loadEnv } from "@polaris/config";
import { decryptSecret, encryptSecret } from "@polaris/storage";
import { configuredRequest, RefusedAddressError } from "@/lib/safe-fetch";
import { drainRequest, type DrainLine } from "./log-drain-formats";

/** Datadog's ceiling for one request, and well under everybody else's. */
const BATCH_LINES = 1000;
const BATCH_CHARS = 2_000_000;
/** Longer than this a line is cut: receivers drop one past a megabyte whole. */
const LINE_CHARS = 250_000;
/** What one place is sent in a pass, so one far behind does not hold the rest. */
const BATCHES_PER_PASS = 20;
const AT_ONCE = 4;
const SEND_TIMEOUT_MS = 15_000;
/** No new batch starts past this, which leaves room inside the job's lease. */
const PASS_MS = 3 * 60_000;
const RETRY_MAX_MINUTES = 60;
/** Tries a batch the receiver calls bad gets before it is left out. */
const BAD_BATCH_TRIES = 3;

export type DrainErrorCode = "refused" | "redirect" | "auth" | "rejected" | "http" | "timeout" | "network";
const errorCodeSchema = z.enum(["refused", "redirect", "auth", "rejected", "http", "timeout", "network"]);

export interface DrainFailure {
    readonly code: DrainErrorCode;
    readonly status: number | null;
}

/** One place, as the screen shows it. Never the key. */
export interface LogDrainView {
    readonly id: string;
    readonly name: string;
    readonly config: core.LogDrainConfig;
    readonly tokenSet: boolean;
    readonly environmentIds: readonly string[];
    readonly enabled: boolean;
    readonly sentLines: number;
    readonly lastSentAt: string | null;
    readonly error: DrainFailure | null;
}

export type LogDrainErrorCode = "notFound" | "limit" | "token" | "environment";
export class LogDrainError extends Error {
    constructor(readonly code: LogDrainErrorCode) {
        super(code);
        this.name = "LogDrainError";
    }
}

const FIELDS = {
    id: true,
    name: true,
    config: true,
    encryptedToken: true,
    tokenNonce: true,
    tokenKeyId: true,
    environmentIds: true,
    allowPrivate: true,
    enabled: true,
    cursor: true,
    sentLines: true,
    lastSentAt: true,
    failures: true,
    lastError: true,
    lastStatus: true
} as const;

interface DrainRow {
    id: string;
    name: string;
    config: string;
    encryptedToken: Uint8Array | null;
    tokenNonce: Uint8Array | null;
    tokenKeyId: string | null;
    environmentIds: string[];
    allowPrivate: boolean;
    enabled: boolean;
    cursor: string | null;
    sentLines: bigint;
    lastSentAt: Date | null;
    failures: number;
    lastError: string | null;
    lastStatus: number | null;
}

function configOf(row: { config: string }): core.LogDrainConfig {
    return core.logDrainConfigSchema.parse(JSON.parse(row.config));
}

function tokenOf(row: DrainRow): string | null {
    if (!row.encryptedToken || !row.tokenNonce) return null;
    return decryptSecret(
        {
            ciphertext: Buffer.from(row.encryptedToken),
            nonce: Buffer.from(row.tokenNonce),
            keyId: row.tokenKeyId ?? ""
        },
        loadEnv().POLARIS_MASTER_KEY
    );
}

function toView(row: DrainRow): LogDrainView {
    const code = errorCodeSchema.safeParse(row.lastError);
    return {
        id: row.id,
        name: row.name,
        config: configOf(row),
        tokenSet: row.encryptedToken !== null,
        environmentIds: row.environmentIds,
        enabled: row.enabled,
        sentLines: Number(row.sentLines),
        lastSentAt: row.lastSentAt?.toISOString() ?? null,
        error: code.success ? { code: code.data, status: row.lastStatus } : null
    };
}

export async function listLogDrains(projectId: string): Promise<LogDrainView[]> {
    const rows = await prisma.logDrain.findMany({
        where: { projectId },
        orderBy: { createdAt: "asc" },
        take: core.MAX_LOG_DRAINS,
        select: FIELDS
    });
    return rows.map(toView);
}

/** The newest line kept: where a place starts, so it is sent what is printed from
 *  now on rather than a week at once. */
async function newestLine(): Promise<string | null> {
    const line = await prisma.runtimeLogLine.findFirst({
        orderBy: { id: "desc" },
        select: { id: true }
    });
    return line?.id ?? null;
}

/**
 * Add a place, or change one, once it has taken a test line: an address with a
 * typo or a key that is not accepted is found out here rather than an hour later.
 */
export async function saveLogDrain(
    input: core.LogDrainInput,
    reach: { allowPrivate: boolean }
): Promise<{ drain: LogDrainView } | { failure: DrainFailure }> {
    const { projectId, id, name, config, environmentIds } = input;
    const before = id
        ? await prisma.logDrain.findFirst({ where: { id, projectId }, select: FIELDS })
        : null;
    if (id && !before) throw new LogDrainError("notFound");
    if (!id && (await prisma.logDrain.count({ where: { projectId } })) >= core.MAX_LOG_DRAINS)
        throw new LogDrainError("limit");
    if (environmentIds.length > 0) {
        const own = await prisma.environment.count({
            where: { id: { in: environmentIds }, projectId }
        });
        if (own !== new Set(environmentIds).size) throw new LogDrainError("environment");
    }

    const samePlace =
        before !== null &&
        core.logDrainDestination(configOf(before)) === core.logDrainDestination(config);
    // A stored key goes only where it was going: an address changed to somebody
    // else's would otherwise be handed it.
    if (!input.token && before?.encryptedToken && !samePlace && input.token === undefined)
        throw new LogDrainError("token");
    const token = input.token ?? (before ? tokenOf(before) : null);
    if (core.logDrainNeedsToken(config.kind) && !token) throw new LogDrainError("token");

    const allowPrivate = reach.allowPrivate || (samePlace && before.allowPrivate);
    const project = await prisma.project.findUniqueOrThrow({
        where: { id: projectId },
        select: { name: true }
    });
    const failure = await send({ config, token: token || null, allowPrivate }, [
        {
            stamp: new Date().toISOString(),
            text: "Polaris is connected: this project's logs arrive here.", // i18n-ignore a line in a log
            project: project.name,
            environment: "test",
            service: "polaris",
            container: "polaris"
        }
    ]);
    if (failure) return { failure };

    const sealed = token ? encryptSecret(token, loadEnv().POLARIS_MASTER_KEY) : null;
    const data = {
        name,
        kind: config.kind,
        config: JSON.stringify(config),
        environmentIds,
        allowPrivate,
        encryptedToken: sealed?.ciphertext ?? null,
        tokenNonce: sealed?.nonce ?? null,
        tokenKeyId: sealed?.keyId ?? null,
        failures: 0,
        retryAt: null,
        lastError: null,
        lastStatus: null
    };
    const row = before
        ? await prisma.logDrain.update({ where: { id: before.id }, data, select: FIELDS })
        : await prisma.logDrain.create({
              data: { ...data, projectId, cursor: await newestLine() },
              select: FIELDS
          });
    return { drain: toView(row) };
}

/** Pause or resume. A resumed one starts from now: what was printed while it was
 *  off was not wanted there. */
export async function setLogDrainEnabled(
    projectId: string,
    id: string,
    enabled: boolean
): Promise<void> {
    const { count } = await prisma.logDrain.updateMany({
        where: { id, projectId, enabled: !enabled },
        data: enabled
            ? {
                  enabled,
                  cursor: await newestLine(),
                  failures: 0,
                  retryAt: null,
                  lastError: null,
                  lastStatus: null
              }
            : { enabled }
    });
    if (count === 0 && !(await prisma.logDrain.findFirst({ where: { id, projectId }, select: { id: true } })))
        throw new LogDrainError("notFound");
}

export async function deleteLogDrain(projectId: string, id: string): Promise<void> {
    const { count } = await prisma.logDrain.deleteMany({ where: { id, projectId } });
    if (count === 0) throw new LogDrainError("notFound");
}

/** Send one batch. Null when it was taken. */
async function send(
    to: { config: core.LogDrainConfig; token: string | null; allowPrivate: boolean },
    lines: readonly DrainLine[]
): Promise<DrainFailure | null> {
    const { url, headers, body } = drainRequest(to.config, to.token, lines);
    let response: Response;
    try {
        response = await configuredRequest(
            url,
            { method: "POST", headers, body, timeoutMs: SEND_TIMEOUT_MS },
            { allowPrivate: to.allowPrivate }
        );
    } catch (error) {
        if (error instanceof RefusedAddressError) return { code: "refused", status: null };
        const late = error instanceof Error && error.name === "TimeoutError";
        return { code: late ? "timeout" : "network", status: null };
    }
    await response.body?.cancel().catch(() => undefined);
    const { status } = response;
    if (response.ok) return null;
    if (status >= 300 && status < 400) return { code: "redirect", status };
    if (status === 401 || status === 403) return { code: "auth", status };
    // The receiver read it and will not have it: Loki answers 400 for a line it
    // finds too old, having kept the rest.
    if ([400, 406, 413, 422].includes(status)) return { code: "rejected", status };
    return { code: "http", status };
}

/** Send every place what was kept since it was last sent something. */
export async function drainLogs(
    now: () => number = Date.now
): Promise<{ drains: number; lines: number; failed: number }> {
    const due = await prisma.logDrain.findMany({
        where: {
            enabled: true,
            project: { binnedAt: null },
            OR: [{ retryAt: null }, { retryAt: { lte: new Date(now()) } }]
        },
        // The furthest behind first, so nobody is always last when time runs out.
        orderBy: { cursor: { sort: "asc", nulls: "first" } },
        select: { ...FIELDS, projectId: true }
    });
    const head = due.length > 0 ? await newestLine() : null;
    if (!head) return { drains: 0, lines: 0, failed: 0 };

    const until = now() + PASS_MS;
    const done = { drains: 0, lines: 0, failed: 0 };
    const queue = [...due];
    const worker = async () => {
        for (let drain = queue.shift(); drain && now() < until; drain = queue.shift()) {
            try {
                const { lines, failed } = await drainOne(drain, head, until, now);
                done.drains += 1;
                done.lines += lines;
                if (failed) done.failed += 1;
            } catch (error) {
                // One that cannot be read must not cost the rest.
                done.failed += 1;
                console.error(`polaris: logs of ${drain.projectId} could not be sent on:`, error);
            }
        }
    };
    await Promise.all(Array.from({ length: AT_ONCE }, worker));
    return done;
}

async function drainOne(
    drain: DrainRow & { projectId: string },
    head: string,
    until: number,
    now: () => number
): Promise<{ lines: number; failed: boolean }> {
    const services = await prisma.application.findMany({
        where: {
            environment: {
                projectId: drain.projectId,
                ...(drain.environmentIds.length > 0 ? { id: { in: drain.environmentIds } } : {})
            }
        },
        select: {
            id: true,
            name: true,
            environment: { select: { name: true, project: { select: { name: true } } } }
        }
    });
    const names = new Map(services.map((service) => [service.id, service]));
    const to = { config: configOf(drain), token: tokenOf(drain), allowPrivate: drain.allowPrivate };
    let cursor = drain.cursor;
    let failures = drain.failures;
    let sent = 0;

    for (let turn = 0; turn < BATCHES_PER_PASS && now() < until; turn += 1) {
        const page =
            names.size === 0
                ? []
                : await prisma.runtimeLogLine.findMany({
                      where: {
                          applicationId: { in: [...names.keys()] },
                          id: { ...(cursor ? { gt: cursor } : {}), lte: head }
                      },
                      orderBy: { id: "asc" },
                      take: BATCH_LINES,
                      select: { id: true, applicationId: true, container: true, stamp: true, text: true }
                  });
        const batch = withinSize(page);
        if (batch.length === 0) {
            // Nothing of its own up to here: the next pass starts from the end.
            await prisma.logDrain.updateMany({ where: { id: drain.id }, data: { cursor: head } });
            break;
        }
        const failure = await send(
            to,
            batch.map((line) => {
                const service = names.get(line.applicationId)!;
                return {
                    stamp: line.stamp,
                    text: line.text.slice(0, LINE_CHARS),
                    project: service.environment.project.name,
                    environment: service.environment.name,
                    service: service.name,
                    container: line.container
                };
            })
        );
        const last = batch.at(-1)!.id;
        if (failure) {
            failures += 1;
            const leaveOut = failure.code === "rejected" && failures >= BAD_BATCH_TRIES;
            const minutes = Math.min(2 ** (failures - 1), RETRY_MAX_MINUTES);
            await prisma.logDrain.updateMany({
                where: { id: drain.id },
                data: {
                    failures,
                    lastError: failure.code,
                    lastStatus: failure.status,
                    ...(leaveOut
                        ? { cursor: last, retryAt: null }
                        : { retryAt: new Date(now() + minutes * 60_000) })
                }
            });
            return { lines: sent, failed: true };
        }
        failures = 0;
        cursor = last;
        sent += batch.length;
        await prisma.logDrain.updateMany({
            where: { id: drain.id },
            data: {
                cursor,
                failures: 0,
                retryAt: null,
                lastError: null,
                lastStatus: null,
                lastSentAt: new Date(now()),
                sentLines: { increment: batch.length }
            }
        });
    }
    return { lines: sent, failed: false };
}

/** As many of a page's lines as one request carries, and always one. */
function withinSize<T extends { text: string }>(page: readonly T[]): T[] {
    let size = 0;
    const taken: T[] = [];
    for (const line of page) {
        size += Math.min(line.text.length, LINE_CHARS);
        if (taken.length > 0 && size > BATCH_CHARS) break;
        taken.push(line);
    }
    return taken;
}
