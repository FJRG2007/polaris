/**
 * The command a message starts with, read the same way by every composer and
 * every transcript in Polaris: `/name`, then a space or the end, then what it
 * takes. Claude Code, Discord and Telegram all mark that token so it reads as
 * a command at a glance; this is the one place that decides where it is.
 *
 * Pure, so the textarea composers, the rich editor and the message views all
 * ask it, and the keys that treat the token as one piece can be asserted
 * without a page.
 */

/** A name as it is typed after the slash: a letter, then letters, digits and
 *  `_ - : .` (`plugin:skill`, `apps.web`). A path (`/usr/bin`) is not one,
 *  because a second slash follows the first word. */
const LEADING = /^\/([a-z][a-z0-9_:.-]{0,63})(?=\s|$)/i;

/** The command a text starts with. */
export interface CommandToken {
    /** Without its slash, as written. */
    readonly name: string;
    /** Where the token ends: the slash and the name, nothing after. */
    readonly end: number;
    /** What follows the name, without the space after it. */
    readonly rest: string;
}

/**
 * The command a text starts with, or null. `known` narrows it to the names a
 * surface answers, compared in lower case; without it any `/name` is one, as
 * a transcript reads a message somebody sent as a command.
 */
export function leadingCommand(text: string, known?: (name: string) => boolean): CommandToken | null {
    const found = LEADING.exec(text);
    const name = found?.[1];
    if (!name) return null;
    if (known && !known(name.toLowerCase())) return null;
    const end = name.length + 1;
    return { name, end, rest: text.slice(end).replace(/^\s/, "") };
}

/** What a key does to the text: the new text and where the caret goes. A
 *  `value` equal to the old one only moves the caret. */
export interface TokenEdit {
    readonly value: string;
    readonly caret: number;
}

/**
 * The token as one piece, the way Discord's command pill behaves: Backspace
 * right after it (or Delete right before it) removes the whole command, and
 * the arrows step over it instead of through it. Null when the key is the
 * box's own - a selection, a modifier, the caret anywhere else. In a
 * right-to-left box the arrows swap, as the caret does.
 */
export function tokenKeyEdit(
    value: string,
    token: CommandToken,
    key: string,
    selectionStart: number,
    selectionEnd: number,
    rtl = false
): TokenEdit | null {
    if (selectionStart !== selectionEnd) return null;
    const back = rtl ? "ArrowRight" : "ArrowLeft";
    const forward = rtl ? "ArrowLeft" : "ArrowRight";
    const at = selectionStart;
    const end = token.end;
    // What is left once the command goes: its words, without the space that
    // separated them from it.
    const without = (): TokenEdit => ({ value: value.slice(end).replace(/^ /, ""), caret: 0 });
    if (key === "Backspace" && at === end) return without();
    if (key === "Delete" && at === 0) return without();
    if (key === back && at > 0 && at <= end) return { value, caret: 0 };
    if (key === forward && at < end) return { value, caret: end };
    return null;
}

/** What a command takes, written the way Claude Code's `argument-hint` and
 *  Slack's usage hint are: in brackets, unless it already is. */
export function hintText(hint: string): string {
    const said = hint.trim();
    return /^[[<]/.test(said) ? said : `[${said}]`;
}

/** A `/name` somewhere in a sentence: after the start, a space or an opening
 *  bracket, and ending before a space, the end or punctuation, which is never
 *  part of the name (`run /online.`). A path or a link has no space before its
 *  slash, so neither is one. */
const INLINE = /(^|[\s(])\/([a-z](?:[a-z0-9_:.-]{0,62}[a-z0-9_])?)(?=$|[\s.,!?;:)])/gi;

/** A run of a sentence: words, or a command named in it. */
export interface InlinePart {
    readonly text: string;
    /** The command's name, without its slash, when the run is one. */
    readonly command?: string;
}

/**
 * A sentence cut where it names a command, so a reader can tap one the way
 * Telegram makes `/start` in a message a link. Every `/name` is cut out; which
 * of them a conversation answers is the reader's to decide, and the rest are
 * drawn as the words they were.
 */
export function splitInlineCommands(text: string): InlinePart[] {
    if (!text.includes("/")) return [{ text }];
    const parts: InlinePart[] = [];
    let last = 0;
    for (const found of text.matchAll(INLINE)) {
        const start = (found.index ?? 0) + (found[1]?.length ?? 0);
        const name = found[2] ?? "";
        if (start > last) parts.push({ text: text.slice(last, start) });
        parts.push({ text: `/${name}`, command: name });
        last = start + name.length + 1;
    }
    if (last < text.length) parts.push({ text: text.slice(last) });
    return parts.length > 0 ? parts : [{ text }];
}
