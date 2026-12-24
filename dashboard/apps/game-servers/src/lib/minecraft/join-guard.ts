/**
 * The project that asks players for a password, chosen for the server's loader.
 *
 * Named in one place because three of them need the same answer and a
 * disagreement between any two is a security switch that lies. The screen says
 * whether it is on by looking for a slug on the mod list; the create path puts
 * that slug there; and the screen's own instructions tell a player what to type,
 * which depends on which project answered. Spread across three files, the first
 * one to be updated would leave the other two describing a different server.
 *
 * There is no single project that covers everything, and picking per loader is
 * the whole reason this is a function rather than a constant:
 *
 * - A server that runs plugins takes a plugin. Nothing else loads.
 * - A server that runs mods takes a mod, and the mod that covers the ground is
 *   packaged as a data pack, which cannot register a command of its own. That is
 *   not a shortcoming of the project - vanilla gives an unauthenticated player
 *   exactly one way to send the server anything, a scoreboard value, so a data
 *   pack can only ever be driven through `/trigger` and a password can only ever
 *   be a number. A reader has to be told that, which is why `entry` exists.
 * - Vanilla and Bedrock take neither, and are told so rather than handed
 *   something that will not load.
 *
 * Chosen on coverage rather than on how well the page reads. A project's own
 * version list is the union across every loader it publishes for, which hides
 * the case that matters: `simple-login` names Fabric among its loaders and has
 * three Fabric builds covering two releases, against twenty-two releases for the
 * mod below. Seeding it onto a Fabric server would have looked right on the page
 * and installed nothing on almost every release anybody runs.
 *
 * Opt-in. Nothing here puts a guard on a server that does not already carry one:
 * a new server, a reset, a template and a change of software or release all come
 * out with the guard only where it already was. Turning it on is the operator's
 * call, made on the join-password card or the Mods screen. The project the
 * plugin guard names needs Java 21, so a release older than that cannot load it
 * and is never given it (`joinGuardFits`); a server moved onto one loses it.
 */

import * as polarisLogin from "./polaris-login";
import { versionAtLeast } from "./version-compare";
import { isModpackType, withoutOptionalSeed } from "./runtime";
import { anticheatMovedTo, withoutAnticheatBuild } from "./polaris-anticheat";
import { hasSymbiote, symbioteMovedTo, withoutSymbiote } from "./symbiote";
import { soundsHoldPlugin, soundsMovedTo } from "./sounds-env";
import { SOUNDS_KEY } from "./sounds";
import {
    formatProjectList,
    isPluginLoader,
    loaderForType,
    parseProjectList,
    projectSlug
} from "./modrinth";

/** How a player gives their password, which decides what the screen tells them. */
export type JoinGuardEntry = "command" | "trigger";

export interface JoinGuard {
    /** The Modrinth slug, as it appears on the mod list. */
    readonly slug: string;
    readonly entry: JoinGuardEntry;
    /**
     * Slugs this guard took over from, which a server may still carry from
     * before the swap.
     *
     * They count as this guard being on, everywhere. What they are not is
     * replaced: a server already carrying one keeps it, and the current slug is
     * not seeded beside it, because the two keep their passwords in different
     * places - swapping one for the other under a server that was working locks
     * every player out until they register again. So an older server is left on
     * what it has. What takes it off is turning the guard off, or the server's
     * software moving to the other loader - a reset through `protectionFor`, or a
     * save through `guardMovedTo`, which are the two places that look.
     *
     * The cost is that an older slug keeps whatever coverage it had. A reset onto
     * a release it has no build for is a server that comes up with no guard, and
     * the entry being optional is what makes that quiet - the same caveat
     * `joinGuardEntry` carries, reached by a different road.
     */
    readonly replaces: readonly string[];
    /**
     * The oldest release `slug` loads on, or absent for every release. Only the
     * current slug: a replaced one is left exactly as the server already had it.
     */
    readonly since?: readonly number[];
}

