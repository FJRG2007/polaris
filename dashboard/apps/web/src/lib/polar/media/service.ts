/**
 * Making pictures and videos for one person: which models they can use, the
 * limits on the server, the call, the file, the usage row and the versions.
 *
 * A picture is made while its request waits; a video is a job that goes on by
 * itself (`runVideo`) and is picked up again after a restart (`sweepMediaJobs`).
 * Every read names the owner.
 *
 * Server-only.
 */

import { UNRESTRICTED, allowsFeature, allowsModel } from "@/lib/polar/company/rules";
import { companyLimitReached } from "@/lib/polar/company/limits";
import { prisma } from "@polaris/db";
import * as store from "@/lib/polar/media/store";
import * as shared from "@/lib/polar/media/shared";
import * as catalog from "@/lib/polar/media/catalog";
import { rateLimit } from "@/lib/rate-limit-service";
import { guardTexts } from "@/lib/polar/rules/guard";
import { ruleStopOf } from "@/lib/polar/rules/errors";
import * as providers from "@/lib/polar/media/providers";
import { polarLimitReached, recordPolarUsage } from "@/lib/polar/usage";
import {
    discardPolarAttachments,
    readPolarAttachment,
    storePolarAttachment
} from "@/lib/polar/attachments";
import {
    polarAccessFor,
    polarCredentialFor,
    polarKeySources,
    type PolarAccess
} from "@/lib/polar/access";

const PAGE = 30;
const VERSIONS_MOST = 100;
const IMAGES_AT_ONCE = 4;
const VIDEOS_AT_ONCE = 2;
const HEARTBEAT_MS = 30_000;
const POLL_MS = 5_000;
const VIDEO_JOB_MS = 15 * 60_000;
const IMAGE_STALE_MS = 10 * 60_000;

export class MediaRefusal extends Error {
    constructor(readonly code: shared.MediaErrorCode) {
        super(code);
        this.name = "MediaRefusal";
    }
}

/** The code to say for anything that went wrong; the rest is only logged. */
export function mediaFailureCode(error: unknown): shared.MediaErrorCode {
    if (error instanceof MediaRefusal || error instanceof providers.MediaError) return error.code;
    if (ruleStopOf(error)?.code === "rule_blocked") return "rule";
    console.error("polar media: failed", error instanceof Error ? error.message : error);
    return "failed";
}

export function mediaItem(row: store.MediaRow): shared.MediaItem {
    const known = catalog.mediaModel(`${row.provider}/${row.model}`);
    return {
        id: row.id,
        rootId: row.rootId,
        parentId: row.parentId,
        inChat: row.inChat,
        kind: row.kind,
        operation: row.operation,
        status: row.status,
        provider: row.provider,
        model: row.model,
        modelName: known?.name ?? row.model,
        prompt: row.prompt,
        aspect: row.aspect,
        seconds: row.seconds,
        progress: row.progress,
        failure: row.failure,
        costUsd: row.costUsd,
        createdAt: row.createdAt.toISOString(),
        url: !row.attachmentId
            ? null
            : row.kind === "video"
              ? `/api/polar/media/${row.id}/file`
              : `/api/polar/attachments/${row.attachmentId}`
    };
}

export interface MediaActor {
    userId: string;
    access?: PolarAccess;
}

async function accessOf(actor: MediaActor): Promise<PolarAccess> {
    const access = actor.access ?? (await polarAccessFor(actor.userId));
    if (!access.use) throw new MediaRefusal("no_model");
    if (!allowsFeature(access.company ?? UNRESTRICTED, "media")) throw new MediaRefusal("no_model");
    return access;
}

export async function mediaSettings(userId: string): Promise<store.MediaSettingsRow> {
    const row = await store.mediaSettingRows().findUnique({
        where: { userId },
        select: { imageModel: true, editModel: true, videoModel: true }
    });
    return row ?? { imageModel: null, editModel: null, videoModel: null };
}

export async function saveMediaSettings(
    userId: string,
    patch: Partial<store.MediaSettingsRow>
): Promise<store.MediaSettingsRow> {
    const row = await store.mediaSettingRows().upsert({
        where: { userId },
        create: { userId, ...patch },
        update: patch,
        select: { imageModel: true, editModel: true, videoModel: true }
    });
    return row;
}

