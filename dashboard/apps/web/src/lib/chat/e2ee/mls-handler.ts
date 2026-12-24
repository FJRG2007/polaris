/**
 * `/api/e2ee/mls`, as a plain function over a Request so the tests drive what
 * the route serves. 404 while sealed chat is off (`sealedChatServed()`): nothing about it
 * exists then.
 *
 * Authorization, on every op: a session; a device is only ever the session's
 * own (`registerDevice` first); every conversation op needs the account to
 * reach the conversation (`channelAccess`), and so does every account the op
 * names - whose key packages are claimed, who a Welcome or a history-key
 * envelope is for. A device reads only the group-wide log and its own
 * Welcomes, and only history keys sealed to its own account.
 *
 * `account-keys` hands out public keys only of accounts that reach the
 * conversation, and answers an account outside it exactly as one without a
 * key (left out, never refused), so it cannot be used to learn who exists or
 * who has set up encryption anywhere but in a conversation the caller is in.
 * `member-account-keys` lists the keys of the conversation's own people only,
 * to a caller who is one of them. `roster` answers a member which of the
 * accounts it names have left the conversation - what anybody in it sees on
 * its member list - and who is in it with a device but holds no leaf.
 */

import { chatE2eeState, sealedChatServed, sealingAllowed } from "./flag";
import { NextResponse } from "next/server";
import { announceSealing } from "./sealing-notice";
import { publishChatChange } from "@/lib/chat/live";
import * as delivery from "./mls-delivery";
import * as sealed from "./sealed-messages";
import { fromPhoneApp } from "@/lib/mobile/device-proof";
import { originUserAgent, originUserAgentBrands, originUserAgentPlatform } from "@polaris/core";
import * as segments from "./search-segments-service";
import { conversationSealed } from "./sealed-conversation";
import { SEALED_MEMBER_CAP } from "./encryption-mode";
import { channelEncryptionMode, sealedHeadcount } from "./encryption-policy";
import { backgroundUser } from "@/lib/session";
import { sealedAppOutdated } from "./client-version";
import { mlsBody, type MlsBody } from "./schemas";
import * as content from "@polaris/chat-crypto/message-content";
import { LEGACY_EPOCH } from "./mls-history-keys";
import {
    channelAccess,
    conversationAudience,
    conversationAudiencePage,
    type ChatAccessError
} from "@/lib/chat/access";
import { rateLimit } from "@/lib/rate-limit-service";

const WINDOW_MS = 15 * 60 * 1000;
const PER_ACCOUNT = 1_200;
/** How a (retired, VULN-0056) organization recovery key was named as a history-key recipient (`recoveryRecipient`). */
const ORK_PREFIX = "ork:";
/** Members per `member-account-keys` page. */
const MEMBER_PAGE = 100;
/** Accounts `roster` checks outside the list, and names to add, at most (a `claim-key-packages` call's worth). */
const JOINABLE_PAGE = 100;

function json(body: unknown, status = 200): NextResponse {
    return NextResponse.json(body, { status, headers: { "cache-control": "no-store" } });
}

async function readBody(request: Request): Promise<unknown> {
    const type = request.headers.get("content-type") ?? "";
    if (!/^application\/json(;|$)/i.test(type.trim())) return null;
    try {
        return await request.json();
    } catch {
        return null;
    }
}

const bytes = (value: string) => new Uint8Array(Buffer.from(value, "base64url"));
const text = (value: Uint8Array) => Buffer.from(value).toString("base64url");

/** Every one of these accounts reaches the conversation. */
async function allReach(channelId: string, userIds: Iterable<string>): Promise<boolean> {
    const distinct = [...new Set(userIds)];
    const reached = await Promise.all(distinct.map((id) => channelAccess({ id }, channelId)));
    return reached.every(Boolean);
}

/** The account half of a `${userId}/${device}` address (the schema fixes its shape). */
const accountOf = (address: string) => address.slice(0, address.indexOf("/"));

/**
 * What the server says of a group's roster as the caller's copy holds it
 * (`accounts`, the accounts with a leaf; `devices`, their leaves): the accounts
 * that left, the ones that may join, the retired devices, and whether somebody
 * who left with no leaf still holds the current epoch's key (`rekey`).
 *
 * The people on the conversation's list reach it; anybody else named (a member the
 * server runs, or one who left) is asked of `channelAccess`, the rule every op follows -
 * at most a page of them per call, so naming made-up ids buys no more than any other op.
 */
