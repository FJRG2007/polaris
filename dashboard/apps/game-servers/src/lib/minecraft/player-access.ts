/**
 * The player list a game server is actually closed by: a username, and the
 * address that username may arrive from.
 *
 * The game gives half of this and no more. Java's whitelist knows usernames and
 * nothing about where they connect from, Bedrock's allow list wants an XUID that
 * does not exist until a player has already been in, and neither has any notion of
 * an account being tied to a line. So Polaris keeps the pairs and enforces the
 * address half itself, on the join - the first moment a player has an address at
 * all. A player whose name is not listed, or who arrives from somewhere their name
 * is not registered to, is kicked with the reason said plainly rather than left
 * staring at a generic refusal.
 *
 * Enforcement is therefore after the connection rather than before it, and it is
 * worth being honest about what that buys: a stolen account gets as far as the
 * login screen and no further, and a server whose address leaked is not open to
 * whoever found it. What it is not is a network-level block - the port is still
 * open, and the firewall's own blocklist is what closes that (see
 * `applyFirewallBans`).
 *
 * Bedrock prints no address in its log, so there the username half is enforced and
 * the address half is reported as unavailable rather than silently ignored.
 *
 * A player can also be tied to a Polaris account (`GamePlayerLink`) instead of a
 * typed address: their allowed addresses are kept in step with that account's
 * sign-ins (`signInAddresses`) rather than written down once, and they are kicked
 * with `LINKED_REFUSAL` when the account is signed in nowhere they are connecting
 * from - even with the address half switched off for this server, since a linked
 * name is a promise about who is playing, not only where from.
 */

import { GAME_ALERTS, tellGameOwner } from "../games-alerts";
import { ownerWords } from "../owner-words";
import { gameMessage } from "../game-message";
import { prisma } from "@polaris/db";
import { noteReachedFrom } from "./reach";
import {
    playerOfEntry,
    parseJoinAddresses,
    parseProperties,
    parseWhitelistRefusal,
    saysNoSuchPlayer
} from "./parse";
import { mojangKnowsName } from "./skin-service";
import { readContainerFile, readContainerFileState, writeContainerFile } from "../container-files";
import {
    isReadableRoster,
    asSeenSpelling,
    asSeenSpellings,
    withOfflineIdentities,
    withOfflineNames,
    withoutInventedIdentities,
    withoutName
} from "./offline-identity";
import {
    editionOf,
    getServerPlayers,
    readPlayerLog,
    runServerCommand,
    withServerContainer,
    type MinecraftEdition,
    type ServerContainer
} from "./service";
import { signInAddresses } from "../game-sign-in-addresses";
import { tellLinkedPlayer, type PlayerToldIn } from "./player-notice";
import {
    ANY_ADDRESS,
    accessRefusal,
    arrivalAddress,
    isAddressRule,
    isPlayerName,
    missingWhitelistNames,
    parseWhitelistNames,
    type PlayerAccess
} from "./access";
import { host } from "@polaris/app-host";
import { playerAddressesShared } from "../player-address-setting";
import { addressRef, addressRefKey, isAddressRef, resolveAddressRef } from "./address-refs";

const { patchInstallConfig, readInstallConfig } = host.appsInstallConfig;
const { requireUser } = host.session;
const { countryForAddress } = host.geoip;

/** What a session-followed address reads as to somebody not allowed to see it. */
export const HIDDEN_SIGN_IN_ADDRESS = gameMessage("games", "lib.hiddenSignIn");

/**
 * Whether the person asking may see where other accounts sign in from. An
 * administrator always may; anybody else only while the instance shares it. A
 * caller that cannot be identified is shown nothing. `viewer` is for a caller
 * with no browser session behind it - an assistant acting for somebody - and
 * is the person it acts for.
 */
export async function viewerSeesSignInAddresses(viewer?: {
    readonly isAdmin: boolean;
}): Promise<boolean> {
    try {
        const user = viewer ?? (await requireUser());
        if (user.isAdmin) return true;
    } catch {
        return false;
    }
    return playerAddressesShared();
}

/**
 * The list as the person asking may see it. Unless they may see addresses,
 * every address on it is replaced with an opaque reference (`address-refs.ts`):
 *
 * - An address the server observed - copied from a linked account's sign-ins,
 *   or one a refused player arrived from - reads as the reference of the
 *   address on this server, so two players on one line read as one.
 * - An address somebody typed reads as a reference of its own row, never of the
 *   address. Otherwise typing a guess and comparing it with what is listed
 *   would tell a manager where a player connects from.
 *
 * The country of a reference stays on (`countries`) for an address a person
 * typed or one a refused player arrived from, as an anonymous visitor's does in
 * a link's access log. Never for a player linked to an account: that account
 * is named, and where it is from is its own.
 *
 * Enforcement never goes through here - it reads the rows themselves.
 */
export async function forViewer(
    view: PlayerAccessView,
    viewer: { readonly isAdmin: boolean } | undefined,
    installedAppId: string
): Promise<PlayerAccessView> {
    if (await viewerSeesSignInAddresses(viewer)) return view;
    const key = await addressRefKey();
    const countries: Record<string, string> = {};
    // A refused join from a line a linked account signs in from shares that
    // sign-in's reference, so it carries no country either; nor does an address
    // typed for a linked player, which is that account's too.
    const linked = new Set(view.links.map((link) => link.username.toLowerCase()));
    const signIns = new Set(
        view.rules
            .filter((rule) => rule.source === "session")
            .map((rule) => ruleReference(key, installedAppId, rule))
    );
    const located = async (ref: string, address: string): Promise<string> => {
        if (signIns.has(ref)) return ref;
        const country = await countryForAddress(address);
        if (country) countries[ref] = country;
        return ref;
    };
    const rules = await Promise.all(
        view.rules.map(async (rule) => {
            const ref = ruleReference(key, installedAppId, rule);
            const address =
                rule.source === "manual" &&
                ref !== rule.address &&
                !linked.has(rule.username.toLowerCase())
                    ? await located(ref, rule.address)
                    : ref;
            return { ...rule, address };
        })
    );
    const refusals = await Promise.all(
        view.refusals.map(async (refusal) =>
            refusal.address
                ? {
                      ...refusal,
                      address: await located(
                          addressRef(key, installedAppId, refusal.address),
                          refusal.address
                      )
                  }
                : refusal
        )
    );
    return { ...view, rules, refusals, countries };
}

/** What a rule's address reads as to somebody not allowed to see it. */
function ruleReference(
    key: string,
    installedAppId: string,
    rule: Pick<PlayerAccessRule, "id" | "address" | "source">
): string {
    if (rule.address === ANY_ADDRESS) return rule.address;
    return rule.source === "session"
        ? addressRef(key, installedAppId, rule.address)
        : addressRef(key, installedAppId, `rule:${rule.id}`);
}

