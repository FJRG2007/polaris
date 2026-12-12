/**
 * The face an account shows, and where a photo of it is kept.
 *
 * Three answers, in order, and the first one that exists wins:
 *
 *   1. a photo the person uploaded
 *   2. whatever Gravatar has for the address they sign in with
 *   3. their initials, drawn by the client
 *
 * Gravatar is asked by Polaris, never by the browser. A page that pointed an
 * <img> at gravatar.com would put a hash of every colleague's email address into
 * the markup and tell Automattic who is looking at whom, which is a lot to give
 * away for a picture. Asking from the server costs one request per address per
 * day and gives away only that this instance exists. An administrator who does
 * not want even that turns it off.
 *
 * Where uploaded photos are written is `storage-target`'s decision, the same one
 * task attachments make and separately settable: a photo is read constantly and
 * weighs nothing, so an instance may reasonably want it on its own disk while
 * the big attachments go to the NAS.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import { prisma } from "@polaris/db";
import { createHash } from "node:crypto";
import { setBounded } from "@/lib/bounded-map";
import { fetchImage } from "@/lib/safe-fetch";
import { getSetting, setSetting } from "@/lib/setting-store";
import {
    AUTOMATIC_TARGET,
    driverForTarget,
    LOCAL_TARGET,
    placeFile,
    resolveStorageTarget,
    safeName,
    storageTargetOptions,
    type TargetOption,
    type UploadTarget
} from "@/lib/storage-target";

/** Where profile photos go: a storage connection's id, `local`, or `auto`. */
const AVATAR_TARGET_KEY = "avatars.target";
/** Whether an address with no uploaded photo may be looked up on Gravatar. */
const AVATAR_GRAVATAR_KEY = "avatars.gravatar";

/** The folder under POLARIS_DATA_DIR used when photos stay on this server. */
const LOCAL_FOLDER = "avatars";

/** One reserved folder, so a NAS owner can find, move or back up every profile
 *  photo at once instead of hunting them through the uploads tree. */
const AVATAR_ROOT = "polaris/avatars";

/**
 * 2 MB. Well past anything the browser sends - it downsizes to a square before
 * uploading - and low enough that a hand-rolled request cannot park a poster on
 * the disk. Not a setting: nobody has a reason to want a bigger profile photo.
 */
export const MAX_AVATAR_BYTES = 2 * 1024 * 1024;

/**
 * What a profile photo may be.
 *
 * SVG is absent on purpose and must stay absent: it is a document, it can carry
 * script, and it would be served from Polaris's own origin. The three raster
 * formats every browser writes cover everything anybody would upload.
 */
const ALLOWED_MIME = new Map<string, string>([
    ["image/png", ".png"],
    ["image/jpeg", ".jpg"],
    ["image/webp", ".webp"],
    ["image/gif", ".gif"]
]);

/**
 * What the bytes actually are, ignoring what the request claimed.
 *
 * A declared content type is a client's word for it, and the type a file is
 * served back as decides what a browser will do with it. So the answer comes
 * from the first bytes instead, and anything unrecognized is refused rather than
 * stored and worried about later.
 */
export function sniffImageMime(bytes: Uint8Array): string | null {
    const starts = (...signature: number[]) =>
        signature.every((byte, index) => bytes[index] === byte);
    if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
    if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
    if (starts(0x47, 0x49, 0x46, 0x38)) return "image/gif";
    // RIFF....WEBP
    if (
        starts(0x52, 0x49, 0x46, 0x46) &&
        bytes[8] === 0x57 &&
        bytes[9] === 0x45 &&
        bytes[10] === 0x42
    ) {
        return "image/webp";
    }
    return null;
}

export interface AvatarSettings {
    /** What is stored: a connection id, `local`, or `auto`. */
    readonly choice: string;
    /** What that currently resolves to. */
    readonly resolved: UploadTarget;
    readonly gravatar: boolean;
    readonly options: TargetOption[];
}

/** Whether this instance may look an address up on Gravatar. On unless somebody
 *  turned it off: a fresh install should show the faces people already have. */
