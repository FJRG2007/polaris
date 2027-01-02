/**
 * Reading the command line.
 *
 * Node's own `parseArgs`, strict: an option nobody defined is an error naming
 * it, not something silently ignored - `plr service deploy web --folow` should not
 * deploy without following. Every option is global; a command reads the ones
 * that mean something to it.
 */

import { usage } from "./errors.js";
import { parseArgs } from "node:util";

export interface Flags {
    readonly json: boolean;
    readonly follow: boolean;
    readonly browserless: boolean;
    readonly help: boolean;
    readonly version: boolean;
    /** Answers yes to the one question the CLI asks (`plr cli uninstall`). */
    readonly yes: boolean;
    /** `plr env set|rm`: redeploy the service so it picks the change up. */
    readonly restart: boolean;
    /** `plr env set`: store the value as plain rather than secret. */
    readonly plain: boolean;
    /** `plr env set`: read the value from this file instead of a prompt or stdin. */
    readonly fromFile?: string;
    readonly url?: string;
    readonly profile?: string;
    readonly tail?: number;
    /** `plr run`: the repository, as owner/name. */
    readonly repo?: string;
    /** `plr run`: which coding agent runs it. */
    readonly agent?: string;
    /** `plr run`: the session's title. */
    readonly title?: string;
    /** `plr run`: the model, as provider/model. */
    readonly model?: string;
    /** `plr run`: prompt this session instead of starting one. */
    readonly continue?: string;
    /** `plr run`: "json" prints every frame as a line of JSON. */
    readonly format?: "default" | "json";
    /** `plr run`: Claude Code's headless output - the answer as text, one
     *  result object (json), or a message per line (stream-json). */
    readonly outputFormat?: OutputFormat;
    /** `plr run`: the same as --continue, under Claude Code's name for it. */
    readonly resume?: string;
    /** `plr run`: leave it to finish on its own, and how its work ends. */
    readonly finish?: FinishMode;
    /** `plr run`: end the session once the run is over. */
    readonly stop: boolean;
    /** `plr terminal`: which terminal - a local instance id or a Polaris one. */
    readonly instance?: string;
    /** `plr terminal run`: the window, tab and pane acted on - `active`, an
     *  index, or an id. */
    readonly window?: string;
    readonly tab?: string;
    readonly pane?: string;
    /** `plr terminal run`: the action's parameters, as a JSON object. */
    readonly params?: string;
    /** `plr share`: carry raw TCP or UDP instead of HTTP. */
    readonly tcp: boolean;
    readonly udp: boolean;
    /** `plr share`: the share's name (the first label of its address). */
    readonly name?: string;
    /** `plr share`: ask for a password visitors must type (never on the command line). */
    readonly password: boolean;
    /** `plr share`: only members of an organization, signed in to Polaris. */
    readonly orgOnly: boolean;
    /** `plr share`: which organization, when you are in more than one. */
    readonly org?: string;
    /** `plr share`: anybody with the address, on purpose. */
    readonly public: boolean;
    /** `plr share`: how long it lasts, e.g. 30m, 2h, 7d. */
    readonly expires?: string;
    /** `plr share`: keep it after this command ends, until stopped or expired. */
    readonly keep: boolean;
    /** `plr share`: the public server, by id; this Polaris's own machine otherwise. */
    readonly server?: string;
}

/** `--output-format`, as `claude -p` takes it (https://code.claude.com/docs/en/headless). */
export const OUTPUT_FORMATS = ["text", "json", "stream-json"] as const;
export const FINISH_MODES = ["branch", "pull", "merge"] as const;
export type FinishMode = (typeof FINISH_MODES)[number];
export type OutputFormat = (typeof OUTPUT_FORMATS)[number];

export interface Parsed {
    /** The command and its arguments, e.g. ["logs", "shop/web"]. */
    readonly positionals: readonly string[];
    readonly flags: Flags;
}

const OPTIONS = {
    json: { type: "boolean" },
    follow: { type: "boolean", short: "f" },
    browserless: { type: "boolean" },
    help: { type: "boolean", short: "h" },
    version: { type: "boolean", short: "v" },
    yes: { type: "boolean", short: "y" },
    restart: { type: "boolean" },
    plain: { type: "boolean" },
    "from-file": { type: "string" },
    url: { type: "string" },
    profile: { type: "string", short: "p" },
    tail: { type: "string", short: "n" },
    repo: { type: "string" },
    agent: { type: "string" },
    title: { type: "string" },
    model: { type: "string", short: "m" },
    continue: { type: "string", short: "c" },
    format: { type: "string" },
    "output-format": { type: "string" },
    resume: { type: "string", short: "r" },
    finish: { type: "string" },
    stop: { type: "boolean" },
    instance: { type: "string" },
    window: { type: "string" },
    tab: { type: "string" },
    pane: { type: "string" },
    params: { type: "string" },
    tcp: { type: "boolean" },
    udp: { type: "boolean" },
    name: { type: "string" },
    password: { type: "boolean" },
    "org-only": { type: "boolean" },
    org: { type: "string" },
    public: { type: "boolean" },
    expires: { type: "string" },
    keep: { type: "boolean" },
    server: { type: "string" }
} as const;

