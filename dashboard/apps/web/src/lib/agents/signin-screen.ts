/**
 * Reading a sign-in's terminal: what is on it, and how far the login has got.
 *
 * Pure, so every rule below is asserted against text a real login printed
 * rather than against a container this machine cannot start.
 *
 * What it lifts out is what the vendor's CLI prints for the person to act on -
 * the address to open, the one-time code to type there, the line that says who
 * signed in - and, for a login whose result is a token printed on the screen,
 * that token. Only ever what was actually printed, in a shape a real login was
 * seen to print: a field that did not parse is null, never a guess.
 */

import { SIGNIN_COLS } from "./session-commands";

/** Written by the boot script once the tmux session exists. Until it does the
 *  screen is not read at all: tmux is still being installed, or the login has
 *  not been started in it yet, and either way the only thing a capture could
 *  print is tmux's own complaint about it. */
export const SIGNIN_READY_FILE = "/tmp/polaris-signin-ready";

/** Printed by the boot script after the login command returns, followed by its
 *  exit status. Read here and never shown. */
export const SIGNIN_EXIT_MARKER = "polaris-signin-exit";

/** A line the container wrote about itself rather than the login: tmux not
 *  installed yet, no tmux server yet, and the job-control notice an
 *  interactive shell without a terminal prints. */
const NOISE = [
    /tmux: not found/,
    /no server running on /,
    /error connecting to \/tmp\/tmux-/,
    /can't find session/,
    /can't access tty; job control turned off/
];

const EXIT_LINE = new RegExp(`^${SIGNIN_EXIT_MARKER} (\\d{1,3})$`);

/** Whether a line is the container talking about itself. */
export function isContainerNoise(line: string): boolean {
    return NOISE.some((pattern) => pattern.test(line));
}

/**
 * A row the login drew, then drew again from its start.
 *
 * A CLI that redraws its output (a spinner, a status line rewritten in place)
 * moves the cursor back and writes the same sentence over the row it already
 * wrote. tmux keeps that row's "wrapped" flag from the first write, so the
 * joined capture is the first, partial copy glued to the complete second one:
 * "visit https://github.com/login/de To authenticate, visit
 * https://github.com/login/device ...". When everything before a later
 * occurrence of the line's own opening is a prefix of what follows it, the
 * later copy is the line.
 */
function collapseRestart(line: string): string {
    const head = line.slice(0, 12);
    if (head.trim().length < 8) return line;
    for (let at = line.indexOf(head, 1); at > 0; at = line.indexOf(head, at + 1)) {
        const before = line.slice(0, at).trimEnd();
        const after = line.slice(at);
        if (after.startsWith(before)) return collapseRestart(after);
    }
    return line;
}

/**
 * The tail of an earlier row left behind by a shorter line written over it.
 *
 * A line rewritten without clearing to the end of the row keeps whatever was
 * past its own end: "... the code 37FB-F903 manually.ice and enter code
 * 37FB-F903". Recognized only narrowly - glued straight onto the end of a
 * sentence, at least eight characters with a space inside, and exactly the
 * ending of a line printed ABOVE this one - so ordinary text that happens to
 * end the same way as another line ("Saved. Press Enter to continue") is left
 * alone.
 */
function stripResidue(line: string, above: readonly string[]): string {
    for (let start = 1; start <= line.length - 8; start++) {
        const tail = line.slice(start);
        if (!tail.includes(" ") || /\s/.test(tail[0]!) || !/[.!?)\]]/.test(line[start - 1]!)) continue;
        if (above.some((other) => other.length > tail.length && other.endsWith(tail))) {
            return line.slice(0, start);
        }
    }
    return line;
}

/** A sign-in's screen, cleaned, and the login command's exit status once it
 *  has one. */
export interface CleanScreen {
    readonly screen: string;
    readonly exitCode: number | null;
}

/**
 * What a capture shows a person.
 *
 * Container noise and the exit marker are taken out, redrawn rows are put back
 * to the line they were, and trailing blank rows - most of an eighty-by-thirty
 * pane on a login that printed five lines - are dropped.
 */