/**
 * The address an action was sent, with a reference turned back into the
 * address it stands for on this server. Only what the server already lists -
 * its rules and the places refused players arrived from - can be reached this
 * way; a reference to anything else is refused. A literal address is returned
 * as typed: whoever typed it already knows it.
 */
export async function resolveAddressInput(
    ownerId: string,
    installedAppId: string,
    value: string
): Promise<string> {
    if (!isAddressRef(value)) return value;
    const view = await listPlayerAccess(ownerId, installedAppId);
    const key = await addressRefKey();
    for (const rule of view.rules) {
        if (ruleReference(key, installedAppId, rule) === value) return rule.address;
    }
    const observed = view.refusals.flatMap((refusal) => (refusal.address ? [refusal.address] : []));
    const found = resolveAddressRef(key, installedAppId, value, observed);
    if (!found) throw new Error(gameMessage("games", "lib.addressRefUnknown"));
    return found;
}

export interface PlayerAccessRule extends PlayerAccess {
    readonly id: string;
    readonly note: string | null;
    readonly createdAt: string;
    /** "session" for an address Polaris keeps in step with the sign-ins of the
     *  account this player is linked to; "manual" for one somebody typed. */
    readonly source: "manual" | "session";
}

/** A player whose addresses follow a Polaris account's sign-ins. */
export interface PlayerLinkView {
    readonly username: string;
    readonly userId: string;
    /** What Polaris calls that account. */
    readonly name: string;
    /** The account's handle, which opens its profile; null when it has none. */
    readonly profile: string | null;
    /** Whether their addresses are the account's sign-ins, or the ones typed for
     *  them - see `linkPlayerAccount`. */
    readonly followSignIns: boolean;
}

/** What a linked player is told when they are not signed in from where they are. */
export const LINKED_REFUSAL =
    "Sign in to Polaris from the network you are playing on, then join again.";

/**
 * Somebody this server turned away, kept so the owner can see it happened.
 *
 * A refusal is the one thing here that happens to a person who is not looking at
 * Polaris: they are in the game, they are thrown out, and they read a sentence
 * that tells them to go and ask somebody. Without this the somebody has no way to
 * know - which makes a rotating home address, which is most of them, a server
 * that quietly ejects its own regulars.
 */
export interface PlayerRefusal {
    readonly player: string;
    /** Where they were coming from, when the log or the mod carried it. */
    readonly address: string | null;
    /** What they were told. */
    readonly why: string;
    /** The latest time. */
    readonly at: string;
    /** How many times it happened: the same player refused from the same place
     *  for the same reason is one row, counted, rather than one row a pass. */
    readonly count: number;
}

/** Where the last few live on the install, beside the rest of its settings. */
export const REFUSALS_KEY = "playerRefusals";

/** How many to keep. Enough to see a pattern over an evening, few enough that
 *  the config stays a config. */
const REFUSALS_KEPT = 12;

/** The same person refused from the same place again inside this window is the
 *  same event: a client retries by itself, and three rows for one arrival is
 *  noise where the point is to be read. */
const REFUSAL_WINDOW_MS = 10 * 60 * 1000;

/** Whether two refusals are the same thing happening again. */
type RefusalKey = Omit<PlayerRefusal, "at" | "count">;

function sameRefusal(one: RefusalKey, other: RefusalKey): boolean {
    return (
        one.player.toLowerCase() === other.player.toLowerCase() &&
        one.address === other.address &&
        one.why === other.why
    );
}

/**
 * The refusals kept, newest first, one row per repeated refusal. Read the same
 * way from lists written before rows were counted: their repeats fold into the
 * newest, and a "player" that is no name at all - the rank symbol `✦` a team
 * prefix put where the name was before `list` was read through it - is dropped.
 */
export function readRefusals(config: Record<string, unknown>): PlayerRefusal[] {
    const raw = config[REFUSALS_KEY];
    if (!Array.isArray(raw)) return [];
    const folded: PlayerRefusal[] = [];
    for (const entry of raw) {
        if (typeof entry !== "object" || entry === null) continue;
        const row = entry as Record<string, unknown>;
        if (typeof row.player !== "string" || typeof row.at !== "string") continue;
        if (playerOfEntry(row.player) === null) continue;
        const one: PlayerRefusal = {
            player: row.player,
            address: typeof row.address === "string" ? row.address : null,
            why: typeof row.why === "string" ? row.why : "",
            at: row.at,
            count:
                typeof row.count === "number" && Number.isInteger(row.count) && row.count > 0
                    ? row.count
                    : 1
        };
        const index = folded.findIndex((held) => sameRefusal(held, one));
        const held = folded[index];
        if (!held) {
            folded.push(one);
            continue;
        }
        folded[index] = {
            ...held,
            at: Date.parse(one.at) > Date.parse(held.at) ? one.at : held.at,
            count: held.count + one.count
        };
    }
    return folded;
}

/** Write one down, newest first, without repeating the retry of one arrival. */
export async function noteRefusal(
    installedAppId: string,
    refusal: Omit<PlayerRefusal, "at" | "count">,
    now: Date = new Date()
): Promise<void> {
    const row = await prisma.installedApp
        .findUnique({ where: { id: installedAppId }, select: { config: true } })
        .catch(() => null);
    const held = readRefusals(readInstallConfig(row?.config));
    const kept = withRefusal(held, refusal, now);
    if (kept === held) return;
    await patchInstallConfig(installedAppId, { [REFUSALS_KEY]: kept }).catch(() => undefined);
    // Only somebody the list does not hold yet: the same player trying again,
    // from the same place or another, is the same request.
    const name = refusal.player.toLowerCase();
    if (!held.some((one) => one.player.toLowerCase() === name))
        await tellAccessRequest(installedAppId, refusal.player).catch(() => undefined);
}

/** Tell the server's owner somebody was turned away and is waiting to be let in. */
async function tellAccessRequest(installedAppId: string, player: string): Promise<void> {
    const install = await prisma.installedApp.findUnique({
        where: { id: installedAppId },
        select: { ownerId: true, name: true }
    });
    if (!install) return;
    const t = await ownerWords(install.ownerId, "games");
    await tellGameOwner({
        userId: install.ownerId,
        event: GAME_ALERTS.accessRequest,
        title: t("notify.accessRequestTitle", { player, server: install.name }),
        body: t("notify.accessRequestBody"),
        href: `/game-servers/${installedAppId}/players`,
        actionRequired: true
    });
}

/**
 * The list with one more refusal: a retry inside the window is the same arrival
 * and changes nothing (the same list back); the same refusal later moves its row
 * to the top and counts it; anything else is a new row. Pure, for the tests.
 */