/** The models this person can use, read as the chat's model catalog reads keys. */
export async function mediaModels(actor: MediaActor) {
    const access = await accessOf(actor);
    const [held, settings] = await Promise.all([
        polarKeySources(actor.userId, access),
        mediaSettings(actor.userId)
    ]);
    return {
        models: catalog.MEDIA_MODELS.filter(
            (entry) => held.has(entry.provider) && allowsModel(access.company ?? UNRESTRICTED, entry.provider, entry.model)
        ),
        settings
    };
}

interface Ready {
    model: catalog.MediaModel;
    apiKey: string;
    payer: "own" | "instance";
    keyId: string | null;
}

async function ready(
    actor: MediaActor,
    needs: { kind: catalog.MediaKind; edit?: boolean },
    choices: readonly (string | null | undefined)[]
): Promise<Ready> {
    const access = await accessOf(actor);
    const held = await polarKeySources(actor.userId, access);
    const usable = catalog
        .usableMediaModels(needs, held)
        .filter((entry) => allowsModel(access.company ?? UNRESTRICTED, entry.provider, entry.model));
    const model = catalog.pickMediaModel(usable, ...choices);
    if (!model) throw new MediaRefusal("no_model");
    const credential = await polarCredentialFor(actor.userId, model.provider, null, access);
    if (!credential) throw new MediaRefusal("no_model");
    const payer = credential.source === "instance" ? "instance" : "own";
    if (
        (payer === "instance" && (await polarLimitReached(actor.userId))) ||
        (await companyLimitReached(actor.userId, model.provider, model.model, credential))
    ) {
        throw new MediaRefusal("limit");
    }
    return { model, apiKey: credential.secret, payer, keyId: credential.keyId ?? null };
}

/** The words as the AI rules let them out. What they hid is not kept either:
 *  a video taken up after a restart sends the stored words. */
async function allowedWords(userId: string, { model }: Ready, prompt: string): Promise<string> {
    const [words] = await guardTexts(
        { userId, provider: model.provider, model: model.model, surface: model.kind },
        [prompt]
    ).catch((error: unknown) => {
        throw new MediaRefusal(mediaFailureCode(error));
    });
    return words ?? prompt;
}

async function admit(userId: string, kind: catalog.MediaKind): Promise<void> {
    const video = kind === "video";
    const limited = await rateLimit(
        `polar-media-${kind}:${userId}`,
        video ? 10 : 30,
        video ? 60 * 60_000 : 10 * 60_000
    );
    if (!limited.ok) throw new MediaRefusal("rate");
    const running = await store.mediaRows().count({ where: { userId, kind, status: "running" } });
    if (running >= (video ? VIDEOS_AT_ONCE : IMAGES_AT_ONCE)) throw new MediaRefusal("busy_jobs");
}

async function record(
    userId: string,
    threadId: string | null,
    use: Pick<Ready, "payer" | "keyId">,
    model: { provider: string; model: string },
    costUsd: number | null,
    tokens: { input: number; output: number } = { input: 0, output: 0 }
): Promise<void> {
    await recordPolarUsage({
        userId,
        threadId,
        messageId: null,
        provider: model.provider,
        model: model.model,
        payer: use.payer,
        // What the provider counted, so a token ceiling on the shared key holds.
        usage: { inputTokens: tokens.input, outputTokens: tokens.output, costUsd },
        keyId: use.keyId,
        surface: "chat"
    }).catch((error: unknown) => {
        console.error(
            "polar media: usage not recorded",
            error instanceof Error ? error.message : error
        );
    });
}

/** The thread a new file belongs to, only when it is this person's. */
async function ownThread(userId: string, threadId: string | null): Promise<string | null> {
    if (!threadId) return null;
    const row = await prisma.polarThread.findFirst({
        where: { id: threadId, userId },
        select: { id: true }
    });
    return row?.id ?? null;
}

async function keep(
    userId: string,
    threadId: string | null,
    file: providers.MediaFile
): Promise<string> {
    const extension = file.mediaType.split("/")[1]?.replace("jpeg", "jpg") ?? "bin";
    try {
        const stored = await storePolarAttachment({
            userId,
            name: `${file.mediaType.startsWith("video/") ? "video" : "image"}.${extension}`,
            mediaType: file.mediaType,
            bytes: file.bytes
        });
        const thread = await ownThread(userId, threadId);
        if (thread) {
            await prisma.polarAttachment.updateMany({
                where: { id: stored.id, userId },
                data: { threadId: thread }
            });
        }
        return stored.id;
    } catch (error) {
        console.error("polar media: could not store a file", error);
        throw new MediaRefusal("storage");
    }
}