async function rosterOf(
    userId: string,
    channelId: string,
    accounts: readonly string[],
    devices: readonly string[],
    ciphersuite: number
) {
    const audience = new Set((await conversationAudience({ id: userId }, channelId)) ?? []);
    const named = new Set(accounts);
    const others = [...named]
        .filter((id) => id !== userId && !audience.has(id))
        .slice(0, JOINABLE_PAGE);
    const reach = await Promise.all(others.map((id) => channelAccess({ id }, channelId)));
    const candidates = [...audience].filter((id) => id !== userId && !named.has(id));
    // Devices are answered only for the accounts named here or the caller's own, so the
    // call says nothing about the devices of anybody outside the caller's group.
    const asked = devices.filter((address) => {
        const account = accountOf(address);
        return account === userId || named.has(account);
    });
    const [joinable, retired, holders] = await Promise.all([
        delivery.accountsWithKeyPackages(candidates, ciphersuite, JOINABLE_PAGE),
        delivery.retiredDevices(asked),
        delivery.currentKeyHolders(channelId, [...audience, userId], JOINABLE_PAGE)
    ]);
    // Somebody with no leaf who still holds the current epoch's key (sealed to them while they were in it) and no
    // longer reaches the conversation: removing a leaf would not move the epoch, so the caller moves it itself.
    const holderReach = await Promise.all(
        holders.filter((id) => !named.has(id)).map((id) => channelAccess({ id }, channelId))
    );
    return {
        departed: others.filter((_, i) => !reach[i]),
        joinable,
        retired,
        rekey: holderReach.some((reached) => !reached)
    };
}

/**
 * Whether these history-key envelopes may be stored for `userId`: each one
 * signed (the signed format) by one and the same device of the caller's,
 * under the signature key registered for that device and bound to its own
 * recipient, conversation and epoch; and that device may write this epoch's
 * key at all (`historyKeyWriter`: no epoch ahead of the group, and a writer
 * that holds the key as far as the server can tell).
 */
async function historyKeysTaken(
    userId: string,
    channelId: string,
    epoch: bigint,
    envelopes: readonly { recipient: string; envelope: string }[]
): Promise<boolean> {
    const signers = await Promise.all(
        envelopes.map((e) =>
            content.signedHistoryKeySigner(bytes(e.envelope), {
                recipient: e.recipient,
                conversationId: channelId,
                epoch
            })
        )
    );
    const address = signers[0]?.address;
    if (!address || signers.some((signer) => signer?.address !== address)) return false;
    const slash = address.indexOf("/");
    if (slash <= 0 || address.slice(0, slash) !== userId) return false;
    const registered = await delivery.deviceSignatureKey(userId, address.slice(slash + 1));
    if (
        !registered ||
        signers.some(
            (signer) => !signer || !Buffer.from(signer.signatureKey).equals(Buffer.from(registered))
        )
    )
        return false;
    return delivery.historyKeyWriter(
        channelId,
        { userId, address },
        epoch,
        envelopes.map((e) => e.recipient)
    );
}

/** The device is the session's own and known; its use keeps it from counting as inactive. */
async function ownDevice(userId: string, device: string): Promise<boolean> {
    return delivery.touchDevice(userId, device);
}

const REFUSED = { error: "refused" } as const;

/** Whether a conversation's people fit in a sealed group (`SEALED_MEMBER_CAP`); one that is not sealed at all fits. */
async function fitsCap(channelId: string): Promise<boolean> {
    const count = await sealedHeadcount({ channelId });
    return count === null || count <= SEALED_MEMBER_CAP;
}

/** The request's own description of itself, read the way a session records it. */
const deviceClient = (headers: Headers): delivery.DeviceClient => ({
    userAgent: originUserAgent(headers),
    userAgentBrands: originUserAgentBrands(headers),
    userAgentPlatform: originUserAgentPlatform(headers)
});

