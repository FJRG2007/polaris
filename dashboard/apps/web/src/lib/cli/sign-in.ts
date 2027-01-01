/**
 * Signing in the command-line client (`plr login`), from asking to signing out.
 *
 * **The shape is the device-authorization grant** (RFC 8628), the same one the
 * browser extension's connection uses and the one Railway's and GitHub's CLIs
 * use: the CLI opens a request, shows a short code and opens the browser on the
 * approval screen, and somebody already signed in to Polaris says yes there.
 * Nothing the CLI holds is worth anything until then.
 *
 * **What it is handed is an ordinary API key of kind "cli".** Not a new kind of
 * credential: an API key is already scoped, narrowed to what its owner holds at
 * every call, bound by the account's network rules, counted, listed on the API
 * keys screen and revocable there. A second token type would need every one of
 * those again. The kind only labels the row and lets the CLI end its own sign-in.
 *
 * **The token is minted when it is collected**, not when it is approved, so
 * nothing anywhere holds a usable credential for a request nobody came back for;
 * and the row is spent by that collection, so it is handed over exactly once.
 *
 * Server-only.
 */

import { prisma } from "@polaris/db";
import { deviceKeyFor, isDeviceBlocked } from "@/lib/device-sessions/device-key";
import { generateToken, hashToken } from "@polaris/core/tokens";
import { CLI_TOKEN_DAYS, isCliScope, type CliScope } from "./scopes";
import { TV_TOKEN_DAYS } from "@/lib/tv/scopes";
import { WATCH_TOKEN_DAYS } from "@/lib/polar/wrist/token-days";
import { DECK_TOKEN_DAYS, isDeckScope, type DeckScope } from "@/lib/deck/scopes";
import { VSCODE_TOKEN_DAYS, isVsCodeScope, type VsCodeScope } from "@/lib/vscode/scopes";
import { TERMINAL_TOKEN_DAYS, isTerminalScope, type TerminalScope } from "@/lib/terminal/scopes";
import { createApiKey, scopesAvailableTo } from "@polaris/auth";
import { revokeDeviceSession } from "@/lib/device-sessions/sessions";
import { COMPANION_KEY_DESCRIPTION } from "@/lib/device-sessions/kinds";
import { AUTHORIZATION_POLL_MS, AUTHORIZATION_TTL_MS, newUserCode } from "@/lib/device-code";
import { createApiKeySchema, parseStringList, stringifyList } from "@polaris/core";
import { cliOs } from "@/lib/device-sessions/client-os";

/**
 * What is asking. The Stream Deck plugin connects through this same grant: the
 * same short code, the same approval and the same kind of key, with its own
 * closed list of scopes and its own approval screen. A request only ever turns
 * up on the screen of its own kind. Polaris Terminal does the same with its own
 * scopes and screen.
 */
export type SignInKind = "cli" | "streamdeck" | "tv" | "terminal" | "watch" | "vscode";

/** A scope any kind of client may ask for. */
export type SignInScope = CliScope | DeckScope | TerminalScope | VsCodeScope;

/** What the CLI is handed when it asks. */
export interface OpenedCliSignIn {
    readonly userCode: string;
    /** The CLI's own secret, sent back on every poll. Never stored as-is. */
    readonly deviceCode: string;
    readonly expiresAt: Date;
    readonly pollMs: number;
}

/** What a CLI says about itself, and what the request looked like. The second
 *  half is read off the request, never out of its body. */
export interface CliSignInRequest {
    readonly deviceName: string;
    readonly clientVersion: string | null;
    /** The hashed machine id and system version it reported; null from older clients. */
    readonly deviceId?: string | null;
    readonly deviceOsVersion?: string | null;
    readonly scopes: readonly SignInScope[];
    /** "cli" when it does not say, which is every caller from before the deck. */
    readonly kind?: SignInKind;
    readonly requestIp: string | null;
    readonly requestUserAgent: string | null;
    readonly requestHost: string | null;
}