async function dropAttachment(userId: string, attachmentId: string): Promise<void> {
    const files = await prisma.polarAttachment.findMany({
        where: { id: attachmentId, userId },
        select: { id: true, connectionId: true, path: true }
    });
    await discardPolarAttachments(files);
}

/** A finished file onto its row, unless it was canceled in the meantime. */
async function finish(
    row: { id: string; userId: string; rootId: string; threadId: string | null },
    file: providers.MediaFile,
    costUsd: number | null
): Promise<boolean> {
    const attachmentId = await keep(row.userId, row.threadId, file);
    const done = await store.mediaRows().updateMany({
        where: { id: row.id, status: "running" },
        data: { status: "done", attachmentId, costUsd, progress: null, head: true }
    });
    if (done.count === 0) {
        await dropAttachment(row.userId, attachmentId);
        return false;
    }
    await store.mediaRows().updateMany({
        where: { rootId: row.rootId, userId: row.userId, id: { not: row.id } },
        data: { head: false }
    });
    return true;
}

async function fail(id: string, code: shared.MediaErrorCode): Promise<void> {
    await store.mediaRows().updateMany({
        where: { id, status: "running" },
        data: { status: "failed", failure: code, progress: null }
    });
}

async function fileOf(userId: string, attachmentId: string): Promise<providers.MediaFile> {
    const stored = await readPolarAttachment(userId, attachmentId);
    if (!stored) throw new MediaRefusal("not_found");
    const bytes = new Uint8Array(await new Response(stored.body).arrayBuffer());
    return { bytes, mediaType: stored.mediaType };
}

async function ownRow(userId: string, id: string): Promise<store.MediaRow> {
    const row = await store.mediaRows().findFirst({ where: { id, userId } });
    if (!row) throw new MediaRefusal("not_found");
    return row;
}

async function reread(userId: string, id: string): Promise<shared.MediaItem> {
    return mediaItem(await ownRow(userId, id));
}

/** A new row: its own root unless it is a version of another. */
async function begin(
    userId: string,
    data: Partial<store.MediaRow>,
    parent: store.MediaRow | null = null
): Promise<store.MediaRow> {
    const id = crypto.randomUUID();
    // Ordered ids page the library newest first.
    const ordered = `${Date.now().toString(16).padStart(12, "0")}`;
    const uuid7 = `${ordered.slice(0, 8)}-${ordered.slice(8)}-7${id.slice(15)}`;
    return store.mediaRows().create({
        data: {
            id: uuid7,
            userId,
            rootId: parent?.rootId ?? uuid7,
            parentId: parent?.id ?? null,
            head: parent === null,
            status: "running",
            ...data
        }
    });
}

async function makePicture(
    actor: MediaActor,
    use: Ready,
    row: store.MediaRow,
    ask: Omit<providers.ImageAsk, "model" | "apiKey">
): Promise<shared.MediaItem> {
    try {
        const answer = await providers.requestImage({
            ...ask,
            model: use.model,
            apiKey: use.apiKey
        });
        // xAI bills the pictures sent in as well, at a price it does not list.
        const listed = ask.source && use.model.provider === "xai" ? null : use.model.price;
        const costUsd = answer.costUsd ?? listed;
        await record(actor.userId, row.threadId, use, use.model, costUsd, answer.tokens);
        await finish(row, answer, costUsd);
    } catch (error) {
        const code = ask.signal?.aborted ? "interrupted" : mediaFailureCode(error);
        await fail(row.id, code);
        throw new MediaRefusal(code);
    }
    return reread(actor.userId, row.id);
}