export async function gravatarEnabled(): Promise<boolean> {
    return (await getSetting(AVATAR_GRAVATAR_KEY)) !== "off";
}

/** What the settings screen shows and edits. */
export async function avatarSettings(): Promise<AvatarSettings> {
    const [choice, resolved, gravatar, options] = await Promise.all([
        getSetting(AVATAR_TARGET_KEY),
        resolveStorageTarget(AVATAR_TARGET_KEY),
        gravatarEnabled(),
        storageTargetOptions()
    ]);
    return { choice: choice ?? AUTOMATIC_TARGET, resolved, gravatar, options };
}

export async function setAvatarSettings(input: {
    target: string;
    gravatar: boolean;
}): Promise<void> {
    await setSetting(AVATAR_TARGET_KEY, input.target);
    await setSetting(AVATAR_GRAVATAR_KEY, input.gravatar ? "on" : "off");
}

// ---------------------------------------------------------------------------
// The photo somebody uploaded
// ---------------------------------------------------------------------------

/**
 * Who a photo belongs to.
 *
 * An organization has a face for the same reasons a person does - it appears in
 * a switcher, a list and a header - and gets it the same way, through the same
 * storage target and the same size and format rules. Only the row differs, so
 * that is the only thing this discriminates.
 */
export type AvatarOwner =
    | { readonly kind: "user"; readonly id: string }
    /**
     * The wide picture across the top of one person's profile.
     *
     * The same owner as `user` and a different picture, which is why it is a
     * kind rather than a flag: everything about keeping it - the storage the
     * instance chose, the formats, the one-row-replaces-the-last rule, the
     * deletion of the file the row used to name - is the same, and only the
     * table it lands in differs.
     */
    | { readonly kind: "banner"; readonly id: string }
    | { readonly kind: "org"; readonly id: string }
    /** The wide picture across the top of an organization's page - the same
     *  relationship to `org` that `banner` has to `user`. */
    | { readonly kind: "orgBanner"; readonly id: string }
    /** A chat space - what a Discord server calls its icon. */
    | { readonly kind: "space"; readonly id: string }
    /** One conversation: a group, or a channel inside a space. */
    | { readonly kind: "channel"; readonly id: string }
    /** A channel's incoming webhook: the face its messages carry. */
    | { readonly kind: "webhook"; readonly id: string };

interface AvatarRow {
    readonly connectionId: string | null;
    readonly path: string;
    readonly updatedAt: Date;
    readonly mime: string;
}

async function readRow(owner: AvatarOwner): Promise<AvatarRow | null> {
    if (owner.kind === "user") return prisma.userAvatar.findUnique({ where: { userId: owner.id } });
    if (owner.kind === "banner")
        return prisma.userBanner.findUnique({ where: { userId: owner.id } });
    if (owner.kind === "org") {
        return prisma.organizationAvatar.findUnique({ where: { orgId: owner.id } });
    }
    if (owner.kind === "orgBanner") {
        return prisma.organizationBanner.findUnique({ where: { orgId: owner.id } });
    }
    if (owner.kind === "space") {
        return prisma.chatSpaceAvatar.findUnique({ where: { spaceId: owner.id } });
    }
    if (owner.kind === "webhook") {
        return prisma.chatWebhookAvatar.findUnique({ where: { webhookId: owner.id } });
    }
    return prisma.chatChannelAvatar.findUnique({ where: { channelId: owner.id } });
}

/**
 * Replace a photo.
 *
 * The old file is removed after the new row is written rather than before: a
 * failed upload that has already deleted the previous photo leaves whoever
 * uploaded it worse off than when they started.
 */