/**
 * For a server that loads plugins: commands of its own, so a password is text
 * rather than a number, hashed by the project itself.
 *
 * It names ProtocolLib as a soft dependency and says what doing without it costs -
 * passwords are not hidden from the log. Modrinth does not carry ProtocolLib, so
 * the image cannot install it and every server that gets this gets that too. It
 * is still the better of the two states: the log is readable by whoever already
 * administers the server, while the gap this closes is a stranger who learned a
 * name. The screen says it rather than leaving somebody to find out.
 *
 * Its current builds are compiled for Java 21, which Minecraft moved to at
 * 1.20.5. On 1.20.4 and older the server runs an older Java and stops at the
 * plugin rather than skipping it, so the floor is enforced here, not left to the
 * image.
 */
const PLUGIN_GUARD: JoinGuard = {
    slug: "simple-login",
    entry: "command",
    replaces: ["mylogin"],
    since: [1, 20, 5]
};

/** For a server that loads mods. A data pack, so `/trigger <objective> set
 *  <number>` and nothing else - see the note above. */
const MOD_GUARD: JoinGuard = { slug: "auth", entry: "trigger", replaces: [] };

/**
 * What this server can be asked to install, or null when it can install nothing.
 *
 * Null is an answer rather than a failure: a vanilla server loads neither
 * plugins nor mods, and Bedrock has no Modrinth list at all.
 */
export function joinGuardFor(software: string): JoinGuard | null {
    const loader = loaderForType(software);
    if (!loader) return null;
    return isPluginLoader(loader) ? PLUGIN_GUARD : MOD_GUARD;
}

/**
 * The entry Polaris puts on the mod list for it.
 *
 * Optional - the trailing `"?"` - on purpose. A release the project has no build
 * for would otherwise end the boot, and a server that does not start is a worse
 * answer to "close this server" than a server that starts without the guard.
 * What that costs is a screen that can say On while nothing was installed, so
 * whoever reads that flag is responsible for checking the server agrees.
 */
export function joinGuardEntry(software: string): string | null {
    const guard = joinGuardFor(software);
    return guard === null ? null : `${guard.slug}?`;
}

/**
 * Whether the guard's own slug loads on this release, as the server's `VERSION`
 * spells it. LATEST and a blank (which the image reads as LATEST) are new.
 */
export function joinGuardRunsOn(guard: JoinGuard, version: string): boolean {
    if (guard.since === undefined) return true;
    return versionAtLeast(version.trim() || "LATEST", guard.since);
}

/** The guard this software takes, or null when it takes none or this release
 *  cannot load it. */
export function joinGuardFits(software: string, version: string): JoinGuard | null {
    const guard = joinGuardFor(software);
    return guard !== null && joinGuardRunsOn(guard, version) ? guard : null;
}

/** Every slug this guard answers to on a list: its own and the ones it replaced. */
export function joinGuardSlugs(guard: JoinGuard): readonly string[] {
    return [guard.slug, ...guard.replaces];
}

/** Every slug any guard answers to, for the paths that need to recognize a
 *  password project without knowing which loader it was meant for. Not "what
 *  Polaris seeded": an operator may have added any of these themselves, and a
 *  replaced slug is never seeded at all. */
export const JOIN_GUARD_SLUGS: readonly string[] = [
    ...joinGuardSlugs(PLUGIN_GUARD),
    ...joinGuardSlugs(MOD_GUARD)
];

/**
 * The same list with the guard moved to the one this software can load, or null
 * when there is nothing to move.
 *
 * For the server whose software is changed after it was built. A plugin cannot
 * load on a mod loader and a mod cannot load on Paper, so the guard a server was
 * closed with stops being a guard the moment its software does - and the entry
 * being optional is what makes that quiet, because the image skips what it
 * cannot resolve and the server comes up with nobody asked for a password.
 *
 * Only ever moves a guard that is already there. A server whose owner turned the
 * password off is a server whose owner turned it off, and changing the software
 * is not them asking for it back; equally, one that had it on did not ask to
 * lose it. So the answer is whichever of those two the list already says, kept
 * true across the change.
 *
 * Software that loads neither leaves the list alone. The entry is optional, so
 * it installs nothing there, and it is the only record that the server was
 * closed: taking it off would hand a server moved to Vanilla and back again a
 * list that says nobody ever asked for a password.
 *
 * The release counts too: a server moved to one the guard cannot load on loses
 * it (`joinGuardFits`), because there it is not a guard but a server that does
 * not start, and none is put on in its place.
 *
 * Null rather than the list unchanged, so a caller can tell "nothing to do" from
 * "write this" without comparing strings - and write nothing at all in the
 * ordinary case, which is every save that is not a change of software.
 */