export function withRefusal(
    held: readonly PlayerRefusal[],
    refusal: Omit<PlayerRefusal, "at" | "count">,
    now: Date
): readonly PlayerRefusal[] {
    const same = held.find((one) => sameRefusal(one, refusal));
    if (same && now.getTime() - Date.parse(same.at) < REFUSAL_WINDOW_MS) return held;
    const next: PlayerRefusal = {
        ...refusal,
        at: now.toISOString(),
        count: (same?.count ?? 0) + 1
    };
    return [next, ...held.filter((one) => one !== same)].slice(0, REFUSALS_KEPT);
}

/** Take off the list every refusal `drop` picks. Nothing is written when none is. */
async function dropRefusals(
    installedAppId: string,
    drop: (one: PlayerRefusal) => boolean
): Promise<void> {
    const row = await prisma.installedApp.findUnique({
        where: { id: installedAppId },
        select: { config: true }
    });
    const held = readRefusals(readInstallConfig(row?.config));
    const kept = held.filter((one) => !drop(one));
    if (kept.length === held.length) return;
    await patchInstallConfig(installedAppId, { [REFUSALS_KEY]: kept });
}

/**
 * The owner done with refusals, each named by who and when. Read, or dealt with
 * somewhere else, a refusal left on the screen is a warning about nothing; one
 * that arrived after the screen was drawn has not been read, so it stays.
 */
export async function dismissRefusals(
    ownerId: string,
    installedAppId: string,
    which: readonly { player: string; at: string }[]
): Promise<void> {
    await resolve(ownerId, installedAppId);
    await dropRefusals(installedAppId, (one) =>
        which.some(
            (seen) => one.player.toLowerCase() === seen.player.toLowerCase() && one.at === seen.at
        )
    );
}

export interface PlayerAccessView {
    readonly rules: readonly PlayerAccessRule[];
    /** The last few people this server turned away. */
    readonly refusals: readonly PlayerRefusal[];
    /** Players tied to a Polaris account. */
    readonly links: readonly PlayerLinkView[];
    /** Whether the address half is enforced. Usernames always are. Linked
     *  players are held to their sign-ins either way. */
    readonly bindAddresses: boolean;
    /** False on Bedrock, whose log carries no address to check against. */
    readonly addressesAvailable: boolean;
    readonly edition: MinecraftEdition;
    /** The country of each reference that may carry one, by reference - see
     *  `forViewer`. Absent when the addresses themselves are shown. */
    readonly countries?: Readonly<Record<string, string>>;
}

interface AccessInstall {
    readonly id: string;
    readonly applicationId: string | null;
    readonly edition: MinecraftEdition;
    readonly bindAddresses: boolean;
    readonly refusals: readonly PlayerRefusal[];
}

/** The install, asserting the caller owns it, with the access flag off its config. */
async function resolve(ownerId: string, installedAppId: string): Promise<AccessInstall> {
    const row = await prisma.installedApp.findFirst({
        where: { id: installedAppId, ownerId, status: { not: "removed" } },
        select: { id: true, applicationId: true, catalogId: true, config: true }
    });
    if (!row) throw new Error(gameMessage("games", "lib.appNotFound"));
    const config = readInstallConfig(row.config);
    return {
        id: row.id,
        applicationId: row.applicationId,
        edition: editionOf(row.catalogId),
        // Absent means on: a server created before this existed is closed too, and
        // a config that cannot be read is never a reason to stop enforcing.
        bindAddresses: config.bindAddresses !== false,
        refusals: readRefusals(config)
    };
}

/** Who may connect to this server. */
export async function listPlayerAccess(
    ownerId: string,
    installedAppId: string
): Promise<PlayerAccessView> {
    const install = await resolve(ownerId, installedAppId);
    const [rows, links] = await Promise.all([
        prisma.gamePlayerAccess.findMany({
            where: { installedAppId },
            orderBy: { createdAt: "asc" }
        }),
        linkedPlayers(installedAppId)
    ]);
    const people = links.length
        ? await prisma.user.findMany({
              where: { id: { in: links.map((link) => link.userId) } },
              select: { id: true, name: true, username: true }
          })
        : [];
    const names = new Map(
        people.map((person) => [person.id, person.name || person.username || ""])
    );
    const handles = new Map(
        people.flatMap((person) =>
            person.username?.trim() ? [[person.id, person.username.trim()] as const] : []
        )
    );
    return {
        refusals: install.refusals,
        rules: rows.map((row) => ({
            id: row.id,
            username: row.username,
            address: row.address,
            note: row.note,
            createdAt: row.createdAt.toISOString(),
            source: row.source === "session" ? "session" : "manual"
        })),
        links: links.map((link) => ({
            username: link.player,
            userId: link.userId,
            name: names.get(link.userId) || gameMessage("games", "lib.aPolarisAccount"),
            profile: handles.get(link.userId) ?? null,
            followSignIns: follows(link)
        })),
        bindAddresses: install.bindAddresses,
        addressesAvailable: install.edition === "java",
        edition: install.edition
    };
}

/** Where the image keeps the server's own files. */
const DATA_DIR = "/data";
const WHITELIST_FILE = `${DATA_DIR}/whitelist.json`;
const OPS_FILE = `${DATA_DIR}/ops.json`;
const BANS_FILE = `${DATA_DIR}/banned-players.json`;
const PROPERTIES_FILE = `${DATA_DIR}/server.properties`;

/**
 * A roster file the server keys by an identity rather than by a name.
 *
 * All three are the same file format and carry the same defect on a server that
 * invents identities, but they fail in opposite directions, and the ban list is
 * the one that matters most: a whitelist entry nothing matches keeps a welcome
 * player out, where a ban entry nothing matches lets a banned one back in.
 */
export type RosterFile = "whitelist" | "ops" | "bans";

const ROSTER_PATHS: Readonly<Record<RosterFile, string>> = {
    whitelist: WHITELIST_FILE,
    ops: OPS_FILE,
    bans: BANS_FILE
};

/**
 * One of those files as it stands, or null when Polaris could not see it.
 *
 * Everything below rewrites these files whole, which makes "empty" and "could not
 * be read" a whole roster apart - and both of them arrive as nothing. A file that
 * is genuinely absent is an empty list, because a server nobody has whitelisted
 * has no whitelist.json. A read that failed for any other reason, and a file that
 * came back as something other than a roster, are a list that is still in there:
 * the game rewrites these while it runs, so a read can land between its own
 * writes, and a write built on that would take away every name Polaris did not
 * put there.
 */
async function readRoster(server: ServerContainer, path: string): Promise<string | null> {
    const read = await readContainerFileState(server, path);
    if (read.state !== "read") return read.state === "missing" ? "" : null;
    return isReadableRoster(read.content) ? read.content : null;
}

/** Said when the list could not be read, so nothing was written over it. */
const ROSTER_UNREAD = gameMessage("games", "lib.playerListUnread");

