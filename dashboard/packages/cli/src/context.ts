/**
 * Everything a command reaches outside itself, in one object.
 *
 * The real one is built by `main`; a test builds one with an in-memory terminal,
 * a stub `fetch` and a fake keychain, so a command can be run end to end without
 * a network, a browser or a real credential store.
 */

import { hostname } from "node:os";
import { CliError } from "./errors.js";
import { normalizeUrl, type Flags } from "./args.js";
import type { Connection, Fetch } from "./api.js";
import { readSecret } from "./secret-input.js";
import { secrets, type Secrets } from "./secrets.js";
import { canOpenBrowser, openBrowser } from "./browser.js";
import { timed } from "./timing.js";
import { clackUi, type Ui } from "./ui.js";
import { configDir, currentHost, type Host } from "./paths.js";
import { learnInstance, RELEARN_MS } from "../../core/src/instance-fallback.js";
import { loadConfig, profileNameSchema, saveConfig, type Profile } from "./config.js";

export interface Io {
    out(text: string): void;
    err(text: string): void;
    /** Whether a person is at the other end, to be asked things and shown progress. */
    readonly interactive: boolean;
}

export interface Context {
    readonly host: Host;
    readonly configDir: string;
    readonly secrets: Secrets;
    readonly fetch: Fetch;
    readonly io: Io;
    /** Open a page; false when there was no browser to open it in. */
    openBrowser(url: string): Promise<boolean>;
    canOpenBrowser(): boolean;
    sleep(ms: number): Promise<void>;
    /** Ask one question; null when nobody can answer it. */
    prompt(question: string): Promise<string | null>;
    /** A value that must not be seen: a prompt that does not echo, or stdin when
     *  something is piped in. Null when it was abandoned or too large. */
    readSecret(question: string): Promise<string | null>;
    machineName(): string;
    /** The framed prompts, when a person is at the terminal (`ui.ts` decides
     *  per command whether to use them). Absent where nobody can be asked. */
    readonly ui?: () => Promise<Ui>;
}

/** The context of this process. */
export function processContext(): Context {
    const host = currentHost();
    const dir = configDir(host);
    const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
    return {
        host,
        configDir: dir,
        secrets: secrets(host, dir),
        fetch,
        io: {
            out: (text) => void process.stdout.write(text),
            err: (text) => void process.stderr.write(text),
            interactive
        },
        openBrowser: (url) => openBrowser(host, url),
        canOpenBrowser: () => canOpenBrowser(host),
        sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
        async prompt(question) {
            if (!interactive) return null;
            const { createInterface } = await import("node:readline/promises");
            const reader = createInterface({ input: process.stdin, output: process.stdout });
            try {
                return (await reader.question(question)).trim();
            } finally {
                reader.close();
            }
        },
        readSecret,
        machineName: () => hostname(),
        ui: interactive ? clackUi : undefined
    };
}

/** A signed-in connection, and the profile behind it (null when it came from
 *  POLARIS_TOKEN). */
export interface Session {
    readonly connection: Connection;
    readonly profileName: string | null;
    readonly profile: Profile | null;
}

/** Which profile a command means: --profile, then POLARIS_PROFILE, then the one
 *  `plr login` or `plr profile use` last chose. */
export function chosenProfileName(
    context: Context,
    flags: Flags,
    current: string | null
): string | null {
    const name = flags.profile ?? context.host.env.POLARIS_PROFILE ?? current;
    if (name === null || name === undefined) return null;
    const checked = profileNameSchema.safeParse(name);
    if (!checked.success)
        throw new CliError(`"${name}" is not a profile name. plr profile list shows yours.`, 2);
    return checked.data;
}

/**
 * The sign-in a command acts with.
 *
 * `POLARIS_TOKEN` (with `POLARIS_URL`) wins over every profile, the way a CI job
 * passes a key it was given. `POLARIS_PROJECT` is a CI job with no key, which shows
 * its own identity instead. Otherwise the chosen profile's token is read from
 * wherever `plr login` put it.
 */
export async function requireSession(context: Context, flags: Flags): Promise<Session> {
    const env = context.host.env;
    if (env.POLARIS_TOKEN) {
        const url = flags.url ?? env.POLARIS_URL;
        if (!url)
            throw new CliError(
                "POLARIS_TOKEN is set, so POLARIS_URL (or --url) has to say which Polaris it is for.",
                2
            );
        return {
            connection: { url: normalizeUrl(url), token: env.POLARIS_TOKEN },
            profileName: null,
            profile: null
        };
    }
    if (env.POLARIS_PROJECT && !flags.profile) {
        const typed = flags.url ?? env.POLARIS_URL;
        if (!typed)
            throw new CliError(
                "POLARIS_PROJECT is set, so POLARIS_URL (or --url) has to say which Polaris it is on.",
                2
            );
        const url = normalizeUrl(typed);
        const { ciToken } = await import("./ci.js");
        const token = await ciToken(url, env.POLARIS_PROJECT.trim(), env, context.fetch);
        return { connection: { url, token }, profileName: null, profile: null };
    }

    const config = await loadConfig(context.configDir);
    const name = chosenProfileName(context, flags, config.current);
    if (!name)
        throw new CliError("Not signed in. Run plr login --url https://your-polaris-address");
    const profile = config.profiles[name];
    if (!profile)
        throw new CliError(
            `There is no profile named "${name}". plr profile list shows yours; plr login adds one.`
        );
    const token = await timed(`sign-in read from the ${profile.storage}`, () =>
        context.secrets.read(name, profile.storage)
    );
    if (!token) {
        throw new CliError(
            `The sign-in for "${name}" is missing from the ${profile.storage === "keychain" ? "keychain" : "credentials file"}. Run plr login --profile ${name}.`
        );
    }
    const current = await relearnInstance(context, name, profile);
    return {
        connection: { url: current.url, token, instance: current.instance ?? null },
        profileName: name,
        profile: current
    };
}

/** How long asking the usual address who it is may hold up a command. */
const RELEARN_TIMEOUT_MS = 5_000;

/**
 * Ask the profile's address who it is again once a day, so a local address that
 * moved - or a profile signed in before Polaris described itself - catches up.
 * Asked over `url` only; when it does not answer, what was learned before is kept
 * and the next ask waits another day.
 */
async function relearnInstance(context: Context, name: string, profile: Profile): Promise<Profile> {
    const learnedAt = Date.parse(profile.instanceLearnedAt ?? profile.signedInAt);
    if (Date.now() - learnedAt < RELEARN_MS) return profile;
    const instance = await learnInstance(profile.url, context.fetch, RELEARN_TIMEOUT_MS);
    const next: Profile = {
        ...profile,
        instance: instance ?? profile.instance ?? null,
        instanceLearnedAt: new Date().toISOString()
    };
    try {
        const config = await loadConfig(context.configDir);
        const saved = config.profiles[name];
        if (!saved || saved.url !== profile.url) return next;
        const { instance: learned, instanceLearnedAt } = next;
        await saveConfig(context.configDir, {
            ...config,
            profiles: {
                ...config.profiles,
                [name]: { ...saved, instance: learned, instanceLearnedAt }
            }
        });
    } catch {
        // Not kept; asked again on the next command.
    }
    return next;
}