export function guardMovedTo(projects: string, software: string, version: string): string | null {
    const guard = joinGuardFor(software);
    if (guard === null) return null;
    const own = joinGuardSlugs(guard);
    const fits = joinGuardRunsOn(guard, version);
    const entries = parseProjectList(projects);

    // What it is on now, whichever loader it was meant for. Nothing to move if
    // the server was never closed this way.
    if (!entries.some((entry) => JOIN_GUARD_SLUGS.includes(slugOf(entry)))) return null;

    const kept = entries.filter((entry) => keepsEntry(slugOf(entry), guard, own, fits));
    // Already on the right one - including an older slug it answers to, which is
    // left exactly as written for the reason `replaces` gives.
    const settled = !fits || kept.some((entry) => own.includes(slugOf(entry)));
    const next = formatProjectList(settled ? kept : [...kept, `${guard.slug}?`]);
    return next === formatProjectList(entries) ? null : next;
}

/**
 * The list without the password project this software's release cannot load, or
 * null when it carries none.
 *
 * For servers already out there, which may carry the plugin guard from when it
 * was seeded by default onto a release it stops at boot. Only that entry comes
 * off: whether any other guard was asked for cannot be told from here, so the
 * rest of the list is left exactly as it is. Run by the periodic pass over every
 * server (`adoptPolarisComponent`), written for the next start.
 */
export function unfitGuardRemoved(
    projects: string,
    software: string,
    version: string
): string | null {
    const guard = joinGuardFor(software);
    if (guard === null || joinGuardRunsOn(guard, version)) return null;
    const entries = parseProjectList(projects);
    const kept = entries.filter((entry) => slugOf(entry) !== guard.slug);
    return kept.length === entries.length ? null : formatProjectList(kept);
}

/** An entry's slug, lowercased, or empty for one that names no project. */
function slugOf(entry: string): string {
    return projectSlug(entry)?.toLowerCase() ?? "";
}

/**
 * Whether a list keeps this entry under this guard: anything that is not a
 * password project, and this guard's own slugs - except its current one on a
 * release it cannot load on.
 */
function keepsEntry(
    slug: string,
    guard: JoinGuard | null,
    own: readonly string[],
    fits: boolean
): boolean {
    if (!JOIN_GUARD_SLUGS.includes(slug)) return true;
    if (!own.includes(slug)) return false;
    return fits || slug !== guard?.slug;
}

/**
 * Login projects Polaris does not manage, by slug - each one checked on Modrinth
 * as a project that runs on the server.
 *
 * A server carrying one of these was closed by somebody on purpose, with passwords
 * kept somewhere Polaris never reads. Polaris neither seeds its own login beside
 * it nor offers to replace it: two logins is a player asked twice, and replacing
 * it is every player registering again, which is not Polaris's call to make.
 */
export const FOREIGN_LOGIN_SLUGS: readonly string[] = ["easyauth", "basic-login", "simple-auth"];

/** The foreign login a project list carries, or null. */
export function foreignLogin(projects: string): string | null {
    for (const entry of parseProjectList(projects)) {
        const slug = projectSlug(entry)?.toLowerCase();
        if (typeof slug === "string" && FOREIGN_LOGIN_SLUGS.includes(slug)) return slug;
    }
    return null;
}

/**
 * The environment key the project list is saved under.
 *
 * Named here because the guard is decided here, but the list is not only the
 * guard's: it is every mod and plugin the image installs, and it is also where
 * the answer to "do Bedrock clients join this one" is written. Anything writing
 * it is writing all of that at once, which is why the paths that touch it add
 * and remove single entries rather than composing a list of their own.
 */
export const PROJECTS_KEY = "MODRINTH_PROJECTS";

