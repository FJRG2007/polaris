/**
 * Where a model from the marketplace can be downloaded to, for one person, and
 * every step on it checked against that list.
 *
 * - A server: one of the deployment's servers with a model server on it, for
 *   an administrator (`system.manage`, as every other step on a server's
 *   models) who is not viewing as somebody else. The server downloads it
 *   through `downloads.ts`.
 * - A computer: one of the person's own computers whose Polaris Desktop
 *   installs models (`agents.manage`). Its runner pulls it into the Ollama
 *   Polaris keeps there and checks the weights against the Hub's SHA-256
 *   (`hf-pull`).
 *
 * A target is listed with why it cannot take a download right now (off,
 * offline, an older desktop app), so the screen can say it instead of offering
 * a button that fails. A step names its target by kind and id, and the id is
 * looked up in the person's own list again: nothing the browser sends picks a
 * machine that list does not hold.
 *
 * Server-only, apart from the pure helpers the tests use.
 */

import { z } from "zod";
import * as hf from "./hf";
import * as core from "@polaris/core";
import { diskFits } from "./estimate";
import { polarChatHref } from "@/lib/polar/chat-link";
import { LOCAL_MODELS_PROVIDER, localModelId } from "./catalogue";
import { SERVER_MODELS_PROVIDER, serverModelId } from "@/lib/polar/server-models/rows";
import { randomUUID } from "node:crypto";
import type * as machine from "./download";
import type { KvCacheType } from "./params";
import type { DownloadView } from "./downloads";
import type { LocalInstallView } from "@/lib/computers/computer-service";

export const TARGET_KINDS = ["server", "computer"] as const;
export type TargetKind = (typeof TARGET_KINDS)[number];

export const targetRefSchema = z.discriminatedUnion("kind", [
    z.object({ kind: z.literal("server"), id: core.serverIdSchema }).strict(),
    z.object({ kind: z.literal("computer"), id: z.string().uuid() }).strict()
]);
export type TargetRef = z.infer<typeof targetRefSchema>;

/** Why a listed target cannot take a download now. */
export type TargetReason = "engine-off" | "offline" | "update-desktop";

export interface DownloadTarget {
    readonly kind: TargetKind;
    readonly id: string;
    /** Null for the machine Polaris itself runs on: the screen names it. */
    readonly name: string | null;
    readonly reason: TargetReason | null;
    /** Null until the machine has been measured. */
    readonly hardware: core.LocalHardware | null;
    readonly kvCacheType: KvCacheType;
}

/** A download on a target as the marketplace shows it: the server's own phases, a computer's mapped onto them. */
export interface TargetDownload {
    readonly ref: string;
    readonly quant: string;
    readonly phase: machine.DownloadPhase;
    readonly code: string | null;
    readonly receivedBytes: number;
    readonly sizeBytes: number;
    /** Checked against the SHA-256 the Hub publishes. */
    readonly checked: boolean;
    /** Where chat opens with it, once it is done. */
    readonly chatHref?: string | null;
}

export type TargetRefusal =
    | "forbidden"
    | "offline"
    | "update-desktop"
    | "engine-off"
    | "blocked"
    | "disk"
    | "not-found"
    | "rate-limited"
    | "unavailable"
    | "busy"
    | "absent"
    | "unreachable";

/** The listed target a step names, or why it is refused. Pure. */
export function pickTarget(
    targets: readonly DownloadTarget[],
    ref: TargetRef
): DownloadTarget | TargetRefusal {
    const target = targets.find((entry) => entry.kind === ref.kind && entry.id === ref.id);
    if (!target) return "forbidden";
    return target.reason ?? target;
}

/** Whether `tag` is one quantization of `repo` (Ollama keeps the name as pulled; compared without case). Pure. */
export function isOfRepo(tag: string, repo: string): boolean {
    const read = hf.readHfRef(tag);
    return read !== null && read.repo.toLowerCase() === repo.toLowerCase();
}

/**
 * A computer's pulls of one repository as downloads: its runner's jobs
 * (`pull` -> downloading, `paused`, `failed` with its code, `done`), and what
 * its Ollama lists as done even once the job is gone. A pull waiting for the
 * runtime to install is queued. Pure.
 */