/** Said when the file is right and the running server has not been told. */
const RELOAD_UNREAD = gameMessage("games", "lib.listNotReloaded");

/** Write a roster file, refusing in terms of the list rather than the shell's.
 *  What the container printed is a command's complaint about a path; the person
 *  reading this asked whether a player is on the server's list. */
async function writeRoster(server: ServerContainer, path: string, content: string): Promise<void> {
    try {
        await writeContainerFile(server, path, content);
    } catch {
        throw new Error(gameMessage("games", "lib.playerListUnwritten"));
    }
}

/**
 * Have the running server read whitelist.json again, and say whether it did.
 *
 * The file is the durable half and it is already written by the time this runs. A
 * server that is not answering yet - one that is up and still generating its
 * world - has lost nothing by not reloading, so a reload that did not happen must
 * not be reported as a grant that did not happen either: that is the operator
 * being told to add a player the file already lists.
 */
async function reloadWhitelist(server: ServerContainer): Promise<boolean> {
    return server.say(["whitelist", "reload"]).then(
        () => true,
        () => false
    );
}

/**
 * The server answered and said no.
 *
 * Told apart from a server that did not answer at all, because the two deserve
 * opposite treatment: a refusal is news the operator has to see, and silence is
 * the ordinary case of a server that is stopped or still booting, which the
 * enforcement pass settles by itself later.
 */
class WhitelistRefused extends Error {}

/**
 * Whether this server invents its players' identities instead of asking Mojang.
 *
 * A file that cannot be read counts as authenticating, because that is the
 * game's own default and the command path is the right one for it. The mistake
 * that direction is a grant that has to be retried; the other direction would
 * rewrite a correct roster with identities the login will never compute.
 */
async function inventsIdentities(server: ServerContainer): Promise<boolean> {
    // Bedrock is not this. It keeps an allow list keyed by a number Microsoft
    // issues, in a different file, and none of the reasoning below applies to it -
    // so every path that would write a Java roster file stops here.
    if (server.edition !== "java") return false;
    const properties = await readContainerFile(server, PROPERTIES_FILE);
    if (properties === null) return false;
    return parseProperties(properties)["online-mode"] === "false";
}

/**
 * How this server has spelled the players it has seen.
 *
 * `GamePlayerSession.name` is written as the server reported it, which on a
 * server that invents identities is the only spelling that can ever get in - the
 * identity is a hash of it. Distinct and capped: this is read to correct a name
 * somebody typed, and one server's cast of players is tens of names, not a table
 * scan.
 */
async function spellingsSeen(installedAppId: string): Promise<string[]> {
    const rows = await prisma.gamePlayerSession.findMany({
        where: { installedAppId },
        select: { name: true },
        distinct: ["name"],
        orderBy: { joinedAt: "desc" },
        take: 200
    });
    return rows.map((row) => row.name);
}

/** Waits before asking the game again when its own Mojang lookup came back empty. */
const LOOKUP_RETRY_MS = [1_500, 4_000];

/**
 * `whitelist add` on a server that asks Mojang. The game answers "That player
 * does not exist" both for a name Mojang does not know and for a lookup that
 * timed out, so that answer is checked with Mojang here: a real name is asked
 * for again, and only a name Mojang denies is called unknown. Without this, a
 * slow moment at Mojang told the operator to check the spelling of a name that
 * was right, and to turn authentication off.
 */
export async function addThroughGame(server: ServerContainer, name: string): Promise<void> {
    let answer = await server.say(["whitelist", "add", name]);
    if (!saysNoSuchPlayer(answer)) {
        const refusal = parseWhitelistRefusal(answer);
        if (refusal !== null) throw new WhitelistRefused(refusal);
        return;
    }
    const known = await mojangKnowsName(name);
    if (known === "no") throw new WhitelistRefused(gameMessage("games", "lib.unknownName"));
    for (const wait of known === "yes" ? LOOKUP_RETRY_MS : []) {
        await new Promise((resolve) => setTimeout(resolve, wait));
        answer = await server.say(["whitelist", "add", name]);
        if (!saysNoSuchPlayer(answer)) {
            const refusal = parseWhitelistRefusal(answer);
            if (refusal !== null) throw new WhitelistRefused(refusal);
            return;
        }
    }
    throw new WhitelistRefused(gameMessage("games", "lib.mojangSlow"));
}

/**
 * Put names on the game's own whitelist, in a way it will still honor after a
 * restart.
 *
 * On a server with authentication off this does not ask the game to add anybody.
 * `whitelist add` resolves the name the only way it knows - the user cache, then
 * Mojang - and writes whichever identity that returned, which is not the one an
 * unauthenticated login computes. The entry then names the player, lists them on
 * every screen, and matches nobody. So the file is written here instead, from the
 * identity the server itself will compute, and the server is told to read it
 * again - which is what makes the player able to join without a restart.
 */
async function putOnWhitelist(server: ServerContainer, names: readonly string[]): Promise<string> {
    if (names.length === 0) return "";
    const added = gameMessage("games", "lib.whitelistAdded", { names: names.join(", ") });
    if (!(await inventsIdentities(server))) {
        for (const name of names) await addThroughGame(server, name);
        return added;
    }
    const current = await readRoster(server, WHITELIST_FILE);
    // Not a refusal: the game was never asked. A refusal is the server saying no
    // to a player, and this is Polaris declining to write from what it read.
    if (current === null) throw new Error(ROSTER_UNREAD);
    const written = withOfflineNames(current, names);
    if (written !== null) await writeRoster(server, WHITELIST_FILE, written);
    return (await reloadWhitelist(server))
        ? added
        : gameMessage("games", "lib.withNote", { message: added, note: RELOAD_UNREAD });
}

/** Take a name off the game's own whitelist. Same split: the file is the truth on
 *  a server that invents identities, and the command is on one that does not. */
async function takeOffWhitelist(server: ServerContainer, name: string): Promise<string> {
    const removed = gameMessage("games", "lib.whitelistRemoved", { name });
    if (!(await inventsIdentities(server))) {
        await server.say(["whitelist", "remove", name]);
        return removed;
    }
    const current = await readRoster(server, WHITELIST_FILE);
    if (current === null) throw new Error(ROSTER_UNREAD);
    const written = withoutName(current, name);
    if (written !== null) await writeRoster(server, WHITELIST_FILE, written);
    return (await reloadWhitelist(server)) ? removed : `${removed} ${RELOAD_UNREAD}`;
}

/**
 * Correct the identities in one of the server's roster files.
 *
 * The repair pass for a file Polaris did not write: a list built by the game's
 * own command holds the identity Mojang answered with, which on this server
 * matches nobody, and a list that was half-corrected holds the same player twice.
 * Both are rewritten from the names, the only part of those files that was ever
 * true.
 *
 * Does nothing at all on a server that authenticates - there the identities in
 * those files are the ones the login uses, and rewriting them is how a whole
 * server loses its operators.
 *
 * The whitelist is reloaded afterwards because the game holds it in memory; the
 * operator list is not, because there is no command that re-reads it and the
 * running server already has the right people opped. That file matters at the
 * next start, which is exactly when the wrong identity would have taken their
 * status away.
 */