/** The release a server is pinned to, or LATEST. */
export const VERSION_KEY = "VERSION";

/**
 * The environment key the server's software is saved under.
 *
 * Beside the one above for the same reason: the reconciliation reads both, and a
 * key spelled out a second time somewhere else is a rename that typechecks while
 * half the code goes on watching a setting nobody writes.
 *
 * A second spelling is the hazard, not a second name. `games-service` binds these
 * to `SOFTWARE_VAR` and `CROSSPLAY_VAR`, which say what the variable is doing in
 * a query that reads four of them together; bound to the constant rather than to
 * the string, those cannot drift from it.
 */
export const SOFTWARE_KEY = "TYPE";

/**
 * The same list with its password-on-join project put right for this software
 * and release - never added to a list that has none.
 *
 * Opt-in: a server whose list carries no password project comes out with none.
 * Closing a server is the operator's call, made on the join-password card or the
 * Mods screen, and this runs where Polaris decides what a server starts life
 * with - a new one, a reset, a template - which is not them making it. A list
 * that does carry one keeps it, moved to the project this loader loads, because
 * that server was closed and starting again is not a request to open it.
 *
 * Kept rather than forced. An entry already naming the guard, or the project it
 * replaced, is left exactly as it was written, because a pinned version, a
 * dropped `"?"` or an older project players already registered with is somebody
 * saying something more specific than this function knows. The exception is a
 * release the guard cannot load on (`joinGuardFits`): there it comes off,
 * however it was written, and nothing goes on in its place.
 *
 * A server running Polaris's own login mod (`modOn`) gets no project at all, and
 * loses any it has: that mod is its guard, and a project beside it is a second
 * login keeping its passwords somewhere else. So does a server carrying a login
 * Polaris does not manage (`foreignLogin`), for the same reason.
 */
export function withJoinGuard(
    current: string,
    software: string,
    version: string,
    modOn = false
): string {
    const wasOn = parseProjectList(current).some((entry) =>
        JOIN_GUARD_SLUGS.includes(slugOf(entry))
    );
    return guardedList(current, software, version, modOn, wasOn);
}

/**
 * The same list with the guard on, where this software and release can load
 * one - for the one path that keeps a server closed by other means: Polaris
 * login coming off a server that had it on.
 */
export function withJoinGuardOn(current: string, software: string, version: string): string {
    return guardedList(current, software, version, false, true);
}

function guardedList(
    current: string,
    software: string,
    version: string,
    modOn: boolean,
    on: boolean
): string {
    const none = modOn || foreignLogin(current) !== null;
    const guard = none ? null : joinGuardFor(software);
    const fits = guard !== null && joinGuardRunsOn(guard, version);
    const own = guard === null ? [] : joinGuardSlugs(guard);
    // A password project for the other loader, whoever put it there: usually left
    // over from the software being changed, and at best a project with almost no
    // builds for this loader. Kept, it would sit beside the guard moved below and
    // give players two logins, so it comes off like the protection plugins
    // stripped beside it.
    const kept = parseProjectList(current).filter((entry) =>
        keepsEntry(slugOf(entry), guard, own, fits)
    );
    if (guard === null || !fits || !on) return formatProjectList(kept);
    const already = kept.some((entry) => own.includes(slugOf(entry)));
    return formatProjectList(already ? kept : [...kept, `${guard.slug}?`]);
}

/**
 * Everything turning Polaris login on writes, the project list included.
 *
 * One answer for the two places that do it - a new server and the card's switch -
 * so a server created with the mod and one switched onto it cannot differ.
 */
export function enableLogin(
    input: Parameters<typeof polarisLogin.enableEnv>[0]
): Map<string, string> {
    const writes = polarisLogin.enableEnv(input);
    writes.set(
        PROJECTS_KEY,
        withJoinGuard(
            input.current.get(PROJECTS_KEY) ?? "",
            input.current.get(SOFTWARE_KEY) ?? "",
            input.current.get(VERSION_KEY) ?? "",
            true
        )
    );
    return writes;
}