export async function handleMls(request: Request): Promise<Response> {
    // i18n-ignore: a reason code the client reads, never shown as it is
    if (!(await sealedChatServed())) return json({ error: "Not found" }, 404);
    const user = await backgroundUser();
    // i18n-ignore: a status body no screen shows
    if (!user) return json({ error: "Unauthorized" }, 401);
    // A Polaris app too old for sealed chat gets no device here, and its page says
    // to update instead (owner decision 5: no plaintext copy for old clients).
    const outdated = sealedAppOutdated(request.headers.get("user-agent"));
    if (outdated)
        // i18n-ignore: a reason code the client reads, never shown as it is
        return json({ error: "updateApp", app: outdated.app, minimum: outdated.minimum }, 426);
    const parsed = mlsBody.safeParse(await readBody(request));
    if (!parsed.success) return json({ error: "invalid" }, 400);
    const limit = await rateLimit(`e2ee-mls:${user.id}`, PER_ACCOUNT, WINDOW_MS);
    // i18n-ignore: a reason code the client reads, never shown as it is
    if (!limit.ok) return json({ error: "tooMany", retryAfterMs: limit.retryAfterMs }, 429);
    const own = !user.viewingAs;
    return answerMls(user.id, parsed.data, {
        phone: fromPhoneApp(request.headers.get("user-agent")),
        viewingAs: !own,
        sessionId: own ? user.sessionId : undefined,
        client: own ? deviceClient(request.headers) : undefined
    });
}

/**
 * One op, as `userId`, past the session and the rate limit: the route's own
 * answer, and the in-process transport of the members the server runs
 * (`service-device.ts`), which have no session. Every per-account check the
 * route makes still holds - `channelAccess` answers a service account too.
 */
export async function answerMls(
    userId: string,
    body: MlsBody,
    from: SentFrom = { phone: false }
): Promise<Response> {
    // i18n-ignore: a reason code the client reads, never shown as it is
    if (!(await sealedChatServed())) return json({ error: "Not found" }, 404);
    try {
        return await run(userId, body, from);
    } catch (caught) {
        if (
            caught instanceof delivery.MlsDeliveryRefusal ||
            caught instanceof sealed.SealedRefusal ||
            caught instanceof segments.SearchSegmentRefusal
        )
            return json({ error: caught.reason }, 409);
        // A chat rule (an edit past its window, somebody else's message) is an answer the reader is shown, in their language.
        if (
            caught instanceof Error &&
            (caught.name === "ChatAccessError" || caught.name === "ChatRuleError")
        )
            return json(
                { error: "refused", text: await readerText(caught as ChatAccessError) },
                409
            );
        console.error("polaris: an MLS delivery step failed:", caught);
        return json(REFUSED, 400);
    }
}

/** A chat refusal in the reader's language; English where no request names one (a member the server runs). */
async function readerText(refusal: ChatAccessError): Promise<string> {
    const locale = await import("@/lib/i18n/request")
        .then((i18n) => i18n.getLocale())
        .catch(() => null);
    return locale ? refusal.textIn(locale) : refusal.message;
}

/** Where a request came from, as far as a send needs to know: the phone app's own picker is believed about a camera. */
interface SentFrom {
    readonly phone: boolean;
    /** An administrator viewing as the account: nothing of it is signing out. */
    readonly viewingAs?: boolean;
    /** The sign-in session the request came with; absent for the members the server runs. */
    readonly sessionId?: string;
    /** What the request said it was, recorded on the device it registers; absent for the members the server runs. */
    readonly client?: delivery.DeviceClient;
}