async function repairOnContainer(server: ServerContainer, file: RosterFile): Promise<boolean> {
    if (!(await inventsIdentities(server))) return false;
    const path = ROSTER_PATHS[file];
    const current = await readRoster(server, path);
    if (current === null) return false;
    const written = withOfflineIdentities(current);
    if (written === null) return false;
    await writeRoster(server, path, written);
    if (file === "whitelist") await reloadWhitelist(server);
    return true;
}

/**
 * Take a name off one of the server's roster files.
 *
 * The other half of the repair, and the half the verbs that undo something need.
 * `deop` and `pardon` resolve a name exactly the way `whitelist add` does - the
 * user cache, then Mojang - so on a server that invents identities they go
 * looking for an entry under Mojang's UUID, and a repaired file holds none. For a
 * player the server has never seen (a ban written before they ever joined, an
 * operator set from this panel) the command changes nothing, says so in words
 * that read like success, and the entry stays: a banned player nobody can pardon,
 * an operator nobody can take the level from.
 *
 * So the name is taken out of the file directly, which is the part of it that was
 * ever true. Every entry under that name goes, including the duplicate a
 * half-repaired list holds.
 */
async function dropOnContainer(
    server: ServerContainer,
    file: RosterFile,
    name: string
): Promise<boolean> {
    if (!(await inventsIdentities(server))) return false;
    const path = ROSTER_PATHS[file];
    const current = await readRoster(server, path);
    if (current === null) return false;
    const written = withoutName(current, name);
    if (written === null) return false;
    await writeRoster(server, path, written);
    if (file === "whitelist") await reloadWhitelist(server);
    return true;
}

/**
 * Take the identities this server can no longer match back off its whitelist.
 *
 * The repair above only runs one way. A server whose authentication was off had
 * its whitelist written from the identities the login invents, and that setting
 * is a switch on the Settings screen: turned back on, every one of those entries
 * names a player under a UUID Mojang will never answer with, and every one of
 * them is refused. Nothing notices, because the thing that would - the pass
 * below - asks the game for the names on its list, and the names were never the
 * part that was wrong.
 *
 * So the rows that can no longer match are taken out and the server is told to
 * read the file again, which leaves those players missing from its list and lets
 * the ordinary `whitelist add` put them back under the identity Mojang issues.
 * Only the names this pass is about to add back, so a listed player is never off
 * the list for longer than the command that follows.
 *
 * Nobody is put off a server by this. A player whose only entry is one the login
 * cannot compute is a player who could not have got on in the first place.
 */
async function shedInventedWhitelist(
    server: ServerContainer,
    names: readonly string[]
): Promise<void> {
    const current = await readRoster(server, WHITELIST_FILE);
    // Same rule as everywhere else here: a list that could not be read is not one
    // to write over.
    if (current === null) return;
    const written = withoutInventedIdentities(current, names);
    if (written === null) return;
    await writeRoster(server, WHITELIST_FILE, written);
    await reloadWhitelist(server);
}

/** Put one player on the game's own whitelist, opening the server once for it. */
export async function whitelistPlayer(
    ownerId: string,
    installedAppId: string,
    username: string
): Promise<string> {
    return withServerContainer(ownerId, installedAppId, (server) =>
        putOnWhitelist(server, [username])
    );
}

/** Take one player off it. */
export async function unwhitelistPlayer(
    ownerId: string,
    installedAppId: string,
    username: string
): Promise<string> {
    return withServerContainer(ownerId, installedAppId, (server) =>
        takeOffWhitelist(server, username)
    );
}

/** What a roster verb does to a file: which one, and in which direction. */
interface RosterWrite {
    readonly file: RosterFile;
    /** True when the verb takes a name off rather than putting one on. */
    readonly removes: boolean;
}

const ROSTER_WRITES: Readonly<Record<string, RosterWrite>> = {
    op: { file: "ops", removes: false },
    deop: { file: "ops", removes: true },
    ban: { file: "bans", removes: false },
    pardon: { file: "bans", removes: true }
};

/**
 * Which roster file a verb leaves an entry in, or null for one that does not.
 *
 * Said once, here, and read only by `applyOnContainer` - which is itself the one
 * thing the moderation action, the queue that applies a decision later and the
 * timeout service all go through. Keeping it that way is the point: a verb
 * classified differently on two of those paths is the defect this module exists
 * to fix, reappearing on whichever one nobody was looking at.
 */
function rosterWriteFor(verb: string): RosterWrite | null {
    return ROSTER_WRITES[verb] ?? null;
}

/**
 * Carry out one moderation verb on a server that is already open.
 *
 * The single place that knows how each verb has to reach an unauthenticated
 * server, so that every caller gets the same answer: the whitelist verbs write
 * the file instead of asking the game, and the verbs that leave an entry behind
 * keep using the command and have the file settled behind them.
 *
 * Takes the container rather than opening one because the callers that queue work
 * up apply it in a loop - a decision per waiting row - and opening a connection
 * for each would be a handshake per player on a machine that may be across an SSH
 * link. `argv` is the command the caller would otherwise have run, so a verb this
 * has no opinion about still goes through untouched.
 */
export async function applyOnContainer(
    server: ServerContainer,
    verb: string,
    name: string,
    argv: readonly string[]
): Promise<string> {
    if (verb === "whitelist-add") return putOnWhitelist(server, [name]);
    if (verb === "whitelist-remove") return takeOffWhitelist(server, name);
    const said = await server.say(argv);
    const wrote = rosterWriteFor(verb);
    if (wrote) {
        const settled = wrote.removes
            ? dropOnContainer(server, wrote.file, name)
            : repairOnContainer(server, wrote.file);
        await settled.catch(() => false);
    }
    return said;
}

/**
 * Put the granted players onto the game's own whitelist.
 *
 * `grantPlayerAccess` tells the server in the same breath, but only when it is
 * answering - and a server that is stopped, booting, or restarting on a crash is
 * exactly when somebody adds the friend who cannot get in. That grant was then
 * recorded here, drawn on the screen as allowed, and never reached the game: the
 * player stayed refused with both halves insisting they were let in.
 *
 * On a server that invents its players' identities the list is compared against
 * the file rather than against `whitelist list`, because that command answers
 * with the names in the file and a name is exactly the part that was never
 * wrong - the whole defect is a listed name under an identity nothing will look
 * up. Comparing names would find nothing missing and repair nothing.
 *
 * Only ever adds. A name on the game's list that Polaris does not know about was
 * put there by somebody, and taking it away would be this quietly locking a
 * player out rather than letting one in.
 */