export async function generatePicture(
    actor: MediaActor,
    input: {
        prompt: string;
        model: string | null;
        aspect: catalog.MediaAspect | null;
        threadId: string | null;
        /** Asked for by an answer in that chat. */
        inChat?: boolean;
        signal?: AbortSignal;
    }
): Promise<shared.MediaItem> {
    const settings = await mediaSettings(actor.userId);
    const use = await ready(actor, { kind: "image" }, [input.model, settings.imageModel]);
    await admit(actor.userId, "image");
    const prompt = await allowedWords(actor.userId, use, input.prompt);
    const row = await begin(actor.userId, {
        kind: "image",
        operation: "generate",
        inChat: input.inChat === true,
        provider: use.model.provider,
        model: use.model.model,
        prompt,
        aspect: input.aspect,
        threadId: input.threadId
    });
    return makePicture(actor, use, row, {
        prompt,
        aspect: input.aspect,
        signal: input.signal
    });
}

const bytesOf = (data: string) => new Uint8Array(Buffer.from(data, "base64"));

/** A new version of one picture, from the editor or from the chat tool. */
export async function editPicture(
    actor: MediaActor,
    sourceId: string,
    input: {
        prompt: string;
        model: string | null;
        base?: string | null;
        mask?: string | null;
        marked?: string | null;
        threadId?: string | null;
        inChat?: boolean;
        signal?: AbortSignal;
    }
): Promise<shared.MediaItem> {
    const parent = await ownRow(actor.userId, sourceId);
    if (parent.kind !== "image" || !parent.attachmentId) throw new MediaRefusal("not_found");
    const drawn: providers.MediaFile | null = input.base
        ? { bytes: bytesOf(input.base), mediaType: "image/png" }
        : null;
    const mask = input.mask ? { bytes: bytesOf(input.mask), mediaType: "image/png" } : null;
    const marked = input.marked ? { bytes: bytesOf(input.marked), mediaType: "image/png" } : null;
    const size = drawn ? shared.pngSize(drawn.bytes) : null;
    if (drawn && !size) throw new MediaRefusal("invalid");
    for (const layer of [mask, marked]) {
        if (!layer) continue;
        const other = shared.pngSize(layer.bytes);
        if (!size || !other || other.width !== size.width || other.height !== size.height) {
            throw new MediaRefusal("invalid");
        }
    }
    const settings = await mediaSettings(actor.userId);
    const use = await ready(actor, { kind: "image", edit: true }, [
        input.model,
        settings.editModel,
        settings.imageModel,
        `${parent.provider}/${parent.model}`
    ]);
    await admit(actor.userId, "image");
    const prompt = await allowedWords(actor.userId, use, input.prompt);
    const source = drawn ?? (await fileOf(actor.userId, parent.attachmentId));
    const row = await begin(
        actor.userId,
        {
            kind: "image",
            operation: "edit",
            inChat: input.inChat === true,
            provider: use.model.provider,
            model: use.model.model,
            prompt,
            aspect: parent.aspect,
            threadId: input.threadId ?? parent.threadId
        },
        parent
    );
    return makePicture(actor, use, row, {
        prompt,
        aspect: null,
        source,
        mask: use.model.mask ? mask : null,
        // A model with a mask of its own needs no drawing of it.
        marked: use.model.mask && mask ? null : marked,
        signal: input.signal
    });
}

/** A picture somebody attached to a chat, so it can be edited like any other. */
export async function importPicture(
    actor: MediaActor,
    attachmentId: string
): Promise<shared.MediaItem> {
    await accessOf(actor);
    const file = await prisma.polarAttachment.findFirst({
        where: { id: attachmentId, userId: actor.userId },
        select: { id: true, mediaType: true, name: true, threadId: true }
    });
    if (!file || !file.mediaType.startsWith("image/")) throw new MediaRefusal("not_found");
    const known = await store
        .mediaRows()
        .findFirst({ where: { attachmentId, userId: actor.userId } });
    if (known) return mediaItem(known);
    const row = await begin(actor.userId, {
        kind: "image",
        operation: "upload",
        status: "done",
        provider: "",
        model: "",
        prompt: file.name.slice(0, 200),
        attachmentId,
        threadId: file.threadId
    });
    return mediaItem(row);
}

// --- Video -------------------------------------------------------------------

/** The jobs this process is running, so cancel can stop the request itself. */
const running = new Map<string, AbortController>();

const pause = (ms: number, signal: AbortSignal) =>
    new Promise<void>((resolve, reject) => {
        const timer = setTimeout(resolve, ms);
        signal.addEventListener(
            "abort",
            () => {
                clearTimeout(timer);
                reject(new providers.MediaError("interrupted"));
            },
            { once: true }
        );
    });