async function run(userId: string, body: MlsBody, from: SentFrom): Promise<Response> {
    if (body.op === "register-device") {
        await delivery.registerDevice(
            userId,
            body.device,
            bytes(body.signatureKey),
            body.e2eeVersion,
            body.holdsAccountKey,
            from.sessionId,
            from.client
        );
        return json({
            ok: true,
            heldKeyPackages: await delivery.heldKeyPackages(userId, body.device, body.ciphersuite)
        });
    }
    if (body.op === "publish-key-packages") {
        await delivery.publishKeyPackages(
            userId,
            body.device,
            body.ciphersuite,
            body.keyPackages.map(bytes),
            body.lastResort
        );
        return json({ ok: true });
    }
    if (body.op === "retire-device") {
        await delivery.retireDevice(userId, body.device);
        return json({ ok: true });
    }
    if (body.op === "my-groups") return json(await delivery.memberGroups(userId, body.after));
    // Not marked as leaving for an administrator viewing as the account: that signs nothing out.
    if (body.op === "sign-out-risk")
        return json(await delivery.signOutRisk(userId, body.device, !from.viewingAs));
    if (body.op === "index-segments") {
        const reaches = (channelId: string) =>
            channelAccess({ id: userId }, channelId).then(Boolean);
        if (body.channelId && !(await reaches(body.channelId))) return json(REFUSED, 403);
        const listed = await segments.listIndexSegments(
            userId,
            {
                ...(body.channelId ? { channelId: body.channelId } : {}),
                ...(body.channelId && body.epoch !== undefined
                    ? { epoch: BigInt(body.epoch) }
                    : {}),
                ...(body.before ? { before: new Date(body.before) } : {})
            },
            reaches
        );
        return json({
            segments: listed.segments.map((s) => ({
                ...s,
                epoch: s.epoch.toString(),
                createdAt: s.createdAt.toISOString()
            })),
            next: listed.next?.toISOString() ?? null
        });
    }
    // Every other op is about one conversation the account has to reach.
    if (!(await channelAccess({ id: userId }, body.channelId))) return json(REFUSED, 403);
    switch (body.op) {
        case "claim-key-packages": {
            if (!(await allReach(body.channelId, body.userIds))) return json(REFUSED, 403);
            const claimed = await delivery.claimKeyPackages(body.userIds, body.ciphersuite);
            return json({
                keyPackages: claimed.map((c) => ({
                    address: c.address,
                    keyPackage: text(c.keyPackage)
                }))
            });
        }
        case "account-keys": {
            const distinct = [...new Set(body.userIds)];
            const reach = await Promise.all(
                distinct.map((id) => channelAccess({ id }, body.channelId))
            );
            const keys = await delivery.accountPublicKeys(distinct.filter((_, i) => reach[i]));
            return json({
                accountKeys: keys.map((k) => ({
                    userId: k.userId,
                    akVersion: k.akVersion,
                    signPublicKey: text(k.signPublicKey),
                    hpkePublicKey: text(k.hpkePublicKey)
                }))
            });
        }
        case "recovery-keys":
            // Organization recovery is gone (VULN-0056): an older tab asking gets none to seal to.
            return json({ recoveryKeys: [] });
        case "member-account-keys": {
            // The people in the conversation (the same list @ offers), by id, after the cursor.
            // A keyset page read in the database, not the whole list sliced in memory.
            const page =
                (await conversationAudiencePage(
                    { id: userId },
                    body.channelId,
                    body.after,
                    MEMBER_PAGE
                )) ?? [];
            const keys = await delivery.accountPublicKeys(page);
            return json({
                accountKeys: keys.map((k) => ({
                    userId: k.userId,
                    akVersion: k.akVersion,
                    hpkePublicKey: text(k.hpkePublicKey)
                })),
                next: page.length === MEMBER_PAGE ? page[page.length - 1] : null
            });
        }
        case "legacy-key-gaps": {
            // Only a member who holds a key the server sealed and forgot can pass it on; anybody else learns nothing.
            // A page of such epochs, highest (the migration's) first, sharing one budget of gaps: an epoch the budget
            // cut short is answered again from `next`, by when the caller has sealed to the ones it was given.
            const epochs = await delivery.serverSealedEpochs(
                body.channelId,
                userId,
                body.upTo === undefined ? undefined : BigInt(body.upTo)
            );
            if (!epochs.length) return json({ accountKeys: [], epochs: [], next: null });
            const audience = ((await conversationAudience({ id: userId }, body.channelId)) ?? [])
                .filter((id) => id !== userId)
                .sort();
            const answered: {
                epoch: string;
                accountKeys: { userId: string; hpkePublicKey: string }[];
            }[] = [];
            let budget = delivery.MAX_CLAIM_USERS;
            let next: string | null =
                epochs.length === delivery.GAP_EPOCHS && epochs[epochs.length - 1]! > 0n
                    ? (epochs[epochs.length - 1]! - 1n).toString()
                    : null;
            for (const epoch of epochs) {
                const gaps = await delivery.legacyKeyGaps(body.channelId, epoch, audience, budget);
                if (gaps.length)
                    answered.push({
                        epoch: epoch.toString(),
                        accountKeys: gaps.map((k) => ({
                            userId: k.userId,
                            hpkePublicKey: text(k.hpkePublicKey)
                        }))
                    });
                budget -= gaps.length;
                if (budget <= 0) {
                    next = epoch.toString();
                    break;
                }
            }
            // `accountKeys`: the migrated history's gaps alone, what older callers read.
            const legacy = answered.find((entry) => entry.epoch === LEGACY_EPOCH.toString());
            return json({ accountKeys: legacy?.accountKeys ?? [], epochs: answered, next });
        }
        case "roster":
            return json(
                await rosterOf(
                    userId,
                    body.channelId,
                    body.accounts,
                    body.devices,
                    body.ciphersuite
                )
            );
        case "group": {
            const [group, mode] = await Promise.all([
                delivery.groupState(body.channelId),
                channelEncryptionMode(body.channelId)
            ]);
            const sealedNow =
                mode === "open" ? false : group ? true : await conversationSealed(body.channelId);
            return json({
                // Sealed with no group yet (the migration cut it): a send into it is sealed, also while held.
                // A public channel keeps its group for what it sealed before, but seals nothing new.
                sealed: sealedNow,
                // The join rule's answer (`encryption-policy.ts`): an open channel is labeled and sends in the clear.
                open: mode === "open",
                // Whether a new send is sealed while sealed chat is on: never in a public channel, and a
                // conversation with no group yet only while it fits the cap - one too large stays as it was,
                // never sealed and then frozen (a newcomer past the tree would be left out of the group).
                // In a pilot, a conversation nobody chose is not sealed and does not start to; held keeps the
                // answer it always gave, since nothing new is started there anyway (`create-group` answers held).
                seals:
                    mode === "open"
                        ? false
                        : group
                          ? true
                          : (sealedNow || (await chatE2eeState()) !== "pilot") &&
                            (await fitsCap(body.channelId)),
                group: group && {
                    groupId: text(group.groupId),
                    ciphersuite: group.ciphersuite,
                    epoch: group.epoch.toString(),
                    groupInfo: group.groupInfo ? text(group.groupInfo) : null,
                    // A large group's GroupInfo leaves the tree out: it is kept in this many parts (`ratchet-tree`).
                    treeParts: await delivery.currentTreeParts(body.channelId, group.epoch)
                }
            });
        }
        case "put-tree-part":
            if (!(await ownDevice(userId, body.device))) return json(REFUSED, 403);
            await delivery.putTreePart(
                body.channelId,
                delivery.deviceAddress(userId, body.device),
                BigInt(body.epoch),
                body.part,
                body.parts,
                bytes(body.bytes)
            );
            return json({ ok: true });
        case "ratchet-tree": {
            const part = await delivery.readTreePart(body.channelId, BigInt(body.epoch), body.part);
            // i18n-ignore: a reason code the client reads, never shown as it is
            if (!part) return json({ error: "notFound" }, 404);
            return json({ parts: part.parts, bytes: text(part.bytes) });
        }
        case "create-group":
            // Held (the kill switch): nothing new becomes sealed - only a conversation sealed already gets its group.
            // In a pilot, only a chosen conversation does (`sealingAllowed`).
            if (
                !(await sealingAllowed(body.channelId)) &&
                !(await conversationSealed(body.channelId))
            )
                return json({ error: "held" }, 409);
            // A public channel is not end-to-end encrypted (`encryption-policy.ts`): nobody makes it a group.
            if ((await channelEncryptionMode(body.channelId)) === "open")
                // i18n-ignore: a reason code the client reads, never shown as it is
                return json({ error: "openChannel" }, 409);
            if (!(await fitsCap(body.channelId)))
                // i18n-ignore: a reason code the client reads, never shown as it is
                return json({ error: "sealedGroupFull", cap: SEALED_MEMBER_CAP }, 409);
            await delivery.createGroup(
                body.channelId,
                bytes(body.groupId),
                body.ciphersuite,
                bytes(body.groupInfo)
            );
            // The moment the conversation is sealed: one line in it saying so, for everybody in it.
            await announceSealing(body.channelId, "on", userId);
            return json({ ok: true });
        case "commit": {
            if (!(await ownDevice(userId, body.device))) return json(REFUSED, 403);
            if (
                !(await allReach(
                    body.channelId,
                    body.welcomes.map((w) => accountOf(w.recipient))
                ))
            )
                return json(REFUSED, 403);
            const moved = await delivery.submitCommit(
                body.channelId,
                delivery.deviceAddress(userId, body.device),
                BigInt(body.epoch),
                bytes(body.commit),
                body.welcomes.map((w) => ({ recipient: w.recipient, welcome: bytes(w.welcome) })),
                bytes(body.groupInfo),
                body.treeParts
            );
            return json({ epoch: moved.epoch.toString() });
        }
        case "application":
            if (!(await ownDevice(userId, body.device))) return json(REFUSED, 403);
            await delivery.sendApplication(
                body.channelId,
                delivery.deviceAddress(userId, body.device),
                BigInt(body.epoch),
                bytes(body.payload)
            );
            return json({ ok: true });
        case "events": {
            if (!(await ownDevice(userId, body.device))) return json(REFUSED, 403);
            const events = await delivery.readEvents(
                body.channelId,
                delivery.deviceAddress(userId, body.device),
                BigInt(body.after)
            );
            return json({
                events: events.map((e) => ({
                    seq: e.seq.toString(),
                    epoch: e.epoch.toString(),
                    kind: e.kind,
                    sender: e.sender,
                    payload: text(e.payload)
                }))
            });
        }
        case "put-history-keys": {
            // Only the members' own copies: an `ork:` envelope from an older tab is dropped, never stored.
            const envelopes = body.envelopes.filter((e) => !e.recipient.startsWith(ORK_PREFIX));
            const accounts = envelopes.map((e) => e.recipient);
            if (!(await allReach(body.channelId, accounts))) return json(REFUSED, 403);
            if (!envelopes.length) return json({ ok: true });
            const epoch = BigInt(body.epoch);
            if (!(await historyKeysTaken(userId, body.channelId, epoch, envelopes)))
                // i18n-ignore: a reason code the client reads, never shown as it is
                return json({ error: "historyKeyRefused" }, 409);
            const written = await delivery.putHistoryKeys(
                body.channelId,
                epoch,
                envelopes.map((e) => ({ recipient: e.recipient, envelope: bytes(e.envelope) }))
            );
            // A key somebody lacked reached them: their screens open what was waiting on it now, not at the next reload.
            // The writer's own account too: its other devices may be the ones waiting (BUG-0259).
            const given = [...new Set(accounts)];
            if (written > 0 && given.length)
                publishChatChange({
                    channelId: body.channelId,
                    kind: "keys",
                    actorId: userId,
                    audience: given
                });
            return json({ ok: true });
        }
        case "history-key-gaps": {
            // Only to a member who holds the key: anybody else is answered nothing to seal.
            const audience = (
                (await conversationAudience({ id: userId }, body.channelId)) ?? []
            ).filter((id) => id !== userId);
            const epochs = await delivery.epochKeyGaps(body.channelId, userId, audience);
            return json({
                epochs: epochs.map((entry) => ({
                    epoch: entry.epoch.toString(),
                    accountKeys: entry.accountKeys.map((k) => ({
                        userId: k.userId,
                        hpkePublicKey: text(k.hpkePublicKey)
                    }))
                }))
            });
        }
        case "request-history-keys": {
            // Asked only for epochs the caller has no envelope of: the people in it are told, and their devices
            // seal what they hold (`history-key-gaps` decides who may have it). Says nothing back either way.
            const lacking = await Promise.all(
                body.epochs.map((e) =>
                    delivery
                        .holdsHistoryKey(body.channelId, BigInt(e), userId)
                        .then((held) => !held)
                )
            );
            if (lacking.some(Boolean)) {
                const audience = (
                    (await conversationAudience({ id: userId }, body.channelId)) ?? []
                ).filter((id) => id !== userId);
                if (audience.length)
                    publishChatChange({
                        channelId: body.channelId,
                        kind: "keys",
                        actorId: userId,
                        audience,
                        wanted: true
                    });
            }
            return json({ ok: true });
        }
        case "report-stuck": {
            // Only the caller's own device is reported; the conversation was checked above.
            delivery.noteStuckDevice(
                userId,
                body.device,
                body.channelId,
                body.rows,
                body.holdsAccountKey
            );
            return json({ ok: true });
        }
        case "history-keys": {
            const keys = await delivery.historyKeys(body.channelId, userId, BigInt(body.from));
            return json({
                historyKeys: keys.map((k) => ({
                    epoch: k.epoch.toString(),
                    envelope: text(k.envelope)
                }))
            });
        }
        case "send-sealed": {
            if (body.current) {
                // Sealed without a catch-up: stored only over the group as it stands, with nobody to take
                // out, let in or retire - what the caller's catch-up and `roster` would have found.
                const [current, roster] = await Promise.all([
                    delivery.groupEpoch(body.channelId),
                    rosterOf(
                        userId,
                        body.channelId,
                        body.current.accounts,
                        body.current.devices,
                        body.current.ciphersuite
                    )
                ]);
                if (current === null || current !== BigInt(body.epoch))
                    // i18n-ignore: a reason code the client reads, never shown as it is
                    return json({ error: "staleEpoch" }, 409);
                if (
                    roster.departed.length ||
                    roster.joinable.length ||
                    roster.retired.length ||
                    roster.rekey
                )
                    // i18n-ignore: a reason code the client reads, never shown as it is
                    return json({ error: "rosterChanged" }, 409);
            }
            const id = await sealed.sendSealed(userId, {
                channelId: body.channelId,
                device: body.device,
                clientKey: body.clientKey,
                parentId: body.parentId,
                replyToId: body.replyToId,
                ...(body.uploads ? { uploads: body.uploads } : {}),
                ...(body.viewOnce?.length
                    ? { viewOnce: body.viewOnce, fromPhone: from.phone }
                    : {}),
                ...(body.poll ? { poll: body.poll } : {}),
                ...(body.forum ? { forum: body.forum } : {}),
                epoch: BigInt(body.epoch),
                senderLeaf: body.senderLeaf,
                ciphertext: bytes(body.ciphertext),
                signature: bytes(body.signature)
            });
            return json({ id });
        }
        case "schedule-sealed": {
            const { scheduleSealed } = await import("@/lib/chat/scheduled");
            const id = await scheduleSealed(
                { id: userId },
                {
                    channelId: body.channelId,
                    device: body.device,
                    clientKey: body.clientKey,
                    parentId: body.parentId,
                    replyToId: body.replyToId,
                    ...(body.uploads ? { uploads: body.uploads } : {}),
                    sendAt: body.sendAt,
                    epoch: BigInt(body.epoch),
                    senderLeaf: body.senderLeaf,
                    ciphertext: bytes(body.ciphertext),
                    signature: bytes(body.signature)
                }
            );
            return json({ id });
        }
        case "reseal-scheduled": {
            const { resealScheduled } = await import("@/lib/chat/scheduled");
            await resealScheduled(
                { id: userId },
                {
                    id: body.scheduledId,
                    channelId: body.channelId,
                    device: body.device,
                    epoch: BigInt(body.epoch),
                    senderLeaf: body.senderLeaf,
                    ciphertext: bytes(body.ciphertext),
                    signature: bytes(body.signature)
                }
            );
            return json({ ok: true });
        }
        case "edit-sealed": {
            const editedAt = await sealed.editSealed(userId, {
                channelId: body.channelId,
                device: body.device,
                messageId: body.messageId,
                epoch: BigInt(body.epoch),
                senderLeaf: body.senderLeaf,
                revision: body.revision,
                ciphertext: bytes(body.ciphertext),
                signature: bytes(body.signature)
            });
            return json({ editedAt: editedAt.toISOString() });
        }
        case "claim-index-build": {
            if (!(await ownDevice(userId, body.device))) return json(REFUSED, 403);
            const lease = await segments.claimIndexBuild(
                userId,
                body.device,
                body.channelId,
                BigInt(body.epoch),
                body.seq
            );
            return json({ granted: lease.granted, until: lease.until.toISOString() });
        }
        case "index-stretch":
            return json(
                await segments.indexStretch(
                    userId,
                    body.channelId,
                    BigInt(body.epoch),
                    body.afterId
                )
            );
        case "put-index-segment": {
            if (!(await ownDevice(userId, body.device))) return json(REFUSED, 403);
            await segments.putIndexSegment(userId, {
                channelId: body.channelId,
                device: body.device,
                epoch: BigInt(body.epoch),
                seq: body.seq,
                generation: body.generation,
                base: body.base,
                messages: body.messages,
                lastId: body.lastId,
                nonce: bytes(body.nonce),
                ciphertext: bytes(body.ciphertext),
                signature: bytes(body.signature)
            });
            return json({ ok: true });
        }
        case "index-segment": {
            const found = await segments.readIndexSegment(
                userId,
                body.channelId,
                BigInt(body.epoch),
                body.seq,
                body.generation
            );
            if (!found) return json({ error: "gone" }, 404);
            return json({
                ...found,
                nonce: text(found.nonce),
                ciphertext: text(found.ciphertext),
                signature: text(found.signature),
                ...(found.signatureKey ? { signatureKey: text(found.signatureKey) } : {})
            });
        }
        case "read-sealed": {
            const rows = await sealed.readSealed(userId, body.channelId, body.messageIds);
            return json({ messages: rows.map(sealed.sealedWire) });
        }
    }
}