export async function reconcileWhitelist(
    ownerId: string,
    installedAppId: string,
    rules: readonly PlayerAccess[]
): Promise<string[]> {
    if (rules.length === 0) return [];
    // Against nothing listed, this is every granted name once - one player who
    // plays from two places is two rules and one entry.
    // Under the spellings this server has seen, which repairs what is already
    // stored: a rule typed in the wrong case before this existed is a player
    // refused at the door, and the pass that writes the list is the one place
    // that can put it right without anybody having to know why.
    const names = asSeenSpellings(
        missingWhitelistNames(rules, []),
        await spellingsSeen(installedAppId)
    );
    return withServerContainer(ownerId, installedAppId, async (server) => {
        if (await inventsIdentities(server)) {
            const current = await readRoster(server, WHITELIST_FILE);
            // A list that could not be read is not an empty one, and this pass
            // runs by itself: writing the granted names over a file nobody could
            // see would be this quietly emptying a whitelist on a timer.
            if (current === null) return [];
            const written = withOfflineNames(current, names);
            if (written === null) return [];
            await writeRoster(server, WHITELIST_FILE, written);
            await reloadWhitelist(server);
            return names;
        }
        // Before asking what it has: a name listed under an identity this server
        // stopped being able to compute is a name the answer still carries, and
        // comparing names would find nothing missing and repair nothing.
        await shedInventedWhitelist(server, names).catch(() => undefined);
        const answer = await server.say(["whitelist", "list"]).catch(() => null);
        // A reply that never came is not an empty list: adding everybody back on
        // the strength of it would fight a server that is simply not answering yet.
        if (answer === null) return [];
        const missing = missingWhitelistNames(rules, parseWhitelistNames(answer));
        for (const username of missing) {
            await server.say(["whitelist", "add", username]).catch(() => null);
        }
        return missing;
    });
}

/** Whether a link hands the player's addresses to the account's sign-ins. A
 *  row from before the choice existed says nothing, and every link then did. */
function follows(link: { followSignIns?: boolean | null }): boolean {
    return link.followSignIns !== false;
}

/** The players on this server tied to a Polaris account. */
async function linkedPlayers(
    installedAppId: string
): Promise<{ player: string; userId: string; followSignIns: boolean }[]> {
    return prisma.gamePlayerLink.findMany({
        where: { installedAppId },
        select: { player: true, userId: true, followSignIns: true },
        orderBy: { createdAt: "asc" }
    });
}

/** The link for one player name, matched the way the game matches names. */
async function linkFor(
    installedAppId: string,
    username: string
): Promise<{ id: string; player: string; userId: string; followSignIns?: boolean } | null> {
    const links = await prisma.gamePlayerLink.findMany({
        where: { installedAppId },
        select: { id: true, player: true, userId: true, followSignIns: true }
    });
    const wanted = username.trim().toLowerCase();
    return links.find((link) => link.player.toLowerCase() === wanted) ?? null;
}

/**
 * Bring each linked player's addresses in line with where their Polaris account
 * is signed in from right now.
 *
 * Only the rows this keeps ("session") are touched; nothing somebody typed is.
 * An account signed in nowhere ends with no address, which is a player the next
 * pass refuses - signing out of Polaris is signing out of the server. A link
 * that only says who the player is follows nothing, so it keeps none of these.
 */
export async function syncLinkedAddresses(installedAppId: string, player?: string): Promise<void> {
    const only = player?.trim().toLowerCase();
    const mentioned = (name: string) => only === undefined || name.toLowerCase() === only;
    const links = (await linkedPlayers(installedAppId)).filter(
        (link) => follows(link) && mentioned(link.player)
    );
    const kept = (
        await prisma.gamePlayerAccess.findMany({
            where: { installedAppId, source: "session" },
            select: { id: true, username: true, address: true }
        })
    ).filter((row) => mentioned(row.username));
    const byUser = await signInAddresses(links.map((link) => link.userId));
    const linkedNames = new Set(links.map((link) => link.player.toLowerCase()));

    // Rows left behind by a link that no longer exists.
    const orphaned = kept.filter((row) => !linkedNames.has(row.username.toLowerCase()));
    if (orphaned.length) {
        await prisma.gamePlayerAccess.deleteMany({
            where: { id: { in: orphaned.map((row) => row.id) } }
        });
    }

    for (const link of links) {
        const wanted = new Set((byUser.get(link.userId) ?? []).filter(isAddressRule));
        const mine = kept.filter((row) => row.username.toLowerCase() === link.player.toLowerCase());
        const stale = mine.filter((row) => !wanted.has(row.address));
        if (stale.length) {
            await prisma.gamePlayerAccess.deleteMany({
                where: { id: { in: stale.map((row) => row.id) } }
            });
        }
        const have = new Set(mine.map((row) => row.address));
        for (const address of wanted) {
            if (have.has(address)) continue;
            await prisma.gamePlayerAccess
                .upsert({
                    where: {
                        installedAppId_username_address: {
                            installedAppId,
                            username: link.player,
                            address
                        }
                    },
                    create: { installedAppId, username: link.player, address, source: "session" },
                    update: { source: "session" }
                })
                .catch(() => null);
        }
    }
}

/**
 * Tie a player to a Polaris account.
 *
 * Two ways, because an account is two things to a server. Following sign-ins
 * (the default) means they may connect only from where that account is signed
 * in to Polaris, so any address typed for this name before is dropped - it
 * would let them in from somewhere their account is not. Not following makes
 * the account only who they are: the addresses typed for them still decide
 * where they connect from, and nothing about them changes but the name beside
 * them on the list.
 *
 * The account need not have linked Minecraft, nor be called anything like the
 * player: the operator is the one saying these are the same person. The game's
 * own list is updated in the same breath, like adding a player by address.
 */