export async function storeAvatar(
    owner: AvatarOwner,
    bytes: Uint8Array,
    mime: string
): Promise<void> {
    const extension = ALLOWED_MIME.get(mime);
    if (!extension) throw new Error("That kind of image is not accepted");

    const previous = await readRow(owner);
    // A name of its own rather than the owner's id: a photo replaced while
    // another browser still has the old one cached must not be served the new
    // bytes under the old name, and a name cannot escape the folder this way
    // either. The kind is in the name so the two never collide on one disk.
    const path = `${AVATAR_ROOT}/${owner.kind}-${safeName(owner.id)}-${randomUuid()}${extension}`;

    // Wherever photos are sent, or this server when that storage will not keep
    // them - the same placement a voice message gets, through the same function,
    // because they were two implementations of one rule and only one of them was
    // right: a recording survived an unplugged NAS and a photo did not.
    const placed = await placeFile({
        target: await resolveStorageTarget(AVATAR_TARGET_KEY),
        localFolder: LOCAL_FOLDER,
        folder: AVATAR_ROOT,
        path,
        bytes,
        mime,
        what: "photo"
    });

    const stored = {
        connectionId: placed.targetId === LOCAL_TARGET ? null : placed.targetId,
        path,
        mime,
        size: bytes.length
    };
    // The bytes are on the disk and nothing points at them yet. If the row does
    // not land, they never will be pointed at - and `placeFile` only tidies up
    // after its own failures, not after one here.
    try {
        await writeRow(owner, stored);
    } catch (error) {
        await removeFile(stored.connectionId, path);
        throw error;
    }

    if (previous) await removeFile(previous.connectionId, previous.path);
}

/** Where a photo landed, recorded against whoever it is of. */
async function writeRow(
    owner: AvatarOwner,
    stored: { connectionId: string | null; path: string; mime: string; size: number }
): Promise<void> {
    if (owner.kind === "user") {
        await prisma.userAvatar.upsert({
            where: { userId: owner.id },
            create: { userId: owner.id, ...stored },
            update: stored
        });
    } else if (owner.kind === "banner") {
        await prisma.userBanner.upsert({
            where: { userId: owner.id },
            create: { userId: owner.id, ...stored },
            update: stored
        });
    } else if (owner.kind === "org") {
        await prisma.organizationAvatar.upsert({
            where: { orgId: owner.id },
            create: { orgId: owner.id, ...stored },
            update: stored
        });
    } else if (owner.kind === "orgBanner") {
        await prisma.organizationBanner.upsert({
            where: { orgId: owner.id },
            create: { orgId: owner.id, ...stored },
            update: stored
        });
    } else if (owner.kind === "space") {
        await prisma.chatSpaceAvatar.upsert({
            where: { spaceId: owner.id },
            create: { spaceId: owner.id, ...stored },
            update: stored
        });
    } else if (owner.kind === "webhook") {
        await prisma.chatWebhookAvatar.upsert({
            where: { webhookId: owner.id },
            create: { webhookId: owner.id, ...stored },
            update: stored
        });
    } else {
        await prisma.chatChannelAvatar.upsert({
            where: { channelId: owner.id },
            create: { channelId: owner.id, ...stored },
            update: stored
        });
    }
}

/** Go back to initials - or, for an account, to Gravatar if this instance uses
 *  it. An organization has no Gravatar to fall back to. */
export async function deleteAvatar(owner: AvatarOwner): Promise<void> {
    const existing = await readRow(owner);
    if (!existing) return;
    if (owner.kind === "user") await prisma.userAvatar.delete({ where: { userId: owner.id } });
    else if (owner.kind === "banner")
        await prisma.userBanner.delete({ where: { userId: owner.id } });
    else if (owner.kind === "org") {
        await prisma.organizationAvatar.delete({ where: { orgId: owner.id } });
    } else if (owner.kind === "orgBanner") {
        await prisma.organizationBanner.delete({ where: { orgId: owner.id } });
    } else if (owner.kind === "space") {
        await prisma.chatSpaceAvatar.delete({ where: { spaceId: owner.id } });
    } else if (owner.kind === "webhook") {
        await prisma.chatWebhookAvatar.delete({ where: { webhookId: owner.id } });
    } else {
        await prisma.chatChannelAvatar.delete({ where: { channelId: owner.id } });
    }
    await removeFile(existing.connectionId, existing.path);
}

/** The kinds of thing that have a photo and can themselves be deleted. An
 *  account is one subject with two pictures; everything else has one. */
export type AvatarSubject = "user" | "org" | "space" | "channel" | "webhook";