/** A waiting request, as the person deciding on it is shown it. */
export interface PendingCliSignIn {
    readonly userCode: string;
    /** What the CLI called itself - its machine's name. A label, never a decision. */
    readonly device: string;
    readonly clientVersion: string | null;
    /** The system its user-agent names, or "Unknown OS". */
    readonly os: string;
    readonly kind: SignInKind;
    readonly scopes: readonly SignInScope[];
    /** Asked for and not held by the approving account, so left off the key.
     *  Only a terminal's request is approved with any missing. */
    readonly withheld?: readonly SignInScope[];
    readonly requestIp: string | null;
    readonly host: string | null;
    readonly requestedAt: string;
    readonly expiresAt: string;
}

/** Where a request stands, and the credential once it has been approved. */
export type ClaimedCliSignIn =
    | { readonly status: "pending" | "denied" | "expired" }
    | {
          readonly status: "approved";
          /** Handed over exactly once: the row is spent by the time this returns. */
          readonly token: string;
          readonly keyId: string;
          readonly scopes: readonly string[];
          readonly account: { readonly id: string; readonly name: string; readonly email: string };
      };

/** Whether a thrown Prisma error is a unique-constraint violation (P2002) - here,
 *  a short code another opener wrote first. */
function isUniqueViolation(caught: unknown): boolean {
    return (
        typeof caught === "object" &&
        caught !== null &&
        (caught as { code?: string }).code === "P2002"
    );
}

/** The scopes a stored request asked for, with anything that is not a CLI scope
 *  dropped - the column is written only by `openCliSignIn`, but it is read back
 *  as data. */
function storedScopes(raw: string, kind: SignInKind = "cli"): SignInScope[] {
    const list = parseStringList(raw);
    if (kind === "tv" || kind === "watch") return [];
    if (kind === "terminal") return list.filter(isTerminalScope);
    if (kind === "vscode") return list.filter(isVsCodeScope);
    return kind === "streamdeck" ? list.filter(isDeckScope) : list.filter(isCliScope);
}

/**
 * What a key minted for each kind is called and how long it lasts. The name and
 * description are stored with the key and shown on the API keys screen as
 * written, so they are not translated.
 */
const SIGN_IN_KEYS: Record<
    SignInKind,
    { readonly name: string; readonly description: string; readonly days: number }
> = {
    // i18n-ignore the name and description of a key, in the list its owner reads
    cli: { name: "CLI", description: "Signed in with plr login.", days: CLI_TOKEN_DAYS },
    streamdeck: {
        // i18n-ignore the name of a key, in the list its owner reads
        name: "Stream Deck",
        // i18n-ignore stored with the key; the list shows it as written
        description: "Connected from the Stream Deck plugin.",
        days: DECK_TOKEN_DAYS
    },
    // i18n-ignore the name and description of a key, in the list its owner reads
    tv: { name: "TV", description: "Connected from Polaris TV.", days: TV_TOKEN_DAYS },
    watch: {
        // i18n-ignore the name of a key, in the list its owner reads
        name: "Watch",
        // i18n-ignore stored with the key; the list shows it as written
        description: "Connected from Polaris on a watch.",
        days: WATCH_TOKEN_DAYS
    },
    terminal: {
        // i18n-ignore the name of a key, in the list its owner reads
        name: "Terminal",
        // i18n-ignore stored with the key; the list shows it as written
        description: "Signed in from Polaris Terminal.",
        days: TERMINAL_TOKEN_DAYS
    },
    vscode: {
        // i18n-ignore the name of a key, in the list its owner reads
        name: "VS Code",
        // i18n-ignore stored with the key; the list shows it as written
        description: "Signed in from Polaris for VS Code.",
        days: VSCODE_TOKEN_DAYS
    }
};

/** The kind a stored row names. A row from before the column read as "cli". */
function storedKind(raw: unknown): SignInKind {
    return raw === "streamdeck" || raw === "tv" || raw === "terminal" || raw === "watch" || raw === "vscode"
        ? raw
        : "cli";
}

/**
 * Open a request.
 *
 * Unauthenticated by nature, so the caller rate-limits it. Null when every code
 * it drew was taken, which is a refusal the caller passes on.
 */