export async function startVideo(
    actor: MediaActor,
    input: {
        prompt: string;
        model: string | null;
        aspect: catalog.MediaAspect | null;
        seconds: number | null;
        sourceId?: string | null;
        threadId: string | null;
    }
): Promise<shared.MediaItem> {
    const source = input.sourceId ? await ownRow(actor.userId, input.sourceId) : null;
    if (source && (source.kind !== "image" || !source.attachmentId)) {
        throw new MediaRefusal("not_found");
    }
    const settings = await mediaSettings(actor.userId);
    const use = await ready(actor, { kind: "video" }, [input.model, settings.videoModel]);
    await admit(actor.userId, "video");
    const prompt = await allowedWords(actor.userId, use, input.prompt);
    const aspect =
        input.aspect && catalog.VIDEO_ASPECTS.includes(input.aspect) ? input.aspect : "16:9";
    const row = await begin(actor.userId, {
        kind: "video",
        operation: "generate",
        provider: use.model.provider,
        model: use.model.model,
        prompt,
        aspect,
        seconds: input.seconds ?? catalog.VIDEO_SECONDS_DEFAULT,
        threadId: input.threadId ?? source?.threadId ?? null
    });
    const picture = source?.attachmentId ? await fileOf(actor.userId, source.attachmentId) : null;
    // Not awaited: the job outlives the request that asked for it.
    void runVideo(row, use, picture);
    return mediaItem(row);
}

async function runVideo(
    row: store.MediaRow,
    use: Ready,
    source: providers.MediaFile | null
): Promise<void> {
    if (running.has(row.id)) return;
    const stop = new AbortController();
    running.set(row.id, stop);
    // Says the job is alive, and notices a cancel made on another process.
    const beat = setInterval(() => {
        void store
            .mediaRows()
            .updateMany({
                where: { id: row.id, status: "running" },
                data: { updatedAt: new Date() }
            })
            .then((alive) => {
                if (alive.count === 0) stop.abort();
            })
            .catch(() => undefined);
    }, HEARTBEAT_MS);
    try {
        const ask: providers.VideoAsk = {
            model: use.model,
            apiKey: use.apiKey,
            prompt: row.prompt,
            aspect: (row.aspect ?? "16:9") as catalog.MediaAspect,
            seconds: row.seconds ?? catalog.VIDEO_SECONDS_DEFAULT,
            source,
            signal: stop.signal
        };
        const bytes =
            use.model.provider === "xai"
                ? await xaiJob(row, ask, stop.signal)
                : await providers.googleVideo(ask, (ms) => pause(ms, stop.signal));
        const costUsd = use.model.price === null ? null : use.model.price * ask.seconds;
        await record(row.userId, row.threadId, use, use.model, costUsd);
        await finish(row, { bytes, mediaType: "video/mp4" }, costUsd);
    } catch (error) {
        await fail(row.id, mediaFailureCode(error)).catch(() => undefined);
    } finally {
        clearInterval(beat);
        running.delete(row.id);
    }
}

async function xaiJob(
    row: store.MediaRow,
    ask: providers.VideoAsk,
    signal: AbortSignal
): Promise<Uint8Array> {
    let job = row.providerJobId;
    if (!job) {
        job = await providers.startXaiVideo(ask);
        await store.mediaRows().updateMany({ where: { id: row.id }, data: { providerJobId: job } });
    }
    // Asked at least once: a job taken up late may already be done.
    do {
        const state = await providers.xaiVideoState(ask.apiKey, job, signal);
        if (state.state === "done") {
            return providers.downloadMedia(state.url, {}, providers.VIDEO_BYTES_MAX, signal);
        }
        if (state.state === "failed") throw new providers.MediaError("rejected");
        if (state.progress !== null) {
            await store.mediaRows().updateMany({
                where: { id: row.id, status: "running" },
                data: { progress: Math.max(0, Math.min(99, Math.round(state.progress))) }
            });
        }
        await pause(POLL_MS, signal);
    } while (Date.now() - row.createdAt.getTime() < VIDEO_JOB_MS);
    throw new providers.MediaError("timeout");
}