export function cleanSigninScreen(raw: string): CleanScreen {
    let exitCode: number | null = null;
    const kept: string[] = [];
    for (const original of raw.replace(/\r/g, "").split("\n")) {
        const line = original.trimEnd();
        const exit = EXIT_LINE.exec(line.trim());
        if (exit) {
            exitCode = Number(exit[1]);
            continue;
        }
        if (isContainerNoise(line)) continue;
        kept.push(stripResidue(collapseRestart(line), kept).trimEnd());
    }
    // A bare prompt at the bottom is a shell left behind, not the login's.
    while (kept.length > 0 && /^\s*[$#]?\s*$/.test(kept[kept.length - 1]!)) kept.pop();
    return { screen: kept.join("\n"), exitCode };
}

/**
 * The one-time code a device-code login printed, or null.
 *
 * GitHub's look like `37FB-F903`: two groups of letters and digits joined by a
 * hyphen. Taken only from a line that mentions a code, or from the line right
 * under one (a CLI that prints the code on a line of its own), so a version
 * string or a hash on the screen is never offered as something to type. The
 * last one wins: a code that expired and was replaced is replaced here too.
 */
export function deviceCodeIn(screen: string): string | null {
    const lines = screen.split("\n");
    let found: string | null = null;
    let previous = "";
    for (const line of lines) {
        const context = /\bcode\b/i.test(line) || /\bcode\b/i.test(previous);
        if (context) {
            const match = /(?<![A-Za-z0-9-])[A-Z0-9]{4,8}-[A-Z0-9]{4,8}(?![A-Za-z0-9-])/.exec(line);
            if (match) found = match[0];
        }
        if (line.trim()) previous = line;
    }
    return found;
}

/** The account a login said it signed in as, from the line GitHub's CLI prints
 *  ("Signed in successfully as FJRG2007."), or null. */
export function signedInAsIn(screen: string): string | null {
    const match = /Signed in successfully as ([A-Za-z0-9](?:[A-Za-z0-9-]{0,38}))/.exec(screen);
    return match?.[1] ?? null;
}

/** A question on the screen that Polaris answers for the person. */
export interface SigninAutoAnswer {
    /** The prompt exactly as the CLI prints it. */
    readonly prompt: string;
    readonly reply: string;
}

/**
 * The reply owed to the prompt the login is waiting on, or null.
 *
 * Only when the prompt is the last thing on the screen with nothing typed after
 * it: once the reply has been echoed the line no longer ends with the prompt,
 * so a poll that reads the screen again does not answer twice.
 */
export function pendingAutoAnswer(
    screen: string,
    answers: readonly SigninAutoAnswer[]
): string | null {
    const last = screen
        .split("\n")
        .map((line) => line.trimEnd())
        .filter((line) => line.length > 0)
        .pop();
    if (!last) return null;
    return answers.find((answer) => last.endsWith(answer.prompt))?.reply ?? null;
}

/** An address in a terminal: http(s), up to the first character no address
 *  carries unencoded, or a border a box-drawing tool put around it. */
const URL_RUN = /https?:\/\/[^\s"'<>`│┃║|]+/g;
/** What a sentence leaves stuck to the end of an address. */
const TRAILING = /[.,;:!?)\]}]+$/;
/** A box's side, and the room inside it, on either edge of a row. */
const BORDER_END = /\s*[│┃║|]?\s*$/;
const BORDER_START = /^\s*[│┃║|]?\s*/;
/** The start of a continuation row: nothing but address characters. */
const URL_PIECE = /^[^\s"'<>`│┃║|]+/;
/** How close to the right edge a row has to end for its address to have been
 *  broken there: a box's border and padding take the last few columns. */
const EDGE_SLACK = 4;
/** Words in an address that make it the one a login is asking to be opened,
 *  rather than a documentation or status link printed beside it. */
const SIGNIN_HINT = /log-?in|sign-?in|oauth|auth|device|challenge|authori[sz]e|verify|code=|token/i;

/**
 * Every address on a sign-in's screen, whole.
 *
 * tmux's joined capture already mends a line the terminal itself wrapped. What
 * it cannot mend is a tool that breaks its own text at the width it was given
 * (a TUI wrapping a paragraph, a box drawn around it): those rows end in a hard
 * line break, so a three-hundred-character sign-in address arrives as four
 * pieces and the first piece alone is a page that answers with an error. An
 * address that runs to the right edge of its row is continued with the next
 * row's leading run of address characters, row after row, while each row is
 * full.
 */
export function urlsIn(screen: string, cols = SIGNIN_COLS): string[] {
    const lines = screen.split("\n");
    const found: string[] = [];
    for (let index = 0; index < lines.length; index++) {
        const line = lines[index]!;
        for (const match of line.matchAll(URL_RUN)) {
            let url = match[0];
            let content = line.replace(BORDER_END, "");
            let end = match.index + match[0].length;
            let next = index + 1;
            // Continued only from the last thing on a row that reaches its edge.
            while (end === content.length && content.length >= cols - EDGE_SLACK && next < lines.length) {
                const row = lines[next]!;
                const rest = row.replace(BORDER_START, "");
                const piece = URL_PIECE.exec(rest)?.[0];
                if (!piece) break;
                url += piece;
                content = row.replace(BORDER_END, "");
                end = row.length - rest.length + piece.length;
                next += 1;
            }
            const trimmed = url.replace(TRAILING, "");
            if (trimmed.length > "https://".length) found.push(trimmed);
        }
    }
    return found;
}

/**
 * The address a login wants opened, or null.
 *
 * Not per vendor: of the addresses on the screen, the latest one that reads like
 * a sign-in, else the latest one. Latest because the screen is read top to
 * bottom as the login goes, and a login that printed a second address - a fresh
 * code, a retry - wants the second; sign-in-like because a tool may print its
 * documentation or status page next to the one that matters.
 */
export function signinUrlIn(screen: string, cols = SIGNIN_COLS): string | null {
    const urls = urlsIn(screen, cols);
    return urls.filter((url) => SIGNIN_HINT.test(url)).pop() ?? urls.pop() ?? null;
}

/** How far a login has got, from its screen. */
export interface SigninProgress {
    readonly screen: string;
    readonly url: string | null;
    readonly code: string | null;
    readonly signedInAs: string | null;
    readonly exitCode: number | null;
    /** The login says it worked: a success line, or the command exiting 0. */
    readonly finished: boolean;
    /** The tool refused to start the login for a reason the person can fix. */
    readonly refusal: SigninRefusal | null;
}

/** A prerequisite a login tool refuses without, by what the person has to do. */
export type SigninRefusal = "device-code-disabled";

/**
 * Codex (seen 2026-12): the device flow is off by default in ChatGPT and the CLI
 * ends with "Enable device code sign-in for Codex, Excel, PowerPoint, and Word
 * in ChatGPT Security Settings, then run ...". The wording is matched loosely,
 * across the line breaks the terminal's width puts in it.
 */
const DEVICE_CODE_DISABLED = /device[\s-]*code\s+sign-?\s*in[\s\S]{0,160}security\s+settings/i;

export function signinRefusalIn(screen: string): SigninRefusal | null {
    return DEVICE_CODE_DISABLED.test(screen) ? "device-code-disabled" : null;
}

export function readSigninScreen(raw: string): SigninProgress {
    const { screen, exitCode } = cleanSigninScreen(raw);
    const signedInAs = signedInAsIn(screen);
    return {
        screen,
        url: signinUrlIn(screen),
        code: deviceCodeIn(screen),
        signedInAs,
        exitCode,
        finished: signedInAs !== null || exitCode === 0,
        refusal: signinRefusalIn(screen)
    };
}

/**
 * A token a login prints as its result, by the credential it is.
 *
 * `claude setup-token` ends like this (seen 2026-11-13, Claude Code 2.1.323),
 * the token broken across lines wherever the terminal's width fell:
 *
 *      Your OAuth token (valid for 1 year):
 *
 *      sk-ant-oat01-EW5S...
 *      kOAe...QAA
 *
 *      Store this token securely. You won't be able to see it again.
 *
 * `start` is how the token begins and `alphabet` the characters it is made of,
 * so the pieces after the first line are joined only while they are nothing but
 * token, and the blank line under it ends it.
 */
export interface ScreenToken {
    readonly start: string;
    readonly alphabet: RegExp;
    /** The whole token, once joined: anything else is not one. */
    readonly shape: RegExp;
}

export const SCREEN_TOKENS: Readonly<Record<string, ScreenToken>> = {
    CLAUDE_CODE_OAUTH_TOKEN: {
        start: "sk-ant-oat",
        alphabet: /^[A-Za-z0-9_-]+$/,
        shape: /^sk-ant-oat\d{2}-[A-Za-z0-9_-]{40,}$/
    }
};

/** Whether this credential's login prints its token on the screen. */
export function hasScreenToken(env: string): boolean {
    return env in SCREEN_TOKENS;
}

/**
 * The token a login printed, or null while it has not printed a whole one.
 *
 * The last one on the screen wins, as with a device code: a login run twice in
 * the same terminal leaves the old one above the new.
 */
export function screenTokenIn(env: string, screen: string): string | null {
    const token = SCREEN_TOKENS[env];
    if (!token) return null;
    const lines = screen.split("\n").map((line) => line.trim());
    let found: string | null = null;
    for (let at = 0; at < lines.length; at += 1) {
        const first = lines[at]!;
        if (!first.startsWith(token.start) || !token.alphabet.test(first)) continue;
        let value = first;
        for (let next = at + 1; next < lines.length; next += 1) {
            const piece = lines[next]!;
            if (!piece || !token.alphabet.test(piece)) break;
            value += piece;
        }
        if (token.shape.test(value)) found = value;
    }
    return found;
}

/**
 * Whether any of a tool's ready markers is on the screen. Plain substrings, as
 * the tool prints them: a marker is a few words of its first screen, and an
 * empty list never matches, so a tool with no known marker is never typed into
 * on a guess.
 */
export function screenShowsAny(screen: string, markers: readonly string[]): boolean {
    return markers.some((marker) => marker.length > 0 && screen.includes(marker));
}