export async function openCliSignIn(
    input: CliSignInRequest,
    random: (size: number) => Uint8Array,
    now = new Date()
): Promise<OpenedCliSignIn | null> {
    // Requests nobody came back for are dead weight the moment they expire.
    await prisma.cliAuthorization.deleteMany({ where: { expiresAt: { lt: now } } });

    const expiresAt = new Date(now.getTime() + AUTHORIZATION_TTL_MS);
    const deviceCode = `${generateToken()}${generateToken()}`;

    for (let attempt = 0; attempt < 5; attempt += 1) {
        const userCode = newUserCode(random);
        try {
            await prisma.cliAuthorization.create({
                data: {
                    codeHash: hashToken(deviceCode),
                    userCode,
                    status: "pending",
                    deviceName: input.deviceName,
                    clientVersion: input.clientVersion,
                    deviceId: input.deviceId ?? null,
                    deviceOsVersion: input.deviceOsVersion ?? null,
                    scopes: stringifyList([...input.scopes]),
                    kind: input.kind ?? "cli",
                    requestIp: input.requestIp,
                    requestUserAgent: input.requestUserAgent,
                    requestHost: input.requestHost,
                    expiresAt
                }
            });
            return { userCode, deviceCode, expiresAt, pollMs: AUTHORIZATION_POLL_MS };
        } catch (caught) {
            if (!isUniqueViolation(caught)) throw caught;
        }
    }
    return null;
}

/** The request behind a code, or null for anything that cannot be answered -
 *  unknown, expired and already answered are one answer, because the code is
 *  short enough to guess at. */
export async function describeCliSignIn(
    userCode: string,
    now = new Date(),
    kind: SignInKind = "cli"
): Promise<PendingCliSignIn | null> {
    const row = await prisma.cliAuthorization.findUnique({ where: { userCode } });
    if (!row || row.status !== "pending" || row.expiresAt <= now) return null;
    // A deck's code typed on the CLI's screen, or the other way round, is the
    // same "nothing waiting" as a code that was never issued.
    if (storedKind(row.kind) !== kind) return null;
    return {
        userCode: row.userCode,
        device: row.deviceName,
        clientVersion: row.clientVersion,
        os: cliOs(row.requestUserAgent),
        kind,
        scopes: storedScopes(row.scopes, kind),
        requestIp: row.requestIp,
        host: row.requestHost,
        requestedAt: row.createdAt.toISOString(),
        expiresAt: row.expiresAt.toISOString()
    };
}

/** Let it in, or turn it away. False when there was nothing waiting under the
 *  code any more - answered, expired or never there. */
export async function answerCliSignIn(input: {
    readonly userId: string;
    readonly userCode: string;
    readonly approve: boolean;
    readonly kind?: SignInKind;
}): Promise<boolean> {
    const answered = await prisma.cliAuthorization.updateMany({
        where: {
            userCode: input.userCode,
            status: "pending",
            expiresAt: { gt: new Date() },
            kind: input.kind ?? "cli"
        },
        data: { status: input.approve ? "approved" : "denied", userId: input.userId }
    });
    return answered.count > 0;
}

/**
 * Collect an approval and become a credential.
 *
 * The scopes are narrowed here, to what the account holds now: the request was
 * the CLI's to word, the approval was for this account, and a key never carries
 * more than its owner. Nothing left after that is a refusal rather than a key
 * that can do nothing, except for a TV or a terminal, whose key still says which
 * account it is linked to.
 */