/**
 * Jobs no process is running any more, after a restart or an update: an xAI
 * video is asked about again by its job id; anything else cannot be taken up and
 * is marked as interrupted.
 */
export async function sweepMediaJobs(
    now = Date.now()
): Promise<{ resumed: number; dropped: number }> {
    const stale = await store.mediaRows().findMany({
        where: { status: "running", updatedAt: { lt: new Date(now - 3 * HEARTBEAT_MS) } },
        orderBy: { updatedAt: "asc" },
        take: 50
    });
    let resumed = 0;
    let dropped = 0;
    for (const row of stale) {
        if (running.has(row.id)) continue;
        if (row.kind === "image" && now - row.createdAt.getTime() < IMAGE_STALE_MS) continue;
        if (row.kind === "video" && row.providerJobId) {
            // Claimed by its last beat, so two runners do not both take it.
            const claimed = await store.mediaRows().updateMany({
                where: { id: row.id, updatedAt: row.updatedAt },
                data: { updatedAt: new Date(now) }
            });
            if (claimed.count === 0) continue;
            const use = await ready({ userId: row.userId }, { kind: "video" }, [
                `${row.provider}/${row.model}`
            ]).catch(() => null);
            if (use && use.model.provider === row.provider) {
                void runVideo(row, use, null);
                resumed++;
                continue;
            }
        }
        await fail(row.id, "interrupted");
        dropped++;
    }
    return { resumed, dropped };
}

export async function cancelMedia(userId: string, id: string): Promise<shared.MediaItem> {
    const row = await ownRow(userId, id);
    const cancelled = await store.mediaRows().updateMany({
        where: { id, userId, status: "running" },
        data: { status: "cancelled", progress: null }
    });
    if (cancelled.count > 0) running.get(row.id)?.abort();
    return reread(userId, id);
}

// --- Reading -----------------------------------------------------------------

/** One page of the library: the newest version of each thing made. */
export async function listMedia(
    userId: string,
    input: { kind: catalog.MediaKind | null; cursor: string | null }
): Promise<{ items: shared.MediaItem[]; cursor: string | null }> {
    const rows = await store.mediaRows().findMany({
        where: {
            userId,
            head: true,
            NOT: { operation: "upload" },
            ...(input.kind && { kind: input.kind }),
            ...(input.cursor && { id: { lt: input.cursor } })
        },
        orderBy: { id: "desc" },
        take: PAGE + 1
    });
    const items = rows.slice(0, PAGE);
    return {
        items: items.map(mediaItem),
        cursor: rows.length > PAGE ? items.at(-1)!.id : null
    };
}

/** One item and every version of it, oldest first. */
export async function mediaDetail(
    userId: string,
    id: string
): Promise<{ item: shared.MediaItem; versions: shared.MediaItem[] }> {
    const row = await ownRow(userId, id);
    const rows = await store.mediaRows().findMany({
        where: { userId, rootId: row.rootId },
        orderBy: { id: "desc" },
        take: VERSIONS_MOST
    });
    return { item: mediaItem(row), versions: rows.reverse().map(mediaItem) };
}

/** The row and file of one item, for the route that serves a video. */
export async function mediaFile(userId: string, id: string) {
    const row = await ownRow(userId, id);
    if (!row.attachmentId) return null;
    return prisma.polarAttachment.findFirst({
        where: { id: row.attachmentId, userId },
        select: { name: true, mediaType: true, size: true, connectionId: true, path: true }
    });
}

/** Everything made from one original, gone. A picture the person uploaded stays
 *  with its chat: only what was made from it is deleted. */
export async function deleteMedia(userId: string, id: string): Promise<void> {
    const row = await ownRow(userId, id);
    const rows = await store.mediaRows().findMany({
        where: { userId, rootId: row.rootId },
        take: VERSIONS_MOST * 10
    });
    for (const entry of rows) running.get(entry.id)?.abort();
    const made = rows.flatMap((entry) =>
        entry.operation !== "upload" && entry.attachmentId ? [entry.attachmentId] : []
    );
    const files = await prisma.polarAttachment.findMany({
        where: { id: { in: made }, userId },
        select: { id: true, connectionId: true, path: true }
    });
    await store.mediaRows().deleteMany({ where: { userId, rootId: row.rootId } });
    await discardPolarAttachments(files);
}