/**
 * Take a subject's photos with it, before the rows saying where they are go.
 *
 * Deleting an account, an organization, a space or a channel cascades its photo
 * row away, and a cascade removes rows, not bytes - so the picture stayed on the
 * disk with nothing left anywhere that knew it was there. For an account that is
 * somebody's face outliving their account, which is the one kind of leftover
 * nobody would defend, and it is unfindable afterwards: the only record of where
 * it was written went with the row.
 *
 * Called before the delete, for the same reason the chat attachments are (see
 * `discardChannelFiles`): afterwards there is nothing left to read the path from.
 *
 * Returns the paths the storage would not give up, so the caller can say so
 * rather than let them go quiet. Nothing here throws: a photo that cannot be
 * removed must not be able to stop an account from being deleted.
 */
export async function discardAvatars(subject: AvatarSubject, id: string): Promise<string[]> {
    // An account and an organization each have two pictures and one id, so both
    // are two owners. Missing the second one is exactly the leftover this
    // function exists to prevent, and it is invisible: the row cascades away and
    // the bytes stay on the disk with nothing left that knows where they are.
    const owners: AvatarOwner[] =
        subject === "user"
            ? [
                  { kind: "user", id },
                  { kind: "banner", id }
              ]
            : subject === "org"
              ? [
                    { kind: "org", id },
                    { kind: "orgBanner", id }
                ]
              : [{ kind: subject, id }];
    // A channel's webhooks cascade with it, and their pictures with them.
    if (subject === "channel") {
        const hooks = await prisma.chatWebhookAvatar
            .findMany({ where: { webhook: { channelId: id } }, select: { webhookId: true } })
            .catch(() => []);
        for (const hook of hooks) owners.push({ kind: "webhook", id: hook.webhookId });
    }

    const left: string[] = [];
    for (const owner of owners) {
        const row = await readRow(owner).catch(() => null);
        if (!row) continue;
        if (!(await removeFile(row.connectionId, row.path))) left.push(row.path);
    }
    return left;
}

/**
 * Take the file with the row where that is possible.
 *
 * A file the storage refuses to delete (a NAS that is away, a connection that
 * has been removed) does not hold up the change: the person asked for their
 * photo to stop being their photo, and leaving an orphan on a disk its owner can
 * reach is a smaller problem than refusing them.
 */
async function removeFile(connectionId: string | null, path: string): Promise<boolean> {
    try {
        const driver = await driverForTarget(connectionId ?? LOCAL_TARGET, LOCAL_FOLDER);
        try {
            await driver.delete(path);
        } finally {
            await driver.dispose().catch(() => undefined);
        }
        return true;
    } catch (error) {
        console.error(`avatars: could not remove ${path}:`, error);
        return false;
    }
}

export interface AvatarImage {
    readonly bytes: Uint8Array;
    readonly mime: string;
    /** Changes whenever the picture does, so a browser can be told to keep the
     *  one it has rather than fetch it again. */
    readonly etag: string;
}

/**
 * A picture, identified before it is fetched.
 *
 * The tag is separate from the bytes on purpose. Once a browser has a face it
 * spends the rest of the day asking "still this one?", and answering that by
 * reading the whole file back off a NAS - for every person on a board, every
 * five minutes - is most of the work for none of the result. Knowing the tag
 * costs one row.
 */
export interface AvatarRef {
    readonly etag: string;
    readonly mime: string;
    /** Null when the storage that holds it cannot be reached. */
    readonly load: () => Promise<Uint8Array | null>;
}

/** The photo somebody uploaded, or null when they have not. */
async function uploadedAvatar(owner: AvatarOwner): Promise<AvatarRef | null> {
    const row = await readRow(owner);
    if (!row) return null;
    return {
        etag: `"u${row.updatedAt.getTime()}"`,
        mime: row.mime,
        load: async () => {
            // Opening the storage is itself a thing that fails - a session
            // against a box that is off - and it used to fail out here, past
            // every catch. That is a face that goes from initials to a broken
            // image the moment a share goes away, everywhere at once.
            const driver = await driverForTarget(
                row.connectionId ?? LOCAL_TARGET,
                LOCAL_FOLDER
            ).catch((error: unknown) => {
                console.error(`avatars: could not open the storage for ${row.path}:`, error);
                return null;
            });
            if (!driver) return null;
            try {
                return await drain(await driver.readStream(row.path));
            } catch (error) {
                // A NAS that is away shows initials rather than a broken image.
                // Not silently: an operator needs to know a disk went missing.
                console.error(`avatars: could not read ${row.path}:`, error);
                return null;
            } finally {
                await driver.dispose().catch(() => undefined);
            }
        }
    };
}