/** The largest tail the server accepts. */
export const MAX_TAIL = 5000;

export function parse(argv: readonly string[]): Parsed {
    let values: Record<string, string | boolean | undefined>;
    let positionals: string[];
    try {
        ({ values, positionals } = parseArgs({
            args: [...argv],
            options: OPTIONS,
            allowPositionals: true,
            strict: true
        }));
    } catch (caught) {
        throw usage(
            caught instanceof Error ? caught.message : "That option is not one this CLI knows."
        );
    }

    let tail: number | undefined;
    if (typeof values.tail === "string") {
        tail = Number(values.tail);
        if (!Number.isInteger(tail) || tail < 1 || tail > MAX_TAIL) {
            throw usage(`--tail takes a whole number from 1 to ${MAX_TAIL}.`);
        }
    }
    if (values.format !== undefined && values.format !== "default" && values.format !== "json")
        throw usage("--format takes default or json.");
    const outputFormat = values["output-format"];
    if (outputFormat !== undefined && !(OUTPUT_FORMATS as readonly unknown[]).includes(outputFormat))
        throw usage(`--output-format takes ${OUTPUT_FORMATS.join(", ")}.`);
    if (outputFormat !== undefined && values.format !== undefined)
        throw usage("Use --output-format or --format, not both.");
    const finish = FINISH_MODES.find((mode) => mode === values.finish);
    if (values.finish !== undefined && !finish)
        throw usage(`--finish takes ${FINISH_MODES.join(", ")}.`);
    if (values.resume !== undefined && values.continue !== undefined)
        throw usage("--resume and --continue are the same option: give one.");
    for (const name of ["url", "profile", "from-file", "repo", "agent", "title", "model", "continue", "resume", "instance", "window", "tab", "pane", "params"] as const) {
        if (values[name] === "") throw usage(`--${name} needs a value.`);
    }

    return {
        positionals,
        flags: {
            json: values.json === true,
            follow: values.follow === true,
            browserless: values.browserless === true,
            help: values.help === true,
            version: values.version === true,
            yes: values.yes === true,
            restart: values.restart === true,
            plain: values.plain === true,
            fromFile: typeof values["from-file"] === "string" ? values["from-file"] : undefined,
            url: typeof values.url === "string" ? values.url : undefined,
            profile: typeof values.profile === "string" ? values.profile : undefined,
            tail,
            repo: typeof values.repo === "string" ? values.repo : undefined,
            agent: typeof values.agent === "string" ? values.agent : undefined,
            title: typeof values.title === "string" ? values.title : undefined,
            model: typeof values.model === "string" ? values.model : undefined,
            continue: typeof values.continue === "string" ? values.continue : undefined,
            format: values.format === "json" || values.format === "default" ? values.format : undefined,
            outputFormat: typeof outputFormat === "string" ? (outputFormat as OutputFormat) : undefined,
            resume: typeof values.resume === "string" ? values.resume : undefined,
            finish,
            stop: values.stop === true,
            instance: typeof values.instance === "string" ? values.instance : undefined,
            window: typeof values.window === "string" ? values.window : undefined,
            tab: typeof values.tab === "string" ? values.tab : undefined,
            pane: typeof values.pane === "string" ? values.pane : undefined,
            params: typeof values.params === "string" ? values.params : undefined,
            tcp: values.tcp === true,
            udp: values.udp === true,
            name: typeof values.name === "string" ? values.name : undefined,
            password: values.password === true,
            orgOnly: values["org-only"] === true,
            org: typeof values.org === "string" ? values.org : undefined,
            public: values.public === true,
            expires: typeof values.expires === "string" ? values.expires : undefined,
            keep: values.keep === true,
            server: typeof values.server === "string" ? values.server : undefined
        }
    };
}

/**
 * A Polaris address as typed, made into the one form it is stored in: an
 * origin with no trailing slash. `polaris.example.com` gets https:// in front;
 * anything that is not http(s), or carries a path, query or credentials, is
 * refused rather than guessed at.
 */
export function normalizeUrl(typed: string): string {
    const trimmed = typed.trim();
    const withScheme = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
    let url: URL;
    try {
        url = new URL(withScheme);
    } catch {
        throw usage(
            `"${typed}" is not an address. Use the one you open Polaris at, e.g. https://polaris.example.com`
        );
    }
    if (url.protocol !== "https:" && url.protocol !== "http:")
        throw usage("The address must start with https:// (or http:// on a network you trust).");
    if (url.username || url.password)
        throw usage("Leave the user name and password out of the address; plr login signs you in.");
    if ((url.pathname !== "/" && url.pathname !== "") || url.search || url.hash) {
        throw usage(`Use the address Polaris answers at, without a path: ${url.origin}`);
    }
    return url.origin;
}