/**
 * What a settings save has to write alongside itself to keep the server closed,
 * or nothing.
 *
 * Only a save that changes the software or the release moves a guard, and only
 * one that is not itself writing the project list: that save is the
 * join-password card turning the guard off, and putting it back here would make
 * that button do nothing. The current environment is read only when both hold, so
 * an ordinary save costs no extra lookup. A save that writes the list itself - the
 * Mods screen - only loses a guard its release cannot load (`unfitGuardRemoved`).
 *
 * Polaris's login mod is looked at first. It has a build per release, so a save
 * that moves the server to software or a release it has none for takes it off -
 * and then seeds the project guard of the new software where that release can
 * load it, because the server was closed and the save did not ask to open it.
 * A server already on a project guard keeps it across the move (`guardMovedTo`),
 * and loses it on a release it cannot load on. A server with no guard gets none.
 */
export async function guardForSave(
    vars: readonly { key: string; value: string }[],
    readEnv: () => Promise<ReadonlyMap<string, string>>
): Promise<{ key: string; value: string }[]> {
    // Read once for both questions, and only if one of them asks.
    let held: Promise<ReadonlyMap<string, string>> | null = null;
    const once = () => (held ??= readEnv());
    const writes = await loginGuardForSave(vars, once);
    const software = vars.find((entry) => entry.key === SOFTWARE_KEY)?.value;
    const version = vars.find((entry) => entry.key === "VERSION")?.value;
    const projects = vars.find((entry) => entry.key === PROJECTS_KEY)?.value;
    // A list saved by hand still never carries the guard onto a release it
    // stops at boot.
    if (projects !== undefined)
        return [...writes, ...(await unfitInSaved(projects, software, version, once))];
    // Polaris's anti-cheat comes off software or a release its build does not
    // load on, from the list as the login's own writes above leave it.
    if (!software && !version) return writes;
    const current = await once();
    const nextSoftware = software || (current.get(SOFTWARE_KEY) ?? "");
    const nextVersion = version ?? current.get("VERSION") ?? "";
    // Each jar Polaris put on the list comes off the same way, in turn, from the
    // list as the writes before it leave it.
    const mods = (list: readonly { key: string; value: string }[]): string =>
        list.find((entry) => entry.key === polarisLogin.MODS_KEY)?.value ??
        current.get(polarisLogin.MODS_KEY) ??
        "";
    const afterAnticheat = overlay(
        writes,
        anticheatMovedTo(current, nextSoftware, nextVersion, mods(writes))
    );
    // The plugin the server's sounds hold.
    const afterSounds = overlay(
        afterAnticheat,
        soundsMovedTo(current, nextSoftware, nextVersion, mods(afterAnticheat))
    );
    // Symbiote, off a release it does not load on.
    const afterSymbiote = overlay(
        afterSounds,
        symbioteMovedTo(nextSoftware, nextVersion, mods(afterSounds))
    );
    // A move onto a modpack drops the plugin seed: the pack brings its own mods,
    // and LuckPerms left on the list resolves to a modded build that kicks every
    // player on NeoForge 1.21.1.
    if (!software || !isModpackType(software)) return afterSymbiote;
    const listed =
        afterSymbiote.find((entry) => entry.key === PROJECTS_KEY)?.value ??
        current.get(PROJECTS_KEY) ??
        "";
    const cleaned = withoutOptionalSeed(listed);
    return cleaned === listed
        ? afterSymbiote
        : overlay(afterSymbiote, new Map([[PROJECTS_KEY, cleaned]]));
}

/** The saved list without a guard its software and release cannot load, as a
 *  write over it, or nothing when it carries none. */
async function unfitInSaved(
    projects: string,
    software: string | undefined,
    version: string | undefined,
    readEnv: () => Promise<ReadonlyMap<string, string>>
): Promise<{ key: string; value: string }[]> {
    const listed = parseProjectList(projects).some((entry) =>
        JOIN_GUARD_SLUGS.includes(slugOf(entry))
    );
    if (!listed) return [];
    const current = software && version !== undefined ? null : await readEnv();
    const cleaned = unfitGuardRemoved(
        projects,
        software || (current?.get(SOFTWARE_KEY) ?? ""),
        version ?? current?.get(VERSION_KEY) ?? ""
    );
    return cleaned === null ? [] : [{ key: PROJECTS_KEY, value: cleaned }];
}