export async function linkPlayerAccount(
    ownerId: string,
    installedAppId: string,
    actorId: string,
    input: { username: string; userId: string; followSignIns?: boolean }
): Promise<{ readonly told: PlayerToldIn }> {
    const install = await resolve(ownerId, installedAppId);
    const username = asSeenSpelling(input.username, await spellingsSeen(installedAppId));
    const followSignIns = input.followSignIns !== false;
    if (install.edition !== "java" && followSignIns) {
        throw new Error(gameMessage("games", "lib.bedrockNoLink"));
    }
    if (!isPlayerName(install.edition, username))
        throw new Error(gameMessage("games", "lib.notEditionUsername"));
    const person = await prisma.user.findUnique({
        where: { id: input.userId },
        select: { id: true }
    });
    if (!person) throw new Error(gameMessage("games", "lib.noSuchAccount"));

    const existing = await linkFor(installedAppId, username);
    if (existing) {
        await prisma.gamePlayerLink.update({
            where: { id: existing.id },
            data: { userId: input.userId, followSignIns, createdById: actorId }
        });
    } else {
        await prisma.gamePlayerLink.create({
            data: {
                installedAppId,
                player: username,
                userId: input.userId,
                followSignIns,
                createdById: actorId
            }
        });
    }
    if (followSignIns) {
        const typed = await prisma.gamePlayerAccess.findMany({
            where: { installedAppId, source: "manual" },
            select: { id: true, username: true }
        });
        const drop = typed.filter((row) => row.username.toLowerCase() === username.toLowerCase());
        if (drop.length) {
            await prisma.gamePlayerAccess.deleteMany({
                where: { id: { in: drop.map((row) => row.id) } }
            });
        }
    }
    await syncLinkedAddresses(installedAppId);
    await whitelistPlayer(ownerId, installedAppId, username).catch((caught: unknown) => {
        if (!(caught instanceof WhitelistRefused)) return null;
        throw new Error(
            gameMessage("games", "lib.linkedRefused", { name: username, said: caught.message })
        );
    });
    await enforcePlayerAddresses(ownerId, installedAppId).catch(() => null);
    // Only a link that is new to this account is news to it: saving the same one
    // again, or changing how it is held, tells nobody anything.
    if (existing?.userId === input.userId) return { told: null };
    const told = await tellLinkedPlayer({
        ownerId,
        installedAppId,
        actorId,
        userId: input.userId,
        player: username,
        followSignIns,
        bindAddresses: install.bindAddresses
    });
    return { told };
}

/** Untie a player from their Polaris account. Their sign-in addresses go with
 *  the link; with nothing typed left, they are off the list entirely. */
export async function unlinkPlayerAccount(
    ownerId: string,
    installedAppId: string,
    username: string
): Promise<void> {
    await resolve(ownerId, installedAppId);
    const link = await linkFor(installedAppId, username);
    if (!link) return;
    await prisma.gamePlayerLink.delete({ where: { id: link.id } });
    await syncLinkedAddresses(installedAppId);
    const left = await prisma.gamePlayerAccess.findMany({
        where: { installedAppId },
        select: { username: true }
    });
    if (!left.some((row) => row.username.toLowerCase() === link.player.toLowerCase())) {
        await revokePlayerAccess(ownerId, installedAppId, link.player);
    }
}

/**
 * Whether this server's player list still means what it says once connections
 * arrive through the hostname router.
 *
 * Through the router every join is read off the join line as the router's own
 * address, so a rule that names an address would refuse its own player and a link
 * that follows sign-ins could never match. A list made only of names - or one whose
 * address half is switched off with no following link - loses nothing.
 *
 * Read the way the enforcement pass reads it: an absent switch is on.
 */
export async function addressesSurviveRouting(installedAppId: string): Promise<boolean> {
    const [row, rules, links] = await Promise.all([
        prisma.installedApp.findUnique({ where: { id: installedAppId }, select: { config: true } }),
        playerAccessRules(installedAppId),
        linkedPlayers(installedAppId)
    ]);
    if (links.some(follows)) return false;
    if (readInstallConfig(row?.config).bindAddresses === false) return true;
    return rules.every((rule) => rule.address.trim().toLowerCase() === ANY_ADDRESS);
}

/** The rules alone, for the enforcement pass and for anything deciding a join. */
export async function playerAccessRules(installedAppId: string): Promise<PlayerAccess[]> {
    const rows = await prisma.gamePlayerAccess.findMany({
        where: { installedAppId },
        select: { username: true, address: true }
    });
    return rows.map((row) => ({ username: row.username, address: row.address }));
}

/**
 * Let a player in from an address.
 *
 * One row per address, not per player. Somebody who plays from home and from a
 * laptop on the road is one person and two addresses, and keying this on the name
 * alone meant registering the second silently replaced the first - the rule read
 * as if it had been edited, and the player was locked out of wherever they were
 * not sitting at the time.
 *
 * Adding an address a player already has is not an error, it is nothing: the same
 * permission written twice.
 *
 * The game's own list is updated in the same breath when the server is up, so a
 * player added here can join without a restart; a server still booting takes the
 * name from its environment instead, and one that is stopped picks it up from this
 * table the next time the pass runs.
 */
export async function grantPlayerAccess(
    ownerId: string,
    installedAppId: string,
    actorId: string,
    input: {
        username: string;
        address: string;
        note?: string;
        /** Whether this answers a refusal the caller was shown. A typed address
         *  never clears one: a refusal vanishing would confirm a guess. */
        answersRefusal?: boolean;
    }
): Promise<void> {
    const install = await resolve(ownerId, installedAppId);
    // The spelling the server has seen, not the one that was typed: on a server
    // without authentication they are two different players, and only one of them
    // ever knocks on the door. See `asSeenSpelling`.
    const username = asSeenSpelling(input.username, await spellingsSeen(installedAppId));
    const address = input.address.trim().toLowerCase();
    if (!isPlayerName(install.edition, username))
        throw new Error(gameMessage("games", "lib.notEditionUsername"));
    if (!isAddressRule(address)) throw new Error(gameMessage("games", "schema.addressRule"));
    // Only a link that follows sign-ins owns where they connect from. One that
    // only says who they are leaves their addresses to be typed, like anybody's.
    const link = await linkFor(installedAppId, username);
    if (link && follows(link)) {
        throw new Error(gameMessage("games", "lib.addressFollowsAccount", { name: username }));
    }

    await prisma.gamePlayerAccess.upsert({
        where: { installedAppId_username_address: { installedAppId, username, address } },
        create: {
            installedAppId,
            username,
            address,
            note: input.note?.trim() || null,
            createdById: actorId
        },
        // A note given the second time replaces the first; an empty one leaves
        // whatever was written there, since blank is what the form sends when
        // somebody is only adding an address.
        update: input.note?.trim() ? { note: input.note.trim() } : {}
    });
    // A refusal from the address just allowed has been answered.
    if (input.answersRefusal) await dropRefusals(
        installedAppId,
        (one) => one.player.toLowerCase() === username.toLowerCase() && one.address === address
    ).catch(() => undefined);
    if (install.edition !== "java") return;
    // A server that is not answering must not fail the grant: the row is the
    // record, and `reconcileWhitelist` hands it over the next time the server is
    // up. A server that answered and refused is the opposite - the player has
    // been told they are on the list and the game disagrees, so that is said out
    // loud, naming the part that did work so nobody adds them twice.
    await whitelistPlayer(ownerId, installedAppId, username).catch((caught: unknown) => {
        if (!(caught instanceof WhitelistRefused)) return null;
        throw new Error(
            gameMessage("games", "lib.listedRefused", { name: username, said: caught.message })
        );
    });
}

/**
 * Take one address off a player, leaving the rest.
 *
 * Removing their last one is removing them, and it says so rather than leaving a
 * name on the list with nowhere to connect from - which would read as allowed and
 * behave as refused.
 */