export async function claimCliSignIn(
    deviceCode: string,
    now = new Date()
): Promise<ClaimedCliSignIn> {
    const row = await prisma.cliAuthorization.findUnique({
        where: { codeHash: hashToken(deviceCode) }
    });
    if (!row) return { status: "expired" };
    if (row.expiresAt <= now) {
        await prisma.cliAuthorization.deleteMany({ where: { id: row.id } });
        return { status: "expired" };
    }
    if (row.status === "denied") {
        await prisma.cliAuthorization.deleteMany({ where: { id: row.id } });
        return { status: "denied" };
    }
    if (row.status !== "approved" || !row.userId) return { status: "pending" };

    // Spent before anything is minted: two polls racing on one approval must not
    // both walk away with a key. Whoever deletes the row is the one collector.
    const spent = await prisma.cliAuthorization.deleteMany({
        where: { id: row.id, status: "approved" }
    });
    if (spent.count === 0) return { status: "expired" };

    const account = await prisma.user.findUnique({
        where: { id: row.userId },
        select: {
            id: true,
            name: true,
            email: true,
            bannedAt: true,
            disabledAt: true,
            isAdmin: true
        }
    });
    if (!account || account.bannedAt || account.disabledAt) return { status: "denied" };
    // A device its owner blocked is refused here, after the approval: the code
    // was answered, but the key is never minted.
    const deviceKey = deviceKeyFor(account.id, row.deviceId);
    if (await isDeviceBlocked(account.id, deviceKey)) return { status: "denied" };

    const held = new Set<string>(await scopesAvailableTo(account.id, account.isAdmin));
    const kind = storedKind(row.kind);
    // Companion signs in through the deck's flow; its user-agent is the one
    // thing that tells the two apart, and the sessions screen names it from this.
    const companion =
        kind === "streamdeck" && /^polaris-companion\//.test(row.requestUserAgent ?? "");
    const scopes = storedScopes(row.scopes, kind).filter((scope) => held.has(scope));
    // A TV's key carries no scope at all: it reaches /api/tv and nothing else. A
    // terminal's may carry none too: it is then only linked to the account.
    if (scopes.length === 0 && kind !== "tv" && kind !== "terminal" && kind !== "watch")
        return { status: "denied" };

    // The schema supplies every default a key needs; the scopes are then put
    // back to exactly the ones the approval screen listed. The schema would
    // widen them with what each one implies (deploy.manage implies the game
    // server scopes), and a key must not carry anything the person saying yes
    // was not shown.
    const label = SIGN_IN_KEYS[kind];
    const input = {
        ...createApiKeySchema.parse({
            name: `${companion ? "Companion" : label.name} - ${row.deviceName}`.slice(0, 60),
            description: companion ? COMPANION_KEY_DESCRIPTION : label.description,
            environment: kind === "cli" ? "development" : "production",
            // Only to pass the form's own rule; the line after this puts back the real list.
            scopes: scopes.length === 0 ? ["deploy.read"] : scopes,
            expiresInDays: label.days
        }),
        scopes
    };
    const created = await createApiKey(account.id, input, {
        // The column holds any kind; the package's list of them does not name the watch's.
        kind,
        // What the sessions screen shows for this sign-in.
        client: {
            name: row.deviceName,
            os: cliOs(row.requestUserAgent),
            version: row.clientVersion,
            ip: row.requestIp,
            deviceKey,
            osVersion: row.deviceOsVersion ?? null,
            host: row.requestHost
        }
    });
    // A watch moves between Wi-Fi and its phone all day, so the account's address
    // rule does not sign it out; its owner can still pin it under Sessions.
    if (kind === "watch")
        await prisma.apiKey.update({ where: { id: created.id }, data: { pinToAddress: false } });
    return {
        status: "approved",
        token: created.secret,
        keyId: created.id,
        scopes,
        account: { id: account.id, name: account.name ?? "", email: account.email }
    };
}

/**
 * End the sign-in a CLI is presenting, which is what `plr logout` asks for.
 *
 * Only a key of the asking client's own kind ("cli" unless Polaris Terminal
 * or the editor signs itself out): a key made on the API keys screen and handed to the CLI
 * through `POLARIS_TOKEN` is very likely wired into something else as well, and
 * logging out of a terminal must not break a deploy pipeline.
 */
export async function endCliSignIn(
    principal: {
        readonly keyId: string;
        readonly userId: string;
        readonly kind: string;
    },
    kind: "cli" | "terminal" | "vscode" = "cli"
): Promise<boolean> {
    if (principal.kind !== kind) return false;
    return revokeDeviceSession(principal.userId, principal.keyId);
}

/**
 * A watch request already approved, for a signed-in person's phone to hand to
 * the watch beside it: the watch claims it like any other, and gets a key of
 * its own. Nothing of the phone's session goes with it.
 */
export async function approvedWatchSignIn(
    userId: string,
    deviceName: string,
    request: { readonly ip: string | null; readonly host: string | null; readonly userAgent: string | null },
    random: (size: number) => Uint8Array
): Promise<string | null> {
    const opened = await openCliSignIn(
        {
            deviceName,
            clientVersion: null,
            scopes: [],
            kind: "watch",
            requestIp: request.ip,
            requestUserAgent: request.userAgent,
            requestHost: request.host
        },
        random
    );
    if (!opened) return null;
    const answered = await answerCliSignIn({ userId, userCode: opened.userCode, approve: true, kind: "watch" });
    return answered ? opened.deviceCode : null;
}