// ---------------------------------------------------------------------------
// Gravatar
// ---------------------------------------------------------------------------

/** Gravatar keys an address by the SHA-256 of it, trimmed and lowercased. */
export function gravatarHash(email: string): string {
    return createHash("sha256").update(email.trim().toLowerCase()).digest("hex");
}

/** Big enough for the largest place Polaris draws a face, and still small. */
const GRAVATAR_SIZE = 200;

/**
 * How long a Gravatar answer is trusted.
 *
 * People change their Gravatar about never, and a board full of faces would
 * otherwise be a board full of outbound requests. A day is short enough that a
 * change shows up the same week and long enough that the traffic is negligible.
 */
const GRAVATAR_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * How long a lookup that never got an answer stands.
 *
 * "Gravatar has nobody at this address" is an answer and keeps for a day. "We
 * could not ask" is not one, and treating it as if it were is how a single slow
 * moment takes everybody's face away for the rest of the day - a four-second
 * timeout on a home connection is not evidence about anybody's account. A minute
 * is long enough that a board full of faces does not retry a dead network once
 * per person, and short enough that nobody notices the outage ended.
 */
const GRAVATAR_RETRY_MS = 60 * 1000;

/** Never let a slow or blocked network hold an avatar request open. */
const GRAVATAR_TIMEOUT_MS = 4000;

interface GravatarMemo {
    /** When this stops being believed. */
    readonly until: number;
    readonly image: AvatarImage | null;
    /** Whether this is a remembered answer or a remembered failure to get one. */
    readonly failed: boolean;
}

/** Remembered per address, misses included - "this address has no Gravatar" is
 *  the answer worth caching hardest, since it is the common one. */
const gravatarCache = new Map<string, GravatarMemo>();
/** Every address anybody's mail names is a key, so the oldest answers go past
 *  these. A Gravatar is a 200px image, rarely more than a few dozen KB. */
const GRAVATAR_LIMITS = {
    maxEntries: 5_000,
    maxBytes: 32 * 1024 * 1024,
    sizeOf: (memo: GravatarMemo) => memo.image?.bytes.byteLength ?? 0
};

/**
 * What Gravatar has for an address, or null.
 *
 * `d=404` is what makes the third answer possible: asked this way Gravatar says
 * "nobody" instead of handing back a generated pattern, so an account with no
 * picture anywhere can still fall through to its initials.
 */
export async function gravatarImage(email: string): Promise<GravatarAnswer> {
    const hash = gravatarHash(email);
    const cached = gravatarCache.get(hash);
    if (cached && Date.now() < cached.until) {
        return { image: cached.image, certain: !cached.failed };
    }

    let image: AvatarImage | null = null;
    let answered = false;
    try {
        const response = await fetch(
            `https://gravatar.com/avatar/${hash}?d=404&s=${GRAVATAR_SIZE}`,
            {
                signal: AbortSignal.timeout(GRAVATAR_TIMEOUT_MS)
            }
        );
        // A picture and a 404 are both Gravatar telling us about the address.
        // A 429 or a 502 is Gravatar telling us about Gravatar, so it is worth
        // asking again shortly rather than standing in for an answer all day.
        answered = response.ok || response.status === 404;
        if (response.ok) {
            const bytes = new Uint8Array(await response.arrayBuffer());
            // Gravatar is a third party like any other: what it serves is
            // checked against the same list an upload is, not trusted by name.
            const mime = sniffImageMime(bytes);
            // Tagged by the picture rather than the address: the address never
            // changes, so tagging by it would pin the first Gravatar somebody
            // had into every browser that ever loaded it.
            if (mime && bytes.length <= MAX_AVATAR_BYTES) {
                image = {
                    bytes,
                    mime,
                    etag: `"g${createHash("sha256").update(bytes).digest("hex").slice(0, 16)}"`
                };
            }
        }
    } catch (error) {
        // Offline, blocked, or slow. Said once rather than once per avatar on
        // every page, and again only after the address has worked in between -
        // an operator needs to know egress broke, not to have the log filled
        // with it for as long as it stays broken.
        if (!cached?.failed) console.error("avatars: gravatar unreachable:", error);
    }

    // A failed lookup does not take away a face Polaris already had. The old
    // answer is kept and served while the retry window runs, because "the
    // network hiccuped" is not news about anybody's account - and without this
    // one slow moment blanks a face, the browser caches the blank for five
    // minutes, and the picture appears to come and go.
    const kept = answered ? image : (cached?.image ?? null);
    setBounded(
        gravatarCache,
        hash,
        {
            until: Date.now() + (answered ? GRAVATAR_TTL_MS : GRAVATAR_RETRY_MS),
            image: kept,
            failed: !answered
        },
        GRAVATAR_LIMITS
    );
    return { image: kept, certain: answered };
}