export function computerDownloads(
    install: Pick<LocalInstallView, "jobs" | "installed">,
    repo: string
): TargetDownload[] {
    const out = new Map<string, TargetDownload>();
    const runtimeBusy = install.jobs.some(
        (job) => job.kind === "runtime" && job.step !== "done" && job.step !== "failed"
    );
    for (const job of install.jobs) {
        if (job.kind !== "pull" || !job.tag || !isOfRepo(job.tag, repo)) continue;
        const quant = hf.readHfRef(job.tag)!.quant;
        const phase: machine.DownloadPhase =
            job.step === "done"
                ? "done"
                : job.step === "paused"
                  ? "paused"
                  : job.step === "failed"
                    ? "failed"
                    : runtimeBusy && !job.received
                      ? "queued"
                      : "downloading";
        out.set(job.tag.toLowerCase(), {
            ref: job.tag,
            quant,
            phase,
            code: job.step === "failed" ? (job.code ?? "offline") : null,
            receivedBytes: job.received ?? 0,
            sizeBytes: job.total ?? 0,
            checked: job.step === "done" && job.checked === true
        });
    }
    for (const tag of install.installed) {
        if (!isOfRepo(tag, repo) || out.get(tag.toLowerCase())?.phase === "done") continue;
        if (out.has(tag.toLowerCase()) && out.get(tag.toLowerCase())!.phase !== "failed") continue;
        out.set(tag.toLowerCase(), {
            ref: tag,
            quant: hf.readHfRef(tag)!.quant,
            phase: "done",
            code: null,
            receivedBytes: 0,
            sizeBytes: 0,
            checked: false
        });
    }
    return [...out.values()];
}

/** A server's downloads of one repository. Pure. */
export function serverDownloads(
    downloads: readonly DownloadView[],
    repo: string
): TargetDownload[] {
    return downloads
        .filter(
            (entry) => entry.repo.toLowerCase() === repo.toLowerCase() && entry.phase !== "canceled"
        )
        .map((entry) => ({
            ref: entry.ref,
            quant: entry.quant,
            phase: entry.phase,
            code: entry.code,
            receivedBytes: entry.receivedBytes,
            sizeBytes: entry.sizeBytes,
            checked: entry.checked
        }));
}

/**
 * The step that pulls one quantization onto a computer: everything it writes
 * for the disk, and the GGUF file alone for the check against the Hub. Pure.
 */
export function hubPull(
    repo: Pick<hf.HfRepo, "id" | "projector">,
    quant: Pick<hf.HfQuant, "quant" | "blocked" | "files">
): Extract<core.LocalInstallAction, { kind: "pull-hf" }> | "blocked" | "not-found" {
    const pulled = hf.ollamaRef(repo, quant);
    if (!pulled || quant.files.length !== 1) return "blocked";
    const file = quant.files[0]!;
    if (file.sizeBytes <= 0) return "not-found";
    return {
        kind: "pull-hf",
        ref: pulled,
        sizeBytes: file.sizeBytes + (repo.projector?.sizeBytes ?? 0),
        fileBytes: file.sizeBytes,
        sha256: file.sha256
    };
}

// ---- server-only ---------------------------------------------------------------

/** How many servers are measured for one answer; a deployment with more lists the first ones. */
const SERVERS_LISTED = 24;

/**
 * Everywhere this person may download a model to, in the order the screen
 * offers them: their computers first. Without `measure`, a server's hardware
 * and settings are not read: enough to know which targets are theirs.
 */
export async function listTargets(
    user: { id: string; viewingAs?: unknown },
    measure = true
): Promise<DownloadTarget[]> {
    const { sessionCan } = await import("@/lib/session");
    const [admin, desktop] = await Promise.all([
        sessionCan(user as never, "system.manage"),
        sessionCan(user as never, "agents.manage")
    ]);
    const targets: DownloadTarget[] = [];
    if (desktop) {
        const computers = await import("@/lib/computers/computer-service");
        for (const computer of await computers.listComputers(user.id)) {
            const install = computer.localModels?.install ?? null;
            if (computer.off || !install) continue;
            targets.push({
                kind: "computer",
                id: computer.id,
                name: computer.name,
                reason: !computer.online ? "offline" : install.hfPull ? null : "update-desktop",
                hardware: install.hardware,
                kvCacheType: "f16"
            });
        }
    }
    if (admin && !user.viewingAs) {
        const [{ screenServers }, service, runtime] = await Promise.all([
            import("./screen"),
            import("@/lib/polar/server-models/service"),
            import("./runtime")
        ]);
        const servers = (await screenServers(user.id, true))
            .filter((server) => server.engine !== "none")
            .slice(0, SERVERS_LISTED);
        const engines = measure ? await service.listEngines() : [];
        const measured = await Promise.all(
            servers.map(async (server) => {
                const engine = engines.find((entry) => entry.serverId === server.serverId) ?? null;
                const [hardware, settings] = measure
                    ? await Promise.all([
                          service.serverHardwareOf(server.serverId),
                          engine ? runtime.engineSettings(engine) : null
                      ])
                    : [null, null];
                return {
                    kind: "server" as const,
                    id: server.serverId,
                    name: server.name,
                    reason: server.engine === "running" ? null : ("engine-off" as const),
                    hardware,
                    kvCacheType: settings?.kvCacheType ?? "f16"
                };
            })
        );
        targets.push(...measured);
    }
    return targets;
}