export async function revokePlayerAddress(
    ownerId: string,
    installedAppId: string,
    username: string,
    address: string
): Promise<void> {
    await resolve(ownerId, installedAppId);
    const held = await prisma.gamePlayerAccess.findUnique({
        where: { installedAppId_username_address: { installedAppId, username, address } },
        select: { source: true }
    });
    if (held?.source === "session") {
        throw new Error(gameMessage("games", "lib.addressFromSignIns"));
    }
    await prisma.gamePlayerAccess.deleteMany({ where: { installedAppId, username, address } });
    const left = await prisma.gamePlayerAccess.count({ where: { installedAppId, username } });
    if (left === 0) {
        await revokePlayerAccess(ownerId, installedAppId, username);
        return;
    }
    // They still have a way in, so they are not thrown off - but the pass that
    // checks who is on will kick them if they are sitting on the one just removed.
    await enforcePlayerAddresses(ownerId, installedAppId).catch(() => null);
}

/** Take a player off the list entirely and, if they are on right now, off the
 *  server. Every address they had goes with them. */
export async function revokePlayerAccess(
    ownerId: string,
    installedAppId: string,
    username: string
): Promise<void> {
    const install = await resolve(ownerId, installedAppId);
    await prisma.gamePlayerAccess.deleteMany({ where: { installedAppId, username } });
    const link = await linkFor(installedAppId, username);
    if (link) await prisma.gamePlayerLink.delete({ where: { id: link.id } }).catch(() => null);
    if (install.edition === "java") {
        // Every entry under the name goes, including one a previous version of
        // this left behind under an identity the login never matched - a player
        // taken off the list has to be off it.
        await unwhitelistPlayer(ownerId, installedAppId, username).catch(() => null);
    }
    await runServerCommand(ownerId, installedAppId, [
        "kick",
        username,
        "You are no longer on this server's player list."
    ]).catch(() => null);
}

/** Turn the address half on or off for this server. The username half is the
 *  game's whitelist and is not affected. */
export async function setAddressBinding(
    ownerId: string,
    installedAppId: string,
    enabled: boolean
): Promise<void> {
    await resolve(ownerId, installedAppId);
    await patchInstallConfig(installedAppId, { bindAddresses: enabled });
}

export interface AccessEnforcement {
    /** Players kicked by this pass. */
    readonly kicked: readonly string[];
    /** Players who are on but whose address the log did not carry, so nothing could
     *  be judged about them. */
    readonly unknown: readonly string[];
    /** True when this pass saw somebody arrive from outside the network, which is
     *  the only proof there is that the server's port is actually open. */
    readonly reachedFromOutside: boolean;
}

/**
 * Look at who is on and act on it: remove whoever should not be there, and note
 * whether anybody got in from outside the network.
 *
 * Both halves need the same thing - the addresses the log recorded on each join -
 * which is why one pass does them together rather than reading that log twice.
 *
 * Only Java: Bedrock's log names the player and never the address, so there is
 * nothing to compare and pretending otherwise would kick everybody. A server with
 * no rules at all is left alone rather than emptied - that is a server whose list
 * has not been set up, not one whose list says "nobody".
 */
export async function enforcePlayerAddresses(
    ownerId: string,
    installedAppId: string
): Promise<AccessEnforcement> {
    const install = await resolve(ownerId, installedAppId);
    const nothing: AccessEnforcement = { kicked: [], unknown: [], reachedFromOutside: false };
    if (install.edition !== "java" || !install.applicationId) return nothing;

    // Where each linked player is signed in from, before the rules are read.
    await syncLinkedAddresses(installedAppId).catch(() => undefined);
    const [status, rules, allLinks] = await Promise.all([
        getServerPlayers(ownerId, installedAppId),
        playerAccessRules(installedAppId),
        linkedPlayers(installedAppId)
    ]);
    // Only a link that follows sign-ins changes how a player is judged. One that
    // only says who they are leaves them to their typed addresses, like anybody.
    const links = allLinks.filter(follows);
    if (!status.answering) return nothing;
    const linked = new Set(links.map((link) => link.player.toLowerCase()));

    // Before anything about who is on: a player granted while the server was down
    // is only on the game's list once somebody puts them there, and nobody does.
    // It runs whether or not the address half is enforced, because the username
    // half always is, and whether or not anybody is playing - an empty server is
    // the one somebody is trying to join.
    // A linked player signed in nowhere has no address and still belongs on
    // the game's list, so the refusal they get is this one rather than the
    // game's "not whitelisted".
    await reconcileWhitelist(ownerId, installedAppId, [
        ...rules,
        ...links.map((link) => ({ username: link.player, address: ANY_ADDRESS }))
    ]).catch(() => []);

    if (status.players.players.length === 0) return nothing;

    // The lines about players alone: the container's log can be nothing but the
    // RCON chatter Polaris's own commands leave behind (see `player-log`).
    const log = await readPlayerLog(ownerId, installedAppId).catch(() => "");
    const addresses = parseJoinAddresses(log);

    // Reachability first, and for everyone on rather than only the allowed: a
    // player who was about to be kicked still proves the packet arrived.
    const relayServing = (await host.appsPortAdvice.relayAddress().catch(() => null)) !== null;
    let reachedFromOutside = false;
    for (const player of status.players.players) {
        const address = addresses.get(player.toLowerCase());
        if (address && (await noteReachedFrom(installedAppId, address, relayServing)))
            reachedFromOutside = true;
    }

    // The list is only enforced once there is a list. A server whose rules were all
    // removed is one nobody has set up, and emptying it would be a surprise.
    if (rules.length === 0 && linked.size === 0)
        return { kicked: [], unknown: [], reachedFromOutside };

    const kicked: string[] = [];
    const unknown: string[] = [];
    for (const player of status.players.players) {
        const joinedFrom = addresses.get(player.toLowerCase());
        const address = joinedFrom ? arrivalAddress(joinedFrom, relayServing) : null;
        // A player whose join line has scrolled out of the log is judged on their
        // name alone: kicking them for a line that has aged out would empty the
        // server every time somebody talked a lot.
        const isLinked = linked.has(player.toLowerCase());
        // With the address half off, only a linked player is held to one: the
        // link is the operator asking for exactly that.
        if (!install.bindAddresses && !isLinked) continue;
        if (address === null) unknown.push(player);
        const refusal = accessRefusal(player, address, rules);
        if (!refusal) continue;
        const said = isLinked ? LINKED_REFUSAL : refusal;
        await runServerCommand(ownerId, installedAppId, ["kick", player, said]).catch(() => null);
        await noteRefusal(installedAppId, { player, address, why: said }).catch(() => undefined);
        kicked.push(player);
    }
    return { kicked, unknown, reachedFromOutside };
}