/** A Gravatar answer, and whether it is one. `certain` is false when the lookup
 *  failed: the caller may still have a picture to serve - the last one - but
 *  must not let a browser cache "there is none" on the strength of it. */
export interface GravatarAnswer {
    readonly image: AvatarImage | null;
    readonly certain: boolean;
}

/**
 * The picture the account somebody signed in with has for them.
 *
 * Cached exactly like a Gravatar, and for the same reasons: it is a request to
 * somebody else's server, it is asked for once per face on a page, and the
 * answer changes about as often as a person changes their profile picture
 * anywhere.
 *
 * Fetched through the guarded fetcher rather than plain `fetch`. The URL comes
 * out of the database - written by whatever provider the account was linked with
 * - and a server that follows a stored URL wherever it points is a request
 * forgery with a sign-in page in front of it. What it is allowed to reach is
 * `safe-fetch`'s business, and this is one of the callers that exists because
 * of it.
 */
async function linkedImage(url: string): Promise<GravatarAnswer> {
    const key = `linked:${url}`;
    const cached = gravatarCache.get(key);
    if (cached && Date.now() < cached.until)
        return { image: cached.image, certain: !cached.failed };

    let image: AvatarImage | null = null;
    let answered = false;
    try {
        const fetched = await fetchImage(url, MAX_AVATAR_BYTES);
        // Reaching the server at all is an answer, whether or not there was a
        // picture behind it; only a failure to reach it is worth retrying soon.
        answered = true;
        // What it serves is checked against the same list an upload is, never
        // trusted by the type it declares.
        const mime = fetched ? sniffImageMime(fetched.bytes) : null;
        if (fetched && mime) {
            image = {
                bytes: fetched.bytes,
                mime,
                // Tagged by the bytes rather than the address, so a provider that
                // reuses one URL for a changed picture is not pinned into every
                // browser that ever loaded it.
                etag: `"l${createHash("sha256").update(fetched.bytes).digest("hex").slice(0, 16)}"`
            };
        }
    } catch (error) {
        if (!cached?.failed) console.error("avatars: linked picture unreachable:", error);
    }

    const kept = answered ? image : (cached?.image ?? null);
    gravatarCache.set(key, {
        until: Date.now() + (answered ? GRAVATAR_TTL_MS : GRAVATAR_RETRY_MS),
        image: kept,
        failed: !answered
    });
    return { image: kept, certain: answered };
}

/** Forget an address, so a photo taken down here is not shadowed by a stale
 *  "this account has a Gravatar" for the rest of the day. */
export function forgetGravatar(email: string): void {
    gravatarCache.delete(gravatarHash(email));
}

// ---------------------------------------------------------------------------
// What the route serves
// ---------------------------------------------------------------------------

/**
 * What to serve for an account: the photo they uploaded, else their Gravatar,
 * else nothing and let the initials stand.
 *
 * A Gravatar arrives already fetched, because whether one exists is only
 * answerable by asking - but the answer is remembered for a day, so this is a
 * lookup rather than a request nearly every time.
 */