/** Each target's downloads of one repository, read without asking the Hub. */
export async function downloadsFor(
    user: { id: string },
    targets: readonly DownloadTarget[],
    repo: string
): Promise<{ kind: TargetKind; id: string; downloads: TargetDownload[] }[]> {
    const computerTargets = targets.filter((target) => target.kind === "computer");
    const computers =
        computerTargets.length > 0
            ? await (await import("@/lib/computers/computer-service")).listComputers(user.id)
            : [];
    const serverTargets = targets.filter((target) => target.kind === "server");
    const [service, downloads] =
        serverTargets.length > 0
            ? await Promise.all([
                  import("@/lib/polar/server-models/service"),
                  import("./downloads")
              ])
            : [null, null];
    const engines = service ? await service.listEngines() : [];
    return Promise.all(
        targets.map(async (target) => {
            if (target.kind === "computer") {
                const install = computers.find((computer) => computer.id === target.id)?.localModels
                    ?.install;
                const listed = install ? computerDownloads(install, repo) : [];
                return {
                    kind: target.kind,
                    id: target.id,
                    downloads: listed.map((entry) => ({
                        ...entry,
                        // The name its Ollama lists, which is what chat asks it for.
                        chatHref:
                            entry.phase === "done"
                                ? polarChatHref(
                                      LOCAL_MODELS_PROVIDER,
                                      localModelId({
                                          runnerId: target.id,
                                          server: "ollama",
                                          host: "loopback",
                                          model:
                                              install?.installed.find(
                                                  (tag) =>
                                                      tag.toLowerCase() === entry.ref.toLowerCase()
                                              ) ?? entry.ref
                                      })
                                  )
                                : null
                    }))
                };
            }
            const engine = engines.find((entry) => entry.serverId === target.id);
            const listed =
                engine && downloads
                    ? serverDownloads(await downloads.downloadsOn(engine.id), repo)
                    : [];
            return {
                kind: target.kind,
                id: target.id,
                downloads: listed.map((entry) => ({
                    ...entry,
                    chatHref:
                        engine && entry.phase === "done"
                            ? polarChatHref(
                                  SERVER_MODELS_PROVIDER,
                                  serverModelId({ engineId: engine.id, tag: entry.ref })
                              )
                            : null
                }))
            };
        })
    );
}

export const targetActionSchema = z.discriminatedUnion("kind", [
    z
        .object({
            kind: z.literal("download"),
            repo: z.string().max(192),
            quant: z.string().max(40)
        })
        .strict(),
    z.object({ kind: z.enum(["pause", "resume", "cancel"]), ref: z.string().max(240) }).strict()
]);
export type TargetAction = z.infer<typeof targetActionSchema>;

/** One step on a download, on a target this person may use. Null when it was taken. */
export async function actOnTarget(
    user: { id: string; viewingAs?: unknown },
    ref: TargetRef,
    action: TargetAction
): Promise<TargetRefusal | null> {
    const picked = pickTarget(await listTargets(user), ref);
    if (typeof picked === "string") return picked;
    if (picked.kind === "server") {
        const downloads = await import("./downloads");
        if (action.kind === "download")
            return downloads.startDownload(user.id, picked.id, action.repo, action.quant);
        return downloads.controlDownload(picked.id, action.ref, action.kind);
    }
    const { sendToRunner } = await import("@/lib/computers/computer-commands");
    const send = async (install: core.LocalInstallAction) =>
        (await sendToRunner(picked.id, {
            type: "local.install",
            requestId: randomUUID(),
            action: install
        } as never))
            ? null
            : "offline";
    if (action.kind === "pause" || action.kind === "cancel") {
        if (!hf.isHfRef(action.ref)) return "not-found";
        return send({ kind: "stop", tag: action.ref, keep: action.kind === "pause" });
    }
    const wanted =
        action.kind === "download"
            ? { repo: action.repo, quant: action.quant }
            : hf.isHfRef(action.ref)
              ? hf.readHfRef(action.ref)
              : null;
    if (!wanted) return "not-found";
    const { hfRepo } = await import("./hf-service");
    // The size and hash are the Hub's, read here, never the request's.
    const repo = await hfRepo(user.id, wanted.repo, "gguf");
    if (typeof repo === "string") return repo;
    const quant = repo.quants.find((entry) => entry.quant === wanted.quant);
    if (!quant) return "not-found";
    const pull = hubPull(repo, quant);
    if (typeof pull === "string") return pull;
    if (!diskFits(picked.hardware?.freeDiskBytes, pull.sizeBytes)) return "disk";
    return send(pull);
}