/** A list of writes with these keys written over, or as it was for none. */
function overlay(
    writes: readonly { key: string; value: string }[],
    over: ReadonlyMap<string, string> | null
): { key: string; value: string }[] {
    if (over === null) return [...writes];
    return [
        ...writes.filter((entry) => !over.has(entry.key)),
        ...[...over].map(([key, value]) => ({ key, value }))
    ];
}

async function loginGuardForSave(
    vars: readonly { key: string; value: string }[],
    readEnv: () => Promise<ReadonlyMap<string, string>>
): Promise<{ key: string; value: string }[]> {
    const saved = new Map(vars.map((entry) => [entry.key, entry.value]));
    const software = saved.get(SOFTWARE_KEY);
    const version = saved.get("VERSION");
    if ((!software && !version) || saved.has(PROJECTS_KEY)) return [];

    const current = await readEnv();
    const nextSoftware = software || (current.get(SOFTWARE_KEY) ?? "");
    const nextVersion = version ?? current.get("VERSION") ?? "";
    const mod = polarisLogin.modMovedTo(current, nextSoftware, nextVersion);
    if (mod !== null) {
        const after = new Map([...current, ...mod]);
        const projects = polarisLogin.loginOn(after)
            ? null
            : withJoinGuardOn(current.get(PROJECTS_KEY) ?? "", nextSoftware, nextVersion);
        const writes = [...mod].map(([key, value]) => ({ key, value }));
        return projects === null || projects === (current.get(PROJECTS_KEY) ?? "")
            ? writes
            : [...writes, { key: PROJECTS_KEY, value: projects }];
    }
    if (polarisLogin.loginOn(current)) return [];
    const moved = guardMovedTo(current.get(PROJECTS_KEY) ?? "", nextSoftware, nextVersion);
    return moved === null ? [] : [{ key: PROJECTS_KEY, value: moved }];
}

/**
 * A server's environment as a template should remember it.
 *
 * Polaris login belongs to the server it was switched on for - its id and token
 * are that server's, and a template never copies them - so a template made from
 * such a server would otherwise hand the next one the jar. The jar comes off and
 * no project guard goes on in its place: the password is opt-in, and a server
 * built from the template is turned on from its own card. Polaris's
 * anti-cheat is the same: its switch and token are that server's, so its jar is
 * not carried either, and a server built from the template gets it the way any
 * new one does. Symbiote too: it is downloaded through that server's own pack
 * link, which answers only while that server lists it.
 */
export function guardAsTemplate(env: ReadonlyMap<string, string>): Map<string, string> {
    const copy = new Map(env);
    const mods = env.get(polarisLogin.MODS_KEY);
    if (mods !== undefined && withoutAnticheatBuild(env) !== mods) {
        copy.set(polarisLogin.MODS_KEY, withoutAnticheatBuild(env));
    }
    const carried = copy.get(polarisLogin.MODS_KEY);
    if (carried !== undefined && hasSymbiote(carried)) {
        copy.set(polarisLogin.MODS_KEY, withoutSymbiote(carried));
    }
    // The plugin the sounds put on a server is that server's, like its token.
    if (soundsHoldPlugin(env) && !polarisLogin.loginOn(env)) {
        copy.set(
            polarisLogin.MODS_KEY,
            polarisLogin.withoutMod(copy.get(polarisLogin.MODS_KEY) ?? "")
        );
    }
    copy.delete(SOUNDS_KEY);
    if (!polarisLogin.loginOn(env)) return copy;
    copy.set(polarisLogin.MODS_KEY, polarisLogin.withoutMod(copy.get(polarisLogin.MODS_KEY) ?? ""));
    copy.set(
        PROJECTS_KEY,
        withJoinGuard(
            env.get(PROJECTS_KEY) ?? "",
            env.get(SOFTWARE_KEY) ?? "",
            env.get(VERSION_KEY) ?? ""
        )
    );
    return copy;
}