export interface AvatarAnswer {
    readonly picture: AvatarRef | null;
    /**
     * Whether "no picture" is a fact rather than a shrug.
     *
     * False only when a lookup failed, and it exists because of what the caller
     * does next: a browser told "no picture, keep that for five minutes" on the
     * strength of one timed-out request will hide a face that was there all
     * along, and hide it long after the network came back.
     */
    readonly certain: boolean;
}

export async function resolveAvatar(userId: string): Promise<AvatarAnswer> {
    const uploaded = await uploadedAvatar({ kind: "user", id: userId });
    if (uploaded) return { picture: uploaded, certain: true };

    const user = await prisma.user.findUnique({
        where: { id: userId },
        select: { email: true, image: true }
    });
    if (!user) return { picture: null, certain: true };

    // The picture whoever they signed in with had for them. It sits here rather
    // than being read by whatever draws the face: pages used to put it straight
    // into an <img>, which meant it outranked the photo the person had actually
    // uploaded, and went on being drawn after they took that photo down. In this
    // order it is what it should always have been - the answer for somebody who
    // has not chosen one.
    //
    // Fetched by Polaris and never by the browser, for the same reason Gravatar
    // is: an <img> pointing at the provider would tell them who is looking at
    // whom, on every screen with a face on it.
    if (user.image) {
        const { image, certain } = await linkedImage(user.image);
        if (image) {
            return {
                picture: { etag: image.etag, mime: image.mime, load: async () => image.bytes },
                certain
            };
        }
    }

    if (!(await gravatarEnabled())) return { picture: null, certain: true };
    const { image, certain } = await gravatarImage(user.email);
    return {
        picture: image
            ? { etag: image.etag, mime: image.mime, load: async () => image.bytes }
            : null,
        certain
    };
}

/**
 * The banner on somebody's profile, or null when they have not put one up.
 *
 * Null is the ordinary answer rather than a failure, and it is most accounts:
 * what the profile draws instead is a color taken from the face above it, which
 * is a banner nobody had to choose. There is nothing to fall through to here -
 * Gravatar has no banner - so this is the row or nothing.
 */
export async function resolveBanner(userId: string): Promise<AvatarRef | null> {
    return uploadedAvatar({ kind: "banner", id: userId });
}

/**
 * The picture for an organization, or null when it has none.
 *
 * One answer rather than three: an organization has no email address, so there
 * is no Gravatar to fall through to and nothing to look up on a third party. It
 * is the uploaded photo or its initials, which is also why this cannot leak an
 * organization's existence - a 404 here is the same 404 as for one with no photo.
 */
export async function resolveOrgAvatar(orgId: string): Promise<AvatarRef | null> {
    return uploadedAvatar({ kind: "org", id: orgId });
}

/** The band across the top of an organization's page, or null when it has none.
 *  Like a person's, the color drawn underneath is the answer when it does. */
export async function resolveOrgBanner(orgId: string): Promise<AvatarRef | null> {
    return uploadedAvatar({ kind: "orgBanner", id: orgId });
}

/**
 * The picture on a space or a conversation, or null when it has none.
 *
 * Null is an ordinary answer here rather than a failure: most conversations have
 * no picture, and what is drawn instead - the faces of the people in it - is
 * better than a photo would be for a group of three.
 */
export async function resolveChatAvatar(
    kind: "space" | "channel" | "webhook",
    id: string
): Promise<AvatarRef | null> {
    return uploadedAvatar({ kind, id });
}

async function drain(stream: ReadableStream<Uint8Array>): Promise<Uint8Array> {
    const chunks: Uint8Array[] = [];
    let total = 0;
    const reader = stream.getReader();
    for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        chunks.push(value);
        total += value.length;
        // A stored photo cannot be bigger than this, so anything that is has
        // been replaced under us on the storage; stop rather than read it in.
        if (total > MAX_AVATAR_BYTES) {
            await reader.cancel().catch(() => undefined);
            throw new Error("That file is too big to be a profile photo");
        }
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
    }
    return bytes;
}
