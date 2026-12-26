/**
 * What a mailbox is, worked out rather than fetched.
 *
 * Everything here is pure: given the headers of a message it decides which
 * conversation the message belongs to, what a reply to it is called, what the
 * list should show for it, and which of a person's rules it matches. None of it
 * touches a socket, so all of it can be asserted in a test rather than exercised
 * against somebody's real mail.
 *
 * The one thing worth knowing before changing any of it: a mail client is judged
 * almost entirely on threading. Getting a conversation wrong shows up as a reply
 * that arrives alone in the list, and people notice that long before they notice
 * anything else this file does.
 */

/** One name and address off a header. The name is what the sender wrote, which
 *  is frequently a lie and is never treated as one - it is drawn beside the
 *  address, never instead of it, wherever the difference could matter. */
export interface MailAddress {
    readonly name: string;
    readonly address: string;
}

/** The parts of a message this module reasons about. */
export interface MailEnvelope {
    readonly messageId: string;
    readonly inReplyTo: string;
    /** The References header, already split into ids, oldest first. */
    readonly references: readonly string[];
    readonly subject: string;
    readonly from: readonly MailAddress[];
    readonly to: readonly MailAddress[];
    readonly cc: readonly MailAddress[];
    readonly listId: string;
    readonly sentAt: Date;
}

/**
 * The prefixes a reply or a forward puts in front of a subject, in every
 * language a European mailbox is likely to see one in.
 *
 * Stripping them is what lets a conversation survive somebody replying from a
 * client in another language, which is the ordinary case in any company with an
 * office in two countries. Kept as a pattern rather than a list of two, because
 * "Re: AW: Re: Fwd:" is a real subject line and each layer has to come off.
 */
const REPLY_PREFIX =
    /^\s*(?:(?:re|aw|antw|antwort|sv|vs|vá|odp|ynt|res|r|fwd|fw|wg|tr|rv|enc|doorst|vs|ilt)\s*(?:\[\d+\])?\s*:\s*)+/i;

/** A subject with every reply and forward prefix taken off, collapsed and
 *  lowercased, for comparing two of them. Empty subjects stay empty. */
export function normalizeSubject(subject: string): string {
    return subject.replace(REPLY_PREFIX, "").replace(/\s+/g, " ").trim().toLowerCase();
}

/** What a reply to this is called. Already-replied subjects are not stacked. */
export function replySubject(subject: string): string {
    const bare = subject.replace(REPLY_PREFIX, "").trim();
    return bare ? `Re: ${bare}` : "Re:";
}

/** What a forward of this is called. */
export function forwardSubject(subject: string): string {
    const bare = subject.replace(REPLY_PREFIX, "").trim();
    return bare ? `Fwd: ${bare}` : "Fwd:";
}

/**
 * Every message id this message claims to be part of the same conversation as,
 * oldest first and including its own.
 *
 * References is the authoritative answer and In-Reply-To is the fallback for the
 * clients that never learned to write one. Ids are compared with their angle
 * brackets stripped, because half the world writes them and half does not.
 */
export function conversationIds(envelope: MailEnvelope): readonly string[] {
    const seen = new Set<string>();
    const push = (raw: string) => {
        const id = bareMessageId(raw);
        if (id) seen.add(id);
    };
    for (const reference of envelope.references) push(reference);
    push(envelope.inReplyTo);
    push(envelope.messageId);
    return [...seen];
}

/** A message id with the angle brackets and the whitespace taken off. */
export function bareMessageId(raw: string): string {
    return raw.trim().replace(/^<+/, "").replace(/>+$/, "").trim();
}

/**
 * How far apart two messages can be and still be the same conversation when
 * nothing but the subject says so.
 *
 * Subject matching is the fallback for the mailing lists and ticket systems that
 * rewrite headers, and it is the one that goes wrong: "Invoice" from two
 * different companies six months apart is not a conversation. Twenty-eight days
 * is long enough to hold a thread that goes quiet over a holiday and short
 * enough that a recurring subject starts a new one.
 */
export const SUBJECT_THREAD_WINDOW_MS = 28 * 24 * 60 * 60 * 1000;

/**
 * The keyword a message marked Important carries on the server.
 *
 * `$Important` is the name the clients that have the idea agree on, and the one
 * Gmail's IMAP answers to. Here rather than beside the code that writes it,
 * because the sync that reads it back and the action that sets it must never
 * disagree about the spelling.
 */
export const MAIL_IMPORTANT_KEYWORD = "$Important";

/**
 * The Message-Id a draft's copy on the mail server carries.
 *
 * Polaris keeps a copy of each unsent draft in the server's Drafts folder so
 * other clients can see it, and has to find that copy again to replace or
 * remove it. A uid is not a safe way back - a folder whose uid validity moved
 * would hand the uid to somebody else's message - so the copy is found by this
 * header instead, which names the draft and nothing else. `.invalid` is the
 * domain reserved for names that must never resolve, which is right for a
 * message that is never sent under this id.
 */
export function polarisDraftMessageId(draftId: string): string {
    return `polaris-draft.${draftId}@polaris.invalid`;
}

/** Whether a Message-Id is one of those copies, so sync leaves it out rather
 *  than filing Polaris' own draft into a conversation as a message. */
export function isPolarisDraftMessageId(messageId: string): boolean {
    return /^polaris-draft\.[0-9a-f-]{36}@polaris\.invalid$/i.test(bareMessageId(messageId));
}

/**
 * What a message's Important mark should be after a sync, given the flags the
 * server sent for it.
 *
 * The server is believed when it says a message IS important, always. It is
 * believed when it says nothing only once the folder is known to keep keywords
 * (`keywords`): a folder opened read-only reports no permanent flags, and plenty
 * of servers keep none, so until that is learned the silence is no answer and
 * the mark somebody made here (`held`) stays.
 */
export function importantAfterSync(
    flags: ReadonlySet<string>,
    keywords: boolean,
    held: boolean
): boolean {
    if (flags.has(MAIL_IMPORTANT_KEYWORD)) return true;
    return keywords ? false : held;
}

/** The key a conversation is filed under when its headers name no ancestor.
 *  Never used on its own: it is only reached for after the id match failed. */
export function subjectThreadKey(envelope: MailEnvelope): string | null {
    const subject = normalizeSubject(envelope.subject);
    if (!subject) return null;
    // A mailing list is its own conversation space: two lists can carry the same
    // subject in the same week and they are not the same thread.
    const list = envelope.listId.trim().toLowerCase();
    return list ? `list:${list} ${subject}` : `subject:${subject}`;
}

/**
 * Which of the conversations already on file this message joins.
 *
 * Answered in the order the headers deserve to be believed: an id this message
 * names, then an id that names this message (a reply that arrived before the
 * message it replies to, which happens constantly with mailing lists), then the
 * subject inside the window. Null means it starts one of its own.
 */
export interface ThreadCandidate {
    readonly id: string;
    /** Every message id in the conversation so far, bare. */
    readonly messageIds: readonly string[];
    readonly subjectKey: string | null;
    readonly lastMessageAt: Date;
}

export function threadFor(
    envelope: MailEnvelope,
    candidates: readonly ThreadCandidate[]
): ThreadCandidate | null {
    const ids = new Set(conversationIds(envelope));
    for (const candidate of candidates) {
        if (candidate.messageIds.some((id) => ids.has(id))) return candidate;
    }
    const key = subjectThreadKey(envelope);
    if (!key) return null;
    for (const candidate of candidates) {
        if (candidate.subjectKey !== key) continue;
        const gap = Math.abs(envelope.sentAt.getTime() - candidate.lastMessageAt.getTime());
        if (gap <= SUBJECT_THREAD_WINDOW_MS) return candidate;
    }
    return null;
}

/** An address written the way a header writes it. A name with a comma or a
 *  quote in it is quoted, because otherwise it splits the header in two. */
export function formatAddress(entry: MailAddress): string {
    const name = entry.name.trim();
    if (!name) return entry.address;
    return /[",<>:;@\\[\]]/.test(name)
        ? `"${name.replace(/([\\"])/g, "\\$1")}" <${entry.address}>`
        : `${name} <${entry.address}>`;
}

export function formatAddressList(entries: readonly MailAddress[]): string {
    return entries.map(formatAddress).join(", ");
}

/** What to draw for somebody in a list: their name if they gave one, otherwise
 *  the part of the address before the @, which is closer to a name than the
 *  whole address is. */
export function addressLabel(entry: MailAddress): string {
    const name = entry.name.trim();
    if (name) return name;
    const local = entry.address.split("@")[0] ?? entry.address;
    return local || entry.address;
}

/** What to call somebody where the address is in view as well: their name if
 *  they gave one, otherwise the whole address. Never `addressLabel` there - a
 *  local part drawn where a name goes reads as a name somebody chose, and the
 *  address then sits beside it as though the two were different people. */
export function addressName(entry: MailAddress): string {
    return entry.name.trim() || entry.address;
}

/** Two addresses are the same person when the mailbox is the same, whatever
 *  case either was written in. Sub-addressing is deliberately kept: `a+news@`
 *  is how somebody finds out who sold their address, and folding it away would
 *  throw that answer out. */
export function sameAddress(left: string, right: string): boolean {
    return left.trim().toLowerCase() === right.trim().toLowerCase();
}

/**
 * The line under the subject in the list.
 *
 * Everything a mail server hands over arrives dressed for the journey rather
 * than for a person, and a preview that shows it undressed is the difference
 * between a mail client and a dump. Four things are undone here, and every one
 * of them was visible in the list before it was:
 *
 * - **The transfer encoding.** `=0A`, `=20`, `Mar=C3=ADa`. A part is wrapped in
 *   quoted-printable so it can cross SMTP, and text read without undoing it has
 *   an escape sequence everywhere a person put an accent or a line break.
 * - **The markup.** A message with no plain half leaves tags, `&nbsp;` and
 *   `&#39;` in the line. Entities are resolved rather than deleted, or a
 *   sender's own ampersand disappears out of their sentence.
 * - **The padding.** A marketing preheader is followed by hundreds of invisible
 *   characters - zero-width spaces, joiners, soft hyphens - put there for
 *   exactly one reason: to push everything else out of the preview line every
 *   mail client shows. They come out.
 * - **The quoted history.** The interesting part of a reply is what was added.
 *
 * Safe to run on a line that is already clean, which is what makes it the repair
 * as well as the rule: a preview stored before any of this existed is tidied on
 * its way to the screen, so nobody has to resync a mailbox to stop looking at
 * `=C3=ADa`.
 */
export function snippetFrom(text: string, limit = 200): string {
    const decoded = undoTransferEncoding(text);
    const markup = looksLikeMarkup(decoded);
    const readable = tidy(markup ? stripMarkup(decoded) : decoded);
    // Nothing left is not an answer. It happens to one message shape in
    // particular: the slice is entirely inside a `<head>` whose closing tag is
    // past the end of it, and a head with no end swallows everything after it -
    // which is the right rule for a stylesheet and the wrong one here. A line
    // that reads oddly beats a row with nothing under its subject, so the
    // second attempt keeps everything but the parts that are genuinely not
    // words.
    const collapsed =
        readable || (markup ? tidy(stripMarkup(decoded, { keepUnclosed: true })) : "");
    return collapsed.length > limit ? `${collapsed.slice(0, limit - 1).trimEnd()}…` : collapsed;
}

/** One line, without the quoted history, the padding or the run of spaces a
 *  stripped-out tag leaves behind. */
function tidy(value: string): string {
    return value
        .split(/\r?\n/)
        .filter((line) => !line.trimStart().startsWith(">"))
        .join(" ")
        .replace(INVISIBLE, "")
        .replace(/\s+/g, " ")
        .trim();
}

/** Whatever a part was wrapped in for the journey, undone. Base64 first, because
 *  a base64 part is one unbroken run with no `=XX` in it to mistake. */
function undoTransferEncoding(text: string): string {
    return undoQuotedPrintable(undoBase64(text));
}

/**
 * A part that is base64 from end to end, read back.
 *
 * Whole messages arrive this way - `PGh0bWw+PGhlYWQ+` is `<html><head>`, and a
 * line of it is what the list showed for every message from one bank. Undone
 * only when the whole thing is one run of base64 and what comes out reads as
 * text, because those two together are not something prose does by accident.
 *
 * A preview is a slice of a part rather than the whole of one - a few thousand
 * bytes off the front, which is all a line under a subject can ever need - and a
 * slice of base64 almost never ends on a group boundary. Requiring one meant the
 * commonest case of all was refused: every message from the senders who encode
 * their text part kept its `ICAgICAgICAg` in the list, which is what a bank's
 * payment reminder looked like. The tail that does not make a whole group is
 * dropped, which costs at most two characters of the preview, and `readsAsText`
 * is still what decides whether the guess was right at all.
 */
function undoBase64(text: string): string {
    // Whitespace in a base64 part is the line wrapping and nothing else, so
    // every run between two breaks is a long one. Prose is the opposite - it is
    // mostly short words - and that is the difference this leans on, because
    // removing the whitespace first makes a sentence look exactly like one long
    // run of base64 characters. Only the last chunk may be short: a preview is a
    // slice, and the slice ends where it ends.
    // The ellipsis the list itself put there. A preview stored before any of
    // this existed is a slice of base64 with the truncation mark on the end, and
    // that one character is not base64 - so the repair refused the whole line
    // and the reader went on looking at `PGh0bWw+PGhlYWQ+`. It is dropped here
    // rather than tolerated in the test below, which has to stay strict: what
    // makes this guess safe is that nothing else looks like it.
    const chunks = text.trim().replace(/…+$/, "").trim().split(/\s+/);
    const wrapped = chunks.every(
        (chunk, index) => chunk.length >= (index === chunks.length - 1 ? 4 : 16)
    );
    if (!wrapped) return text;

    const packed = chunks.join("");
    if (packed.length < 40) return text;
    if (!/^[A-Za-z0-9+/]+={0,2}$/.test(packed)) return text;
    const whole = packed.slice(0, packed.length - (packed.length % 4));
    if (whole.length < 40) return text;
    try {
        const bytes = Uint8Array.from(atob(whole), (char) => char.charCodeAt(0));
        const out = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
        return readsAsText(out) ? out : text;
    } catch {
        return text;
    }
}

/**
 * Whether what came out of a decode is something a person could read. Guards
 * every decode here: a wrong guess must leave the line as it found it rather
 * than replace it with worse.
 *
 * `U+FFFD` counts against it rather than for it, which is the whole difference
 * between this and a printable-character count. A decoder asked for UTF-8 and
 * given bytes that are not it does not fail - `fatal` is off, because half a
 * character at the end of a slice is normal here - it emits a replacement
 * character per bad byte. So mojibake is made almost entirely of code points
 * above 32, and a rule that only asked "is it printable" said yes to a wall of
 * `���` and put it in somebody's list where a readable line had been.
 */
function readsAsText(value: string): boolean {
    if (!value) return false;
    let readable = 0;
    for (const char of value) {
        const code = char.codePointAt(0) ?? 0;
        if (code === 0xfffd) continue;
        if (code === 9 || code === 10 || code === 13 || code >= 32) readable += 1;
    }
    return readable / [...value].length > 0.9;
}

/**
 * Quoted-printable, undone - but only where there is evidence of it.
 *
 * `width=50cm` is a sentence, not an escape, and decoding it would put a `P` in
 * somebody's mail. So this asks for proof, and the proof is any of three things:
 * a soft line break, which is only ever an encoding artifact; an escape standing
 * for a byte no keyboard types; or simply more than one escape, because prose
 * with two `=` followed by hex digits in it is vanishingly rare and mail encoded
 * this way is full of them.
 *
 * That last one is not a nicety. The commonest escapes of all are `=20` for a
 * space and `=3D` for an equals sign, and both stand for perfectly printable
 * bytes - so a rule that only looked for accents left whole previews reading
 * `=20 =20 =20` and `ref_=3Dfed_yo_default`.
 */
function undoQuotedPrintable(text: string): string {
    const escapes = text.match(/=[0-9A-Fa-f]{2}/g) ?? [];
    const soft = /=\r?\n/.test(text);
    const telling = escapes.some((escape) => {
        // `=3D` is the escape for an equals sign, and it is the one that can
        // only ever be an artifact: were it literal text, the `=` in front of it
        // would itself have been encoded. One of them is proof on its own.
        if (escape.toUpperCase() === "=3D") return true;
        const byte = Number.parseInt(escape.slice(1), 16);
        return byte < 0x20 || byte >= 0x80;
    });
    if (!soft && !telling && escapes.length < 2) return text;

    // Walked as bytes rather than characters, because a part is often half
    // decoded already - a subject line put back by the header decoder beside a
    // body that was never touched - and the two have to survive together.
    const source = new TextEncoder().encode(text.replace(/=\r?\n/g, ""));
    const out: number[] = [];
    for (let at = 0; at < source.length; at += 1) {
        if (source[at] !== 0x3d) {
            out.push(source[at]!);
            continue;
        }
        const hex = String.fromCharCode(source[at + 1] ?? 0, source[at + 2] ?? 0);
        if (/^[0-9a-f]{2}$/i.test(hex)) {
            out.push(Number.parseInt(hex, 16));
            at += 2;
            continue;
        }
        // A lone `=`. Senders write them and dropping the rest of the line over
        // one is not an option.
        out.push(0x3d);
    }
    const decoded = new TextDecoder("utf-8", { fatal: false }).decode(new Uint8Array(out));
    return readsAsText(decoded) ? decoded : text;
}

/** Padding a preheader is stuffed with so that nothing but the sender's opening
 *  line reaches the list. Invisible on screen and hundreds long. */
const INVISIBLE = /[\u00ad\u034f\u200b-\u200f\u2028\u2029\u202a-\u202e\u2060-\u2064\ufeff]/g;

/**
 * Whether this is a message's HTML half rather than its text.
 *
 * Deliberately loose, and looser than "does it contain a complete tag". A
 * preview is the first few kilobytes of a part, so it is a fragment: it ends
 * mid-tag, and it very often begins inside the stylesheet a mailing tool puts at
 * the top of every message. Both of those are markup with not one closed tag in
 * them, and both were being shown to people as the preview of their mail.
 */
function looksLikeMarkup(text: string): boolean {
    return (
        /<\/?[a-z!][a-z0-9-]*(?:[\s>/]|$)/i.test(text) ||
        /@(?:media|import|font-face)\b/i.test(text) ||
        /\/\*[\s\S]*?\*\//.test(text) ||
        /[.#][\w-]+\s*\{[^}]*\}/.test(text)
    );
}

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
    ndash: "-",
    mdash: "-",
    hellip: "…",
    rsquo: "'",
    lsquo: "'",
    ldquo: '"',
    rdquo: '"',
    zwnj: "",
    zwj: "",
    shy: ""
};

/**
 * Enough tag handling for a preview line, and never for anything drawn: what is
 * shown as HTML goes through the sanitizer and a sandboxed frame.
 *
 * Written to survive a fragment, because that is all a preview ever is. A
 * `<style>` that never closes, a tag cut in half at the end, a stylesheet with
 * no markup around it at all - each of those was a preview line somebody read.
 */
function stripMarkup(html: string, options: { keepUnclosed?: boolean } = {}): string {
    return (
        html
            .replace(/<!--[\s\S]*?(?:-->|$)/g, " ")
            // A stylesheet and a script are never words, whether or not the
            // slice reached the end of them. The closing tag is optional here
            // and stays optional in both passes: a preview is cut off after
            // four kilobytes and a stylesheet is easily longer than that, so
            // demanding `</style>` meant the stylesheet WAS the preview.
            .replace(/<(script|style)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi, " ")
            // The containers that merely hold the message rather than replace
            // it. Same rule by default, because a `<head>` runs to the body and
            // nothing in it is prose - but `keepUnclosed` is the second attempt,
            // for the slice where that leaves nothing at all: a `<head>` whose
            // end is past the cut takes the whole message with it, and the words
            // inside it are then the only ones there are. Relaxing it can put a
            // `<title>` in the line; it cannot put a stylesheet there, because
            // that one came out above.
            .replace(
                options.keepUnclosed
                    ? /<(head|title|noscript)\b[^>]*>[\s\S]*?<\/\1\s*>/gi
                    : /<(head|title|noscript)\b[^>]*>[\s\S]*?(?:<\/\1\s*>|$)/gi,
                " "
            )
            // Anything that ends a line becomes one, so two sentences do not run
            // together into one word.
            .replace(/<(?:br|\/p|\/div|\/tr|\/li|\/h[1-6]|\/table)\b[^>]*>/gi, " ")
            .replace(/<[^>]*>/g, "")
            // A tag the truncation cut in half, at either end.
            .replace(/<[^>]*$/, "")
            .replace(/^[^<>]*>/, (found) => (found.includes("=") ? " " : found))
            // A stylesheet with nothing around it, which is what a mailing tool
            // puts at the top of the part this was taken from.
            .replace(/\/\*[\s\S]*?(?:\*\/|$)/g, " ")
            // Scanned rather than matched. A stylesheet nests - `@media` holds
            // rules and rules hold declarations - and an expression that tried
            // to reach the closing brace either stopped at the first one or ran
            // past the last and swallowed the sentence after it, which is how
            // one message's preview came out empty.
            .replace(/[\s\S]*/, (found) => stripCssBlocks(found))
            .replace(/&#x([0-9a-f]+);/gi, (_match, hex: string) =>
                codePoint(Number.parseInt(hex, 16))
            )
            .replace(/&#(\d+);/g, (_match, digits: string) =>
                codePoint(Number.parseInt(digits, 10))
            )
            .replace(
                /&([a-z]+);/gi,
                (match, name: string) => NAMED_ENTITIES[name.toLowerCase()] ?? match
            )
    );
}

/**
 * Everything inside braces, gone - and the selector that introduced it with it.
 *
 * A brace counter rather than an expression, because a stylesheet nests and the
 * text after the last closing brace is the part somebody wanted to read. The
 * selector is cut back to the nearest boundary a sentence cannot cross, which
 * keeps the words in front of it and loses the `@media only screen and (...)`.
 */
function stripCssBlocks(text: string): string {
    if (!text.includes("{")) return text;
    let held = "";
    let depth = 0;
    for (const char of text) {
        if (char === "{") {
            if (depth === 0) held = held.slice(0, cutBack(held));
            depth += 1;
            continue;
        }
        if (char === "}") {
            depth = Math.max(0, depth - 1);
            continue;
        }
        if (depth === 0) held += char;
    }
    return held;
}

/** Where a selector starts: after the last thing prose ends with. */
function cutBack(held: string): number {
    let at = 0;
    for (const mark of ["}", ";", ">", "*/", "\n", ". ", "! ", "? "]) {
        const found = held.lastIndexOf(mark);
        if (found >= 0) at = Math.max(at, found + mark.length);
    }
    return at;
}

/** One character from its number, or nothing when a message names one that does
 *  not exist. */
function codePoint(value: number): string {
    if (!Number.isInteger(value) || value < 0 || value > 0x10ffff) return "";
    try {
        return String.fromCodePoint(value);
    } catch {
        return "";
    }
}

/** The history a plain-text reply carries above it, attributed the way every
 *  other client attributes it so the result reads the same in theirs. */
export function quoteForReply(body: string, from: MailAddress, sentAt: Date): string {
    const who = from.name.trim() ? `${from.name.trim()} <${from.address}>` : from.address;
    const when = sentAt.toISOString().slice(0, 16).replace("T", " ");
    const quoted = body
        .split(/\r?\n/)
        .map((line) => (line ? `> ${line}` : ">"))
        .join("\n");
    return `On ${when} UTC, ${who} wrote:\n${quoted}`;
}

/**
 * Who a reply goes to.
 *
 * Reply-To wins where the sender set one, which is what a mailing list and every
 * no-reply address depend on (RFC 5322 3.6.3). Reply-all is what Gmail and
 * Thunderbird do with it: the people the message was addressed to stay in To,
 * the people copied stay in Cc, the person replying is in neither, and nobody is
 * listed twice. Bcc is never carried - it was never on the message anybody else
 * received.
 */
export function replyRecipients(
    envelope: MailEnvelope & {
        readonly replyTo: readonly MailAddress[];
        /** The Mail-Followup-To header: where its writer asked a reply to all
         *  to go, instead of everybody on the message. Absent on most mail. */
        readonly followupTo?: readonly MailAddress[];
        /** The address a mailing list takes posts at, from List-Post (RFC 2369).
         *  Empty when the list publishes none, or says `NO`. */
        readonly listPost?: string;
    },
    self: readonly string[],
    all: boolean
): { readonly to: readonly MailAddress[]; readonly cc: readonly MailAddress[] } {
    const key = (entry: MailAddress) => entry.address.trim().toLowerCase();
    const mine = new Set(self.map((address) => address.trim().toLowerCase()));
    const notMe = (entry: MailAddress) => !mine.has(key(entry));
    const primary = envelope.replyTo.length > 0 ? envelope.replyTo : envelope.from;
    // Replying to your own sent message goes to whoever it was sent to, not back
    // to yourself: it is the only reading of "reply" that is ever useful there.
    const ownMessage = primary.filter(notMe).length === 0;
    const answered = ownMessage ? envelope.to.filter(notMe) : primary.filter(notMe);
    if (!all) return { to: dedupeAddresses(answered), cc: [] };
    // Somebody on a list who asked for answers to go to the list alone, not to
    // them as well, said so in Mail-Followup-To - Mutt and Thunderbird honor
    // it on a reply to all, and the whole of it replaces To and Cc.
    const followup = (envelope.followupTo ?? []).filter(notMe);
    if (followup.length > 0) return { to: dedupeAddresses(followup), cc: [] };
    // The list itself is in the conversation even where its server rewrote the
    // headers so that it is on none of them: a reply to all that leaves it out
    // answers everybody on the thread except the people reading the thread.
    const list = envelope.listPost?.trim().toLowerCase() ?? "";
    const named = [...answered, ...envelope.to, ...envelope.cc].some(
        (entry) => key(entry) === list
    );
    const posted = list && !named && !mine.has(list) ? [{ name: "", address: list }] : [];
    const to = dedupeAddresses([...answered, ...envelope.to.filter(notMe), ...posted]);
    const already = new Set(to.map(key));
    const cc = envelope.cc.filter((entry) => notMe(entry) && !already.has(key(entry)));
    return { to, cc: dedupeAddresses(cc) };
}

export function dedupeAddresses(entries: readonly MailAddress[]): readonly MailAddress[] {
    const seen = new Map<string, MailAddress>();
    for (const entry of entries) {
        const key = entry.address.trim().toLowerCase();
        if (!key) continue;
        // The address that comes out is the lowercased one, whichever copy won.
        // Two headers can spell the same mailbox in two cases, and a list that
        // kept whichever arrived first would compare unequal to itself the next
        // time it was built - which shows up as a duplicate participant on a
        // conversation, or a reply-all that writes to somebody twice.
        const held = seen.get(key);
        // A later copy that carries a name beats an earlier one that does not.
        if (!held || (!held.name.trim() && entry.name.trim()))
            seen.set(key, { name: entry.name, address: key });
    }
    return [...seen.values()];
}

/* -------------------------------------------------------------------------- */
/* Folders                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * What a folder is for, as the screens name it.
 *
 * IMAP servers announce most of these themselves through SPECIAL-USE, and the
 * ones that do not are recognized by name below. It matters because every action
 * in the app is expressed against a role rather than a path: archiving is "put
 * it in whatever this server calls Archive", and a mailbox whose Sent folder is
 * called `Gesendete Objekte` has to work the same as one whose is not.
 */
export type MailFolderRole =
    "inbox" | "sent" | "drafts" | "trash" | "junk" | "archive" | "all" | "none";

/**
 * The roles a person may point a folder at.
 *
 * Not every role: an inbox is not a choice anybody makes, and an all-mail view
 * is the server's own idea rather than a folder somebody files into. These four
 * are the ones an action needs and a mailbox can plausibly have under a name
 * nobody recognized.
 */
export const MAIL_FOLDER_ROLES = [
    "trash",
    "junk",
    "archive",
    "sent",
    "drafts"
] as const satisfies readonly MailFolderRole[];

/** What a role is called on screen. */
export const MAIL_FOLDER_ROLE_LABELS: Readonly<Record<string, string>> = {
    inbox: "Inbox",
    sent: "Sent",
    drafts: "Drafts",
    trash: "Trash",
    junk: "Spam",
    archive: "Archive",
    all: "All mail",
    none: "No particular use"
};

const ROLE_BY_FLAG: Readonly<Record<string, MailFolderRole>> = {
    "\\Inbox": "inbox",
    "\\Sent": "sent",
    "\\Drafts": "drafts",
    "\\Trash": "trash",
    "\\Junk": "junk",
    "\\Archive": "archive",
    "\\All": "all"
};

/**
 * Names servers use for a role when they announce no flag for it.
 *
 * Longer than it looks like it needs to be, and every entry earns its place: a
 * server that flags nothing and answers in its own language is the ordinary case
 * outside English, and the cost of not recognizing one is severe. Archiving would
 * find no Archive folder, and a client that then CREATES one has written a folder
 * into somebody else's mailbox that they will see in every other client they own.
 * Polaris does not do that any more - it asks - but the ask is a worse experience
 * than knowing, so the table is where the effort goes.
 *
 * Matched on the last segment of the path, lowercased, so `INBOX/Papelera` counts.
 */
const ROLE_BY_NAME: Readonly<Record<string, MailFolderRole>> = {
    inbox: "inbox",
    "bandeja de entrada": "inbox",
    "boîte de réception": "inbox",
    posteingang: "inbox",
    "posta in arrivo": "inbox",
    "caixa de entrada": "inbox",
    "postvak in": "inbox",

    sent: "sent",
    "sent items": "sent",
    "sent mail": "sent",
    "sent messages": "sent",
    outbox: "sent",
    enviados: "sent",
    "elementos enviados": "sent",
    "correo enviado": "sent",
    gesendet: "sent",
    "gesendete objekte": "sent",
    "gesendete elemente": "sent",
    envoyés: "sent",
    "éléments envoyés": "sent",
    "messages envoyés": "sent",
    "posta inviata": "sent",
    inviati: "sent",
    "itens enviados": "sent",
    verzonden: "sent",
    "verzonden items": "sent",
    skickat: "sent",

    drafts: "drafts",
    draft: "drafts",
    borradores: "drafts",
    entwürfe: "drafts",
    brouillons: "drafts",
    bozze: "drafts",
    rascunhos: "drafts",
    concepten: "drafts",
    utkast: "drafts",

    trash: "trash",
    "deleted items": "trash",
    "deleted messages": "trash",
    bin: "trash",
    "recycle bin": "trash",
    papelera: "trash",
    "papelera de reciclaje": "trash",
    "elementos eliminados": "trash",
    papierkorb: "trash",
    "gelöschte objekte": "trash",
    corbeille: "trash",
    "éléments supprimés": "trash",
    cestino: "trash",
    lixeira: "trash",
    "itens excluídos": "trash",
    prullenbak: "trash",
    "verwijderde items": "trash",
    papperskorg: "trash",

    junk: "junk",
    spam: "junk",
    "junk e-mail": "junk",
    "junk email": "junk",
    "bulk mail": "junk",
    "correo no deseado": "junk",
    correo_no_deseado: "junk",
    "no deseado": "junk",
    unerwünscht: "junk",
    werbung: "junk",
    "courrier indésirable": "junk",
    indésirables: "junk",
    "posta indesiderata": "junk",
    "lixo eletrônico": "junk",
    ongewenst: "junk",
    skrappost: "junk",

    archive: "archive",
    archives: "archive",
    archivo: "archive",
    archivados: "archive",
    archiv: "archive",
    archivio: "archive",
    arquivo: "archive",
    archief: "archive",
    arkiv: "archive",

    "all mail": "all",
    "all messages": "all",
    todos: "all",
    "todo el correo": "all",
    "alle nachrichten": "all"
};

/**
 * The role of a folder, and whether the server itself said so.
 *
 * The second half matters as much as the first. A mailbox can hold two folders
 * that both look like Sent - the one its own provider files into, named in the
 * account's language, and an English one some other client left behind - and
 * only one of them is where that provider's webmail looks. The server marks its
 * own with SPECIAL-USE, so a role read off a flag is worth more than one matched
 * from a name, and this says which happened.
 */
export function folderRoleFrom(
    path: string,
    flags: readonly string[],
    delimiter: string
): { role: MailFolderRole; flagged: boolean } {
    for (const flag of flags) {
        const role = ROLE_BY_FLAG[flag];
        if (role) return { role, flagged: true };
    }
    const leaf = (delimiter ? path.split(delimiter).at(-1) : path) ?? path;
    // The inbox is the one folder the protocol names itself, so a server that
    // flags nothing still has one.
    if (path.trim().toLowerCase() === "inbox") return { role: "inbox", flagged: true };
    return { role: ROLE_BY_NAME[leaf.trim().toLowerCase()] ?? "none", flagged: false };
}

/** The role of a folder, from what the server flagged it and then from its name. */
export function folderRole(
    path: string,
    flags: readonly string[],
    delimiter: string
): MailFolderRole {
    return folderRoleFrom(path, flags, delimiter).role;
}

/** The order the roles are read in down the rail. Everything else follows,
 *  alphabetically, under its own parent. */
const ROLE_ORDER: readonly MailFolderRole[] = [
    "inbox",
    "drafts",
    "sent",
    "archive",
    "junk",
    "trash",
    "all",
    "none"
];

export function folderRank(role: MailFolderRole): number {
    const index = ROLE_ORDER.indexOf(role);
    return index === -1 ? ROLE_ORDER.length : index;
}

/** What a folder is called on screen: its leaf, with INBOX given a capital I
 *  rather than the shout the protocol requires. */
export function folderLabel(path: string, delimiter: string): string {
    if (path.trim().toLowerCase() === "inbox") return "Inbox";
    const leaf = (delimiter ? path.split(delimiter).at(-1) : path) ?? path;
    return leaf || path;
}

/* -------------------------------------------------------------------------- */
/* Rules                                                                       */
/* -------------------------------------------------------------------------- */

export type MailRuleField =
    | "from"
    | "to"
    | "cc"
    | "recipient"
    | "subject"
    | "body"
    | "list"
    /** One header by name, named in the condition's `header`. */
    | "header"
    | "attachment"
    | "size"
    /** Where a reply goes, when the sender set it apart from themselves. */
    | "reply-to"
    /** How this mailbox was written to: in To, in Cc, or neither (a blind
     *  copy or a list). Value `to`, `cc` or `bcc`. */
    | "addressed"
    /** The subject and the text together: "has the words". */
    | "anywhere"
    /** The file name of any attachment. */
    | "attachment-name"
    /** The type of any attachment, as its MIME type ("application/pdf"). */
    | "attachment-type"
    /** Whole days since it was sent. */
    | "age"
    /** Whether it has been read. Value `yes` or `no`. */
    | "read"
    /** Whether it is starred. Value `yes` or `no`. */
    | "starred"
    /** The score the mail server's own spam filter wrote on it. */
    | "spam-score";

/** Which part of an address a condition on a sender or recipient looks at.
 *  None means the name and the address both, which is how every condition
 *  saved before there was a choice reads. */
export type MailAddressPart = "name" | "address" | "domain";

export const MAIL_ADDRESS_PARTS: readonly MailAddressPart[] = ["name", "address", "domain"];

/** The fields that hold people, which a condition can narrow to one part of. */
export const MAIL_ADDRESS_FIELDS: readonly MailRuleField[] = [
    "from",
    "to",
    "cc",
    "recipient",
    "reply-to"
];

/** The yes-or-no fields. */
export const MAIL_YES_NO_FIELDS: readonly MailRuleField[] = ["attachment", "read", "starred"];

/** The fields that hold a number. */
export const MAIL_NUMBER_FIELDS: readonly MailRuleField[] = ["size", "age", "spam-score"];

/** What "addressed" can be: in To, in Cc, or in neither. */
export const MAIL_ADDRESSED_VALUES = ["to", "cc", "bcc"] as const;

/** The headers a mail server's spam filter writes its score in, read in this
 *  order: SpamAssassin's, Rspamd's, and the score inside SpamAssassin's status
 *  line. */
export const MAIL_SPAM_SCORE_HEADERS = ["x-spam-score", "x-rspamd-score", "x-spam-status"] as const;

export type MailRuleOperator =
    | "contains"
    | "not-contains"
    | "is"
    | "is-not"
    | "starts-with"
    | "ends-with"
    | "matches"
    | "greater-than"
    | "less-than"
    /** The subject has the same shape as the one in `value` - see
     *  `mailSubjectShape`. Subject only. */
    | "similar"
    /** The field has anything in it at all: a header that is there, a Reply-To
     *  that was set. Takes no value. */
    | "exists"
    | "not-exists";

/** The fields a filter could look at before conditions could look at one
 *  header or the Cc line alone. A rule saved by an older Polaris only ever
 *  names these, and only these can be written back to its old columns. */
export const MAIL_LEGACY_FIELDS: readonly MailRuleField[] = [
    "from",
    "to",
    "recipient",
    "subject",
    "body",
    "list",
    "attachment",
    "size"
];

/**
 * A header's name a filter may look at, as Polaris stores it: lowercase.
 *
 * Narrower than RFC 5322 allows on purpose. The name is also sent to the mail
 * server, in the list of headers the inbox sync fetches, and IMAP reads `%`,
 * `*` and quotes there as something else - one such name in one filter would
 * break every sync of that inbox. Real header names are letters, digits and
 * hyphens.
 */
export const MAIL_HEADER_NAME = /^[a-z0-9][a-z0-9_.-]{0,75}$/;

/** What compares text, what compares a number, and the one yes-or-no field. */
export const MAIL_TEXT_OPERATORS: readonly MailRuleOperator[] = [
    "contains",
    "not-contains",
    "is",
    "is-not",
    "starts-with",
    "ends-with",
    "matches"
];

/** The comparisons a field can make. "Similar" is about a subject's shape, a
 *  size is a number, and whether there are attachments is yes or no. */
export function mailOperatorsFor(field: MailRuleField): readonly MailRuleOperator[] {
    if (MAIL_NUMBER_FIELDS.includes(field)) return ["greater-than", "less-than"];
    if (MAIL_YES_NO_FIELDS.includes(field)) return ["is"];
    if (field === "addressed") return ["is", "is-not"];
    if (field === "subject") return [...MAIL_TEXT_OPERATORS, "similar"];
    if (field === "body" || field === "anywhere") return MAIL_TEXT_OPERATORS;
    if (field === "attachment-name" || field === "attachment-type") return MAIL_TEXT_OPERATORS;
    // People, the mailing list and a header can also simply be there or not.
    return [...MAIL_TEXT_OPERATORS, "exists", "not-exists"];
}

/** Whether a comparison asks for something to compare with. */
export function mailNeedsValue(operator: MailRuleOperator): boolean {
    return operator !== "exists" && operator !== "not-exists";
}

/** One condition: a field, a comparison and what to compare it with. `header`
 *  names the header when the field is one. */
export interface MailRuleCondition {
    readonly field: MailRuleField;
    readonly operator: MailRuleOperator;
    readonly value: string;
    readonly header?: string;
    /** More values beside `value`: "contains this or that". A positive
     *  comparison holds when any of them does; a negative one ("does not
     *  contain") when none of them is there. */
    readonly alternatives?: readonly string[];
    /** Capitals count. Off by default: "Invoice" and "invoice" are the same. */
    readonly caseSensitive?: boolean;
    /** On a sender or recipient: only the name, the address or the domain. */
    readonly part?: MailAddressPart;
}

/** The comparisons a condition can give more values to: the ones over text.
 *  Given the field, a size or the yes-or-no attachment field takes one value
 *  whatever its comparison. */
export function mailTakesValues(operator: MailRuleOperator, field?: MailRuleField): boolean {
    if (field && (MAIL_NUMBER_FIELDS.includes(field) || MAIL_YES_NO_FIELDS.includes(field)))
        return false;
    if (field === "addressed") return false;
    return MAIL_TEXT_OPERATORS.includes(operator) || operator === "similar";
}

/** Whether capitals can count in a condition: text compared as written. A
 *  subject's shape ("similar") has none left to tell apart. */
export function mailTellsCapitals(operator: MailRuleOperator, field?: MailRuleField): boolean {
    return mailTakesValues(operator, field) && operator !== "similar";
}

export type MailRuleAction =
    | { readonly kind: "move"; readonly folder: string }
    | { readonly kind: "label"; readonly label: string }
    | { readonly kind: "star" }
    | { readonly kind: "read" }
    | { readonly kind: "archive" }
    | { readonly kind: "trash" }
    | { readonly kind: "junk" }
    | { readonly kind: "pin" }
    | { readonly kind: "mute" }
    /** Mark it important, the way the reader's own button does. */
    | { readonly kind: "important" }
    /** Keep it away from the junk filter that judges mail after the filters. */
    | { readonly kind: "never-spam" }
    /**
     * Send it on to somebody else.
     *
     * The one action here that leaves the building, which is why it is the one
     * with rules of its own: it goes only to an address its owner has proved
     * they read, it is refused to an address on this account, it is refused on
     * a message that has already been forwarded once, and the copy carries a
     * header saying so. A forward that can reach a mailbox which forwards back
     * is a loop that fills two mail servers overnight.
     */
    | { readonly kind: "forward"; readonly to: string };

/** What a rule needs to know about a message to judge it. Bodies are the plain
 *  text only: matching on HTML would match on markup nobody wrote. */
export interface MailRuleSubject {
    readonly from: readonly MailAddress[];
    readonly to: readonly MailAddress[];
    readonly cc: readonly MailAddress[];
    readonly subject: string;
    readonly text: string;
    readonly listId: string;
    readonly hasAttachments: boolean;
    readonly size: number;
    /** The headers kept with the message, by lowercased name. */
    readonly headers?: Readonly<Record<string, unknown>>;
    readonly replyTo?: readonly MailAddress[];
    /** Each attachment's file name and MIME type. */
    readonly attachments?: readonly { readonly name: string; readonly contentType: string }[];
    /** When it was sent, and the moment it is judged at, in milliseconds. */
    readonly sentAt?: number;
    readonly now?: number;
    readonly seen?: boolean;
    readonly flagged?: boolean;
    /** This mailbox's own addresses, which "addressed" looks for. */
    readonly me?: readonly string[];
}

/** How much of a filter there can be, and how much of a message a pattern is
 *  run over. Bounds on work done for every message that arrives. */
export const MAIL_FILTER_LIMITS = {
    filters: 100,
    groups: 6,
    conditionsPerGroup: 10,
    conditions: 20,
    steps: 10,
    value: 500,
    /** A pattern is run over this many characters of what it looks at. */
    patternText: 10_000,
    /** At most this many `*`, `+` or `{n,}` in one pattern. */
    patternRepeats: 3,
    /** Values one condition may give beside its first. */
    alternatives: 9
} as const;

function joinAddresses(list: readonly MailAddress[]): string {
    return list.map((entry) => `${mailDecodeWords(entry.name)} ${entry.address}`).join(" ");
}

/**
 * A display name with any RFC 2047 encoded words left in it decoded:
 * `=?UTF-8?B?Sm9zw6k=?=` reads as "José".
 *
 * The inbox sync's IMAP library decodes names as it reads the envelope, but a
 * name can reach a row by other roads - an import, a header parsed by hand - and
 * a filter on a name must not depend on which one it came by. Words in a
 * charset this runtime cannot decode are left as they were.
 */
export function mailDecodeWords(text: string): string {
    if (!text.includes("=?")) return text;
    return text
        .replace(/(\?=)\s+(?==\?)/g, "$1")
        .replace(/=\?([^?\s]+)\?([bBqQ])\?([^?\s]*)\?=/g, (whole, charset: string, mode, data) => {
            try {
                const label = charset.split("*")[0]!;
                const bytes =
                    mode.toUpperCase() === "B"
                        ? Uint8Array.from(atob(data), (char) => char.charCodeAt(0))
                        : Uint8Array.from(
                              data
                                  .replace(/_/g, " ")
                                  .replace(/=([0-9a-fA-F]{2})/g, (_: string, hex: string) =>
                                      String.fromCharCode(parseInt(hex, 16))
                                  ),
                              (char: string) => char.charCodeAt(0)
                          );
                return new TextDecoder(label).decode(bytes);
            } catch {
                return whole;
            }
        });
}

/** The people a field holds, or null for a field that is not about people. */
function peopleOf(field: MailRuleField, message: MailRuleSubject): readonly MailAddress[] | null {
    switch (field) {
        case "from":
            return message.from;
        case "to":
            return message.to;
        case "cc":
            return message.cc;
        case "recipient":
            return [...message.to, ...message.cc];
        case "reply-to":
            return message.replyTo ?? [];
        default:
            return null;
    }
}

/** One part of one address, as a condition reads it. No part is the name and
 *  the address together, the way conditions saved before parts read. */
function addressPart(entry: MailAddress, part: MailAddressPart | undefined): string {
    const name = mailDecodeWords(entry.name).trim();
    switch (part) {
        case "name":
            return name;
        case "address":
            return entry.address;
        case "domain": {
            const at = entry.address.lastIndexOf("@");
            return at === -1 ? "" : entry.address.slice(at + 1);
        }
        default:
            return `${name} ${entry.address}`.trim();
    }
}

/**
 * Everything a condition compares, as separate stretches of text: it holds when
 * any of them does. A sender is one stretch per person - and, with no part
 * chosen, also the name and the address on their own and every person in one
 * line, so "is ada@example.com" holds for "Ada <ada@example.com>" and a
 * condition saved before there were parts still finds what it found.
 */
function fieldTexts(condition: MailRuleCondition, message: MailRuleSubject): string[] {
    const people = peopleOf(condition.field, message);
    if (people) {
        if (condition.part) return people.map((entry) => addressPart(entry, condition.part));
        if (people.length === 0) return [];
        return [
            joinAddresses(people),
            ...people.flatMap((entry) => [
                addressPart(entry, undefined),
                mailDecodeWords(entry.name).trim(),
                entry.address
            ])
        ];
    }
    switch (condition.field) {
        case "subject":
            return [message.subject];
        case "body":
            return [message.text];
        case "anywhere":
            return [message.subject, message.text];
        case "list":
            return [message.listId];
        case "header": {
            const value = message.headers?.[(condition.header ?? "").trim().toLowerCase()];
            if (Array.isArray(value)) return [value.map(String).join(" ")];
            return [typeof value === "string" || typeof value === "number" ? String(value) : ""];
        }
        case "attachment-name":
            return (message.attachments ?? []).map((one) => mailDecodeWords(one.name));
        case "attachment-type":
            return (message.attachments ?? []).map((one) => one.contentType);
        default:
            // A field this build does not know, from a newer one: it holds nothing.
            return [];
    }
}

/** The spam score a mail server wrote on a message, or NaN when none did. */
export function mailSpamScore(headers: Readonly<Record<string, unknown>> | undefined): number {
    for (const name of MAIL_SPAM_SCORE_HEADERS) {
        const raw = headers?.[name];
        const value = Array.isArray(raw) ? String(raw[0] ?? "") : raw == null ? "" : String(raw);
        if (!value.trim()) continue;
        const found =
            name === "x-spam-status"
                ? /\bscore=(-?\d+(?:\.\d+)?)/i.exec(value)
                : /^\s*\[?\s*(-?\d+(?:\.\d+)?)/.exec(value);
        if (found) return Number(found[1]);
    }
    return Number.NaN;
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** What a number field holds, or NaN when the message does not say. */
function fieldNumber(field: MailRuleField, message: MailRuleSubject): number {
    switch (field) {
        case "size":
            return message.size;
        case "age":
            return message.sentAt === undefined
                ? Number.NaN
                : Math.floor(((message.now ?? Date.now()) - message.sentAt) / DAY_MS);
        case "spam-score":
            return mailSpamScore(message.headers);
        default:
            return Number.NaN;
    }
}

/** What a yes-or-no field holds. */
function fieldYes(field: MailRuleField, message: MailRuleSubject): boolean {
    if (field === "read") return message.seen === true;
    if (field === "starred") return message.flagged === true;
    return message.hasAttachments;
}

/** How this mailbox was written to, or null when its addresses are not known. */
function addressedAs(message: MailRuleSubject): "to" | "cc" | "bcc" | null {
    const me = message.me ?? [];
    if (me.length === 0) return null;
    const mine = (list: readonly MailAddress[]) =>
        list.some((entry) => me.some((own) => sameAddress(own, entry.address)));
    if (mine(message.to)) return "to";
    if (mine(message.cc)) return "cc";
    return "bcc";
}

/**
 * Why a pattern somebody typed cannot be a filter's, or null when it can.
 *
 * A filter's pattern runs on every message that arrives, on the server, and a
 * pattern can take longer than the age of the universe on a short line: `(a+)+$`
 * against forty a's and an exclamation mark. JavaScript has no timeout on a
 * regular expression, so the shapes that backtrack exponentially are refused
 * before one is saved - a repeated group that itself repeats or branches, and a
 * back-reference - along with more than a few unbounded repeats, which is how
 * the merely polynomial ones get slow. What is left is run over a bounded
 * stretch of text (`MAIL_FILTER_LIMITS.patternText`), and the server runs it
 * under a time limit as well.
 */
export function mailPatternProblem(source: string): "invalid" | "unsafe" | null {
    try {
        new RegExp(source, "i");
    } catch {
        return "invalid";
    }
    /** One open group: whether anything inside it repeats or branches. */
    const groups: { risky: boolean }[] = [];
    let repeats = 0;
    let last: { risky: boolean } | null = null;
    const quantifierAt = (
        at: number
    ): { length: number; unbounded: boolean; many: boolean } | null => {
        const char = source[at];
        if (char === "*" || char === "+") return { length: 1, unbounded: true, many: true };
        if (char === "?") return { length: 1, unbounded: false, many: false };
        if (char !== "{") return null;
        const found = /^\{(\d+)(,(\d*))?\}/.exec(source.slice(at));
        if (!found) return null;
        const upper =
            found[2] === undefined ? Number(found[1]) : found[3] ? Number(found[3]) : Infinity;
        return { length: found[0].length, unbounded: upper === Infinity, many: upper > 1 };
    };
    for (let at = 0; at < source.length; at++) {
        const char = source[at]!;
        let atom: { risky: boolean } | null = { risky: false };
        if (char === "\\") {
            const next = source[at + 1] ?? "";
            // \1 or \k<name>: a back-reference, which no bound on repeats tames.
            if (/[1-9]/.test(next) || next === "k") return "unsafe";
            at += 1;
        } else if (char === "[") {
            for (at += 1; at < source.length && source[at] !== "]"; at++) {
                if (source[at] === "\\") at += 1;
            }
        } else if (char === "(") {
            groups.push({ risky: false });
            last = null;
            continue;
        } else if (char === ")") {
            atom = groups.pop() ?? { risky: false };
        } else if (char === "|") {
            const open = groups.at(-1);
            if (open) open.risky = true;
            last = null;
            continue;
        } else {
            const quantifier = quantifierAt(at);
            if (quantifier && last) {
                if (quantifier.unbounded) repeats += 1;
                // A group that repeats and holds a repeat or a choice: the
                // shape that backtracks exponentially.
                if (quantifier.many && last.risky) return "unsafe";
                const open = groups.at(-1);
                if (open && quantifier.many) open.risky = true;
                at += quantifier.length - 1;
                // A lazy or possessive mark after a quantifier is part of it.
                if (source[at + 1] === "?") at += 1;
                last = null;
                continue;
            }
        }
        last = atom;
        // Whatever a closed group held makes the group around it risky too.
        if (char === ")" && atom.risky) {
            const open = groups.at(-1);
            if (open) open.risky = true;
        }
    }
    return repeats > MAIL_FILTER_LIMITS.patternRepeats ? "unsafe" : null;
}

/** Runs a filter's pattern, or any of a condition's patterns, over a stretch of
 *  text, ignoring case unless the condition says otherwise. The server passes
 *  one that gives up after a time limit for the whole condition, so a pattern
 *  saved before the save-time check still runs there; the default has no limit
 *  and refuses what that check would. */
export type MailPatternTest = (
    pattern: string | readonly string[],
    text: string,
    caseSensitive?: boolean
) => boolean;

const plainPatternTest: MailPatternTest = (pattern, text, caseSensitive) =>
    (typeof pattern === "string" ? [pattern] : pattern).some(
        (one) => !mailPatternProblem(one) && new RegExp(one, caseSensitive ? "" : "i").test(text)
    );

/**
 * Text as a filter compares it: one plain space wherever there was any run of
 * whitespace, and compatibility forms folded together.
 *
 * What a subject looks like on screen is not always what is stored. A long
 * header folded by the sender's mail system keeps its line break and the indent
 * after it when a server hands it over unfolded, a no-break space reads as a
 * space, and a full-width colon reads as a colon - so "contains 'PR run
 * failed:'" missed subjects that showed exactly those words.
 */
export function mailSpacing(text: string): string {
    return text.normalize("NFKC").replace(/\s+/g, " ");
}

/** The same, trimmed and lowercased, for the comparisons that ignore case. */
export function mailComparable(text: string): string {
    return mailSpacing(text).trim().toLowerCase();
}

/**
 * Text with its accents taken off: "José" and "Jose" compare the same, the way
 * a person typing a name into a filter expects. Only for the comparisons that
 * ignore capitals; one that counts capitals compares exactly.
 */
export function mailFolded(text: string): string {
    return text
        .normalize("NFD")
        .replace(/\p{M}+/gu, "")
        .normalize("NFC");
}

/** The comparisons that hold when their positive one does not. */
const NEGATIVE: Partial<Record<MailRuleOperator, MailRuleOperator>> = {
    "not-contains": "contains",
    "is-not": "is",
    "not-exists": "exists"
};

/**
 * Whether one condition holds.
 *
 * `matches` is a regular expression somebody typed, so a broken or unsafe one is
 * false rather than an exception that stops every other rule in the list. A rule
 * that never fires is a bad rule; a rule that breaks filing is a lost message.
 */
export function mailConditionHolds(
    condition: MailRuleCondition,
    message: MailRuleSubject,
    testPattern: MailPatternTest = plainPatternTest
): boolean {
    const field = condition.field;
    if (MAIL_YES_NO_FIELDS.includes(field)) {
        if (condition.operator !== "is") return false;
        return fieldYes(field, message) === (condition.value.trim().toLowerCase() !== "no");
    }
    if (field === "addressed") {
        const as = addressedAs(message);
        if (as === null) return false;
        const wanted = condition.value.trim().toLowerCase();
        if (condition.operator === "is") return as === wanted;
        if (condition.operator === "is-not") return as !== wanted;
        return false;
    }
    if (condition.operator === "greater-than" || condition.operator === "less-than") {
        const left = fieldNumber(field, message);
        const right = Number(condition.value);
        if (!Number.isFinite(left) || !Number.isFinite(right)) return false;
        return condition.operator === "greater-than" ? left > right : left < right;
    }
    // "Does not contain" is "contains" turned over, across every person and
    // every value: it holds when none of them is there.
    const negative = NEGATIVE[condition.operator];
    if (negative)
        return !mailConditionHolds({ ...condition, operator: negative }, message, testPattern);

    const texts = fieldTexts(condition, message);
    if (condition.operator === "exists") return texts.some((text) => text.trim().length > 0);

    const more = mailTakesValues(condition.operator, field) ? (condition.alternatives ?? []) : [];
    const values = [condition.value, ...more];
    // Every pattern in one run per stretch, so the server's time limit holds
    // per condition.
    if (condition.operator === "matches")
        return patternHolds(condition, values, texts, testPattern);
    return values.some((value) => texts.some((text) => oneValueHolds(condition, value, text)));
}

function oneValueHolds(condition: MailRuleCondition, value: string, text: string): boolean {
    if (condition.operator === "similar") {
        // Stored as a shape already (see the schema), and shaped again here so a
        // rule written by hand through the API with an example subject works too.
        const shape = mailSubjectShape(value);
        return shape.length > 0 && mailSubjectShape(text) === shape;
    }
    // Capitals and accents are folded away unless the condition says capitals count.
    const comparable = condition.caseSensitive
        ? (one: string) => mailSpacing(one).trim()
        : (one: string) => mailFolded(mailComparable(one));
    const haystack = comparable(text);
    const needle = comparable(value);
    switch (condition.operator) {
        case "contains":
            return haystack.includes(needle);
        case "is":
            return haystack === needle;
        case "starts-with":
            return haystack.startsWith(needle);
        case "ends-with":
            return haystack.endsWith(needle);
        default:
            return false;
    }
}

function patternHolds(
    condition: MailRuleCondition,
    patterns: readonly string[],
    texts: readonly string[],
    testPattern: MailPatternTest
): boolean {
    const fold = condition.caseSensitive ? (one: string) => one : mailFolded;
    const folded = patterns.map(fold);
    try {
        // At most so many people are looked at, so a message sent to a thousand
        // recipients costs no more than one sent to fifty.
        return texts
            .slice(0, 50)
            .some((text) =>
                testPattern(
                    folded.length === 1 ? folded[0]! : folded,
                    fold(mailSpacing(text)).slice(0, MAIL_FILTER_LIMITS.patternText),
                    condition.caseSensitive === true
                )
            );
    } catch {
        return false;
    }
}

/**
 * What is left of a subject once everything that changes from one message to the
 * next is taken out.
 *
 * The mail people filter most is written by a machine from a template: a CI run
 * that failed, a package that was published, an issue somebody commented on.
 * Two of them differ only in a repository, a version, a run number, a hash or a
 * name - "[acme/api] Run failed: CI - main (3f2a9c1)" and "[acme/web] Run failed:
 * CI - main (9b1e0d4)". Matching on a word misses half of them and matching on a
 * pattern means writing a regular expression; this answers with the template
 * both came from, so "the same as this one" is one comparison.
 *
 * Each variable part becomes a placeholder: what is in brackets or quotes, ids,
 * addresses, links, paths like owner/repo and @scope/name, versions, hashes,
 * numbers and #references, and any word with a digit in it. What is left - the
 * fixed words of the template - is lowercased with its spacing collapsed, and a
 * reply or forward prefix is dropped. A subject that is nothing but variable
 * parts has no shape and matches nothing, rather than everything.
 */
export function mailSubjectShape(subject: string): string {
    let text = subject.normalize("NFKC").trim();
    // Re: Fwd: and their translations, as many as are stacked.
    const prefix = /^\s*(?:re|fwd?|aw|wg|sv|vs|tr|rv|r|enc)\s*(?:\[\d+\])?\s*:\s*/i;
    while (prefix.test(text)) text = text.replace(prefix, "");
    const masked = text
        .replace(/\[[^\]]*\]/g, " [*] ")
        .replace(/"[^"]*"|“[^”]*”|‘[^’]*’|`[^`]*`/g, ' "*" ')
        .replace(/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, " * ")
        .replace(/[^\s@]+@[^\s@]+\.[a-z]{2,}\b/gi, " * ")
        .replace(/\bhttps?:\/\/\S+/gi, " * ")
        .replace(/@?[\w.-]+(?:\/[\w.-]+)+(?:@\S+)?/g, " * ")
        // A package and the version it was published at: name@1.2.3.
        .replace(/[\w.-]*@v?\d[\w.+-]*/gi, " * ")
        .replace(/@[\w.-]+/g, " * ")
        .replace(/\bv?\d+(?:\.\d+)+(?:[-+][\w.]+)?\b/gi, " * ")
        .replace(/#\d+/g, " #* ")
        .replace(/\b[\w.-]*\d[\w.-]*\b/g, " * ")
        .toLowerCase()
        .replace(/\s+/g, " ")
        .trim();
    // Neighboring placeholders are one variable part however it was spelled,
    // and a placeholder sits tight inside the brackets it replaced the inside of.
    const shape = masked
        .replace(/\*(?:\s*\*)+/g, "*")
        .replace(/([([{])\s+/g, "$1")
        .replace(/\s+([)\]}])/g, "$1");
    return /[\p{L}]/u.test(shape.replace(/\[\*\]|"\*"|#\*|\*/g, "")) ? shape : "";
}

/* -------------------------------------------------------------------------- */
/* Filters as automations                                                      */
/* -------------------------------------------------------------------------- */

/**
 * A filter, as the automation editor holds it: WHEN a message arrives, IF these
 * groups of conditions hold, THEN these steps, in order.
 *
 * The same shape as every Polaris automation (`@polaris/ui/automation-graph`),
 * so the editor that draws Places' device automations draws these too. Within
 * a group the conditions combine all-or-any; the groups combine all-or-any at
 * the gate - "the subject is X and the sender is Y, or it comes from this list".
 *
 * "Stop here" is a step rather than a switch, because in an editor where the
 * steps are the end of the line, the last thing a filter does is where somebody
 * looks for "and nothing after this".
 */
export type MailFilterMatch = "all" | "any";

export interface MailFilterTrigger {
    readonly id: string;
    /** On arrival in the inbox. The only trigger a mailbox has; "and the mail
     *  already here" is a run of the same filter, not a second trigger. */
    readonly kind: "arrival";
}

export interface MailFilterCondition {
    readonly id: string;
    /** The field it looks at. Called `kind` because that is what every
     *  automation calls a node's sort. */
    readonly kind: MailRuleField;
    readonly operator: MailRuleOperator;
    readonly value: string;
    readonly header?: string;
    /** See `MailRuleCondition`. */
    readonly alternatives?: readonly string[];
    readonly caseSensitive?: boolean;
    readonly part?: MailAddressPart;
}

export interface MailFilterGroup {
    readonly id: string;
    readonly match: MailFilterMatch;
    readonly items: readonly MailFilterCondition[];
}

export type MailFilterStep = (MailRuleAction | { readonly kind: "stop" }) & { readonly id: string };

export type MailFilterStepKind = MailFilterStep["kind"];

export interface MailFilterDefinition {
    readonly triggers: readonly MailFilterTrigger[];
    readonly conditions: {
        readonly match: MailFilterMatch;
        readonly groups: readonly MailFilterGroup[];
    };
    readonly actions: readonly MailFilterStep[];
}

export interface MailRule {
    readonly id: string;
    readonly name: string;
    readonly enabled: boolean;
    readonly definition: MailFilterDefinition;
}

/**
 * Which of one person's mailboxes a filter runs on. A filter is kept on the
 * mailbox it was made on (its home) and always runs there; "all", "only" and
 * "except" also run it on that person's other mailboxes, "all" and "except"
 * including ones connected later.
 */
export const MAIL_FILTER_SCOPES = ["this", "all", "only", "except"] as const;
export type MailFilterScope = (typeof MAIL_FILTER_SCOPES)[number];

export interface MailFilterReach {
    readonly scope: MailFilterScope;
    /** The mailboxes "only" runs on, or "except" leaves out. */
    readonly accounts: readonly string[];
}

export const MAIL_FILTER_HOME_ONLY: MailFilterReach = { scope: "this", accounts: [] };

/** At most this many mailboxes named in one filter's reach. */
export const MAIL_FILTER_REACH_LIMIT = 50;

/** Whether a filter kept on `home` runs on `target`. */
export function mailFilterReaches(reach: MailFilterReach, home: string, target: string): boolean {
    // Always on the mailbox it is kept on.
    if (home === target) return true;
    switch (reach.scope) {
        case "this":
            return false;
        case "all":
            return true;
        case "only":
            return reach.accounts.includes(target);
        case "except":
            return !reach.accounts.includes(target);
    }
}

/** The steps that stay on one mailbox: a folder or a label only it has, and a
 *  forward, whose checks against loops are made for the mailbox it is on. */
export const MAIL_FILTER_HOME_STEPS: readonly MailFilterStepKind[] = ["move", "label", "forward"];

export function mailFilterIsPortable(definition: MailFilterDefinition): boolean {
    return !definition.actions.some((step) => MAIL_FILTER_HOME_STEPS.includes(step.kind));
}

/** A filter as an older Polaris stored it: one flat list of conditions under
 *  one all/any, the actions, and a separate "stop" switch. */
export interface MailLegacyRule {
    readonly match: MailFilterMatch;
    readonly conditions: readonly MailRuleCondition[];
    readonly actions: readonly MailRuleAction[];
    readonly stop: boolean;
}

/** One condition as the evaluator reads it. */
export function mailConditionOf(condition: MailFilterCondition): MailRuleCondition {
    return {
        field: condition.kind,
        operator: condition.operator,
        value: condition.value,
        ...(condition.header !== undefined ? { header: condition.header } : {}),
        ...(condition.alternatives?.length ? { alternatives: condition.alternatives } : {}),
        ...(condition.caseSensitive ? { caseSensitive: true } : {}),
        ...(condition.part ? { part: condition.part } : {})
    };
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * A filter stored the old way, as a definition. How every filter saved before
 * filters were automations opens in the editor and runs on arrival.
 *
 * Read at the time it is needed rather than rewritten in the database, so
 * nothing about an existing filter changes until somebody saves it. The ids are
 * fixed from the positions, so the same row always reads back as the same
 * definition - an editor that compares what it loaded with what it would save
 * finds nothing to save. Entries that are not what a condition or an action
 * is are left out rather than guessed at: the JSON columns are only as tidy as
 * whatever wrote them.
 */
export function mailFilterFromLegacy(legacy: {
    readonly match?: unknown;
    readonly conditions?: unknown;
    readonly actions?: unknown;
    readonly stop?: unknown;
}): MailFilterDefinition {
    const conditions = (Array.isArray(legacy.conditions) ? legacy.conditions : [])
        .filter(isRecord)
        .filter(
            (entry) =>
                typeof entry.field === "string" &&
                typeof entry.operator === "string" &&
                typeof entry.value === "string"
        );
    const actions = (Array.isArray(legacy.actions) ? legacy.actions : [])
        .filter(isRecord)
        .filter((entry) => typeof entry.kind === "string" && entry.kind !== "stop");
    const items: MailFilterCondition[] = conditions.map((entry, index) => ({
        id: `cond${index}`,
        kind: entry.field as MailRuleField,
        operator: entry.operator as MailRuleOperator,
        value: entry.value as string,
        ...(typeof entry.header === "string" ? { header: entry.header } : {})
    }));
    const steps = actions.map(
        (entry, index) => ({ ...entry, id: `step${index}` }) as unknown as MailFilterStep
    );
    return {
        triggers: [{ id: "arrival", kind: "arrival" }],
        conditions: {
            match: "all",
            groups:
                items.length > 0
                    ? [{ id: "group0", match: legacy.match === "any" ? "any" : "all", items }]
                    : []
        },
        actions: legacy.stop === true ? [...steps, { id: "stop", kind: "stop" }] : steps
    };
}

/**
 * A definition in the old columns' shape, so a Polaris rolled back to before
 * filters were automations still reads every filter safely.
 *
 * Exact where the old shape can say it - one group, or groups of one condition
 * each, on the fields it knew. Where it cannot, the conditions are left empty,
 * which the old evaluator reads as "never matches": a filter that stops working
 * after a rollback is a nuisance, one that matches what it was never meant to
 * is lost mail.
 */
export function mailFilterLegacy(definition: MailFilterDefinition): MailLegacyRule {
    const { groups } = definition.conditions;
    const flat =
        groups.length === 1
            ? { match: groups[0]!.match, items: groups[0]!.items }
            : groups.every((group) => group.items.length === 1)
              ? {
                    match: definition.conditions.match,
                    items: groups.flatMap((group) => group.items)
                }
              : null;
    const expressible =
        flat !== null &&
        flat.items.every(
            (item) =>
                MAIL_LEGACY_FIELDS.includes(item.kind) &&
                !item.part &&
                mailNeedsValue(item.operator)
        );
    return {
        match: flat?.match ?? "all",
        conditions:
            expressible && flat
                ? flat.items.map(({ kind, operator, value }) => ({ field: kind, operator, value }))
                : [],
        actions: definition.actions
            .filter((step): step is MailRuleAction & { id: string } => step.kind !== "stop")
            .map(({ id: _id, ...action }) => action as MailRuleAction),
        stop: mailFilterStops(definition)
    };
}

/** Whether a filter, once it has matched, ends the walk down the list. */
export function mailFilterStops(definition: MailFilterDefinition): boolean {
    return definition.actions.some((step) => step.kind === "stop");
}

/** What a filter does to a message it matches, in order, without "stop". */
export function mailFilterActions(definition: MailFilterDefinition): MailRuleAction[] {
    return definition.actions
        .filter((step): step is MailRuleAction & { id: string } => step.kind !== "stop")
        .map(({ id: _id, ...action }) => action as MailRuleAction);
}

/** Whether a message meets a filter's conditions. No conditions at all is never
 *  a match: a filter that caught everything would be one slip from emptying an
 *  inbox. */
export function mailFilterMatches(
    definition: MailFilterDefinition,
    message: MailRuleSubject,
    testPattern?: MailPatternTest
): boolean {
    const groups = definition.conditions.groups.filter((group) => group.items.length > 0);
    if (groups.length === 0) return false;
    const holds = (group: MailFilterGroup) =>
        group.match === "any"
            ? group.items.some((item) =>
                  mailConditionHolds(mailConditionOf(item), message, testPattern)
              )
            : group.items.every((item) =>
                  mailConditionHolds(mailConditionOf(item), message, testPattern)
              );
    return definition.conditions.match === "any" ? groups.some(holds) : groups.every(holds);
}

export function mailRuleMatches(
    rule: MailRule,
    message: MailRuleSubject,
    testPattern?: MailPatternTest
): boolean {
    return rule.enabled && mailFilterMatches(rule.definition, message, testPattern);
}

/** What one walk down a mailbox's filters decided: which filters matched, and
 *  everything they say to do, in order. */
export interface MailFilterOutcome {
    readonly matched: readonly string[];
    readonly actions: readonly MailRuleAction[];
}

/**
 * Walk a person's filters, top to bottom, over one message.
 *
 * Returned rather than performed, so the same answer can be shown on a "what
 * would this have done" screen without a message being moved to find out. A
 * filter with a "stop" step ends the walk after its own actions are collected.
 */
export function mailFiltersFor(
    rules: readonly MailRule[],
    message: MailRuleSubject,
    testPattern?: MailPatternTest
): MailFilterOutcome {
    const matched: string[] = [];
    const actions: MailRuleAction[] = [];
    for (const rule of rules) {
        if (!mailRuleMatches(rule, message, testPattern)) continue;
        matched.push(rule.id);
        actions.push(...mailFilterActions(rule.definition));
        if (mailFilterStops(rule.definition)) break;
    }
    return { matched, actions };
}

/** Everything a person's rules say to do with one message, in order. */
export function mailActionsFor(
    rules: readonly MailRule[],
    message: MailRuleSubject,
    testPattern?: MailPatternTest
): readonly MailRuleAction[] {
    return mailFiltersFor(rules, message, testPattern).actions;
}

/* -------------------------------------------------------------------------- */
/* Privacy                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Hosts that exist to tell a sender that a message was opened.
 *
 * Remote content is blocked for everybody by default, so this list is not what
 * protects anybody: it is what lets the message say "this had four trackers in
 * it, from these companies" instead of "some images were blocked", which is the
 * difference between a setting people leave on and one they switch off in
 * annoyance. Being absent from this list makes a pixel unnamed, never allowed.
 *
 * enigma:allow-no-consent - these names are a blocklist, not an integration.
 * Nothing here is loaded, contacted or measured against; a host appearing in
 * this table is a host whose request has already been refused, and the only use
 * of the name beside it is a sentence on screen telling the reader who tried.
 */
const TRACKER_HOSTS: Readonly<Record<string, string>> = {
    "mailchimp.com": "Mailchimp",
    "list-manage.com": "Mailchimp",
    "mandrillapp.com": "Mailchimp",
    "sendgrid.net": "SendGrid",
    "sendgrid.com": "SendGrid",
    "hubspot.com": "HubSpot",
    "hubspotemail.net": "HubSpot",
    "hs-sites.com": "HubSpot",
    "sparkpostmail.com": "SparkPost",
    "mailgun.org": "Mailgun",
    "mailgun.net": "Mailgun",
    "postmarkapp.com": "Postmark",
    "customer.io": "Customer.io",
    "cust-io.com": "Customer.io",
    "braze.com": "Braze",
    "iterable.com": "Iterable",
    "klaviyomail.com": "Klaviyo",
    "klaviyo.com": "Klaviyo",
    "sailthru.com": "Sailthru",
    "exacttarget.com": "Salesforce",
    "exct.net": "Salesforce",
    "marketo.com": "Marketo",
    "mktoresp.com": "Marketo",
    "pardot.com": "Pardot",
    "intercom-mail.com": "Intercom",
    "intercomcdn.com": "Intercom",
    "amazonses.com": "Amazon SES",
    "mixpanel.com": "Mixpanel",
    "segment.com": "Segment",
    "bnc.lt": "Branch",
    "getresponse.com": "GetResponse",
    "sendinblue.com": "Brevo",
    "brevo.com": "Brevo",
    "sendpulse.com": "SendPulse",
    "convertkit-mail.com": "Kit",
    "ck.page": "Kit",
    "substack.com": "Substack",
    "beehiiv.com": "beehiiv",
    "mailerlite.com": "MailerLite",
    "ml-attach.com": "MailerLite",
    "constantcontact.com": "Constant Contact",
    "rs6.net": "Constant Contact",
    "campaign-archive.com": "Mailchimp",
    "streak.com": "Streak",
    "mailtrack.io": "Mailtrack",
    "bananatag.com": "Bananatag",
    "yesware.com": "Yesware",
    "mailtracker.io": "Mailtracker",
    "sidekickopen.com": "HubSpot Sales",
    "cirrusinsight.com": "Cirrus Insight",
    "outreach.io": "Outreach",
    "salesloft.com": "Salesloft",
    "hubspotlinks.com": "HubSpot",
    "doubleclick.net": "Google Ads",
    "google-analytics.com": "Google Analytics",
    "facebook.com": "Meta",
    "fb.com": "Meta"
};

export interface RemoteResource {
    readonly url: string;
    /** Its rendered size where the markup gave one, so a pixel can be named as
     *  one even when its host is not in the list above. */
    readonly width?: number;
    readonly height?: number;
}

export interface TrackerFinding {
    readonly url: string;
    /** The company, where the host says which. Empty when it is unrecognized
     *  and was judged by its size instead. */
    readonly vendor: string;
    readonly host: string;
}

/** The registered-looking tail of a host, for matching the table above. */
function hostSuffixes(host: string): readonly string[] {
    const parts = host.trim().toLowerCase().split(".");
    const out: string[] = [];
    for (let index = 0; index < parts.length - 1; index += 1)
        out.push(parts.slice(index).join("."));
    return out;
}

/** Whether this resource is there to be counted rather than to be seen. */
export function trackerFor(resource: RemoteResource): TrackerFinding | null {
    let host = "";
    try {
        host = new URL(resource.url).hostname;
    } catch {
        return null;
    }
    for (const suffix of hostSuffixes(host)) {
        const vendor = TRACKER_HOSTS[suffix];
        if (vendor) return { url: resource.url, vendor, host };
    }
    // An image nobody could see is an image nobody was meant to see.
    const tiny = (value: number | undefined) => value !== undefined && value <= 2;
    if (tiny(resource.width) && tiny(resource.height))
        return { url: resource.url, vendor: "", host };
    return null;
}

export function trackersIn(resources: readonly RemoteResource[]): readonly TrackerFinding[] {
    const found: TrackerFinding[] = [];
    const seen = new Set<string>();
    for (const resource of resources) {
        const finding = trackerFor(resource);
        if (!finding || seen.has(finding.url)) continue;
        seen.add(finding.url);
        found.push(finding);
    }
    return found;
}

/** The companies named in a set of findings, each once, for the one-line
 *  summary above the message. */
export function trackerVendors(findings: readonly TrackerFinding[]): readonly string[] {
    return [...new Set(findings.map((finding) => finding.vendor).filter(Boolean))];
}

/* -------------------------------------------------------------------------- */
/* Remote content                                                              */
/* -------------------------------------------------------------------------- */

/**
 * The parameters a link carries to say who followed it.
 *
 * Stripped from every link in a message before it is drawn, so clicking one
 * tells the far end that somebody arrived and not which somebody. It is the
 * cheapest privacy win in a mail client and the one nobody notices, which is the
 * point: the link still goes where it says it goes.
 *
 * Only parameters that are unambiguously identifiers. Anything a site might
 * actually route on stays, because a link that lands on the wrong page is worse
 * than a link that was counted.
 */
const TRACKING_PARAMS = [
    /^utm_/i,
    /^ga_/i,
    /^mc_(?:cid|eid)$/i,
    /^_hs(?:enc|mi)$/i,
    /^hsCtaTracking$/i,
    /^vero_(?:conv|id)$/i,
    /^wickedid$/i,
    /^oly_(?:anon|enc)_id$/i,
    /^mkt_tok$/i,
    /^trk$/i,
    /^trkCampaign$/i,
    /^sc_campaign$/i,
    /^ref_?src$/i,
    /^igshid$/i,
    /^fbclid$/i,
    /^gclid$/i,
    /^dclid$/i,
    /^msclkid$/i,
    /^twclid$/i,
    /^yclid$/i,
    /^s_cid$/i,
    /^ck_subscriber_id$/i,
    /^email_(?:source|campaign)$/i
];

/** The same link with the parameters that identify the reader taken off. An
 *  address that cannot be parsed comes back untouched: a link nobody can read
 *  is not a link to rewrite. */
export function cleanLink(address: string): string {
    let url: URL;
    try {
        url = new URL(address);
    } catch {
        return address;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") return address;
    let changed = false;
    for (const key of [...url.searchParams.keys()]) {
        if (!TRACKING_PARAMS.some((pattern) => pattern.test(key))) continue;
        url.searchParams.delete(key);
        changed = true;
    }
    return changed ? url.toString() : address;
}

/**
 * Every address a message would fetch from somewhere else if it were drawn.
 *
 * A scan rather than a parse, and deliberately so: this feeds the count above
 * the message and the tracker report, neither of which is a security boundary.
 * What stops the message doing anything is that it is drawn inside a sandboxed
 * frame with a policy that forbids every outside load, and that its markup goes
 * through a sanitizer in the browser first. A regular expression that missed one
 * would understate a number; it could never let one load.
 */
export function remoteResourcesIn(html: string): readonly RemoteResource[] {
    const found: RemoteResource[] = [];
    const seen = new Set<string>();
    const push = (url: string, width?: number, height?: number) => {
        const address = url.trim();
        if (!/^https?:\/\//i.test(address) || seen.has(address)) return;
        seen.add(address);
        found.push({
            url: address,
            ...(width !== undefined ? { width } : {}),
            ...(height !== undefined ? { height } : {})
        });
    };

    // Images, with whatever size the markup declared - a one-pixel image is a
    // tracker whether or not its host is one anybody has heard of.
    for (const tag of html.match(/<img\b[^>]*>/gi) ?? []) {
        const src = /\bsrc\s*=\s*["']?([^"'\s>]+)/i.exec(tag)?.[1];
        if (!src) continue;
        const width = Number(/\bwidth\s*=\s*["']?(\d+)/i.exec(tag)?.[1]);
        const height = Number(/\bheight\s*=\s*["']?(\d+)/i.exec(tag)?.[1]);
        push(
            src,
            Number.isFinite(width) ? width : undefined,
            Number.isFinite(height) ? height : undefined
        );
    }
    // Backgrounds, in an attribute or in a style, which is how the same pixel is
    // hidden from a client that only looks at img tags.
    for (const match of html.matchAll(/url\(\s*["']?([^"')]+)/gi)) push(match[1] ?? "");
    for (const match of html.matchAll(/\bbackground\s*=\s*["']?([^"'\s>]+)/gi))
        push(match[1] ?? "");
    return found;
}

/**
 * The same markup with every outside address moved out of the way.
 *
 * The address is not thrown away: it is parked on a `data-remote` attribute, so
 * pressing "show pictures" is the browser putting back what it already has
 * rather than a second request to this server for the message.
 */
export function holdRemoteContent(html: string): string {
    return (
        html
            // Every attribute that can name something to fetch. `srcset` too, or a
            // browser picking a candidate loads one after the src has been held.
            .replace(
                /\b(src|srcset|background|poster)\s*=\s*(["'])(https?:\/\/[^"']*)\2/gi,
                (_match, name: string, quote: string, url: string) =>
                    `data-remote-${name.toLowerCase()}=${quote}${url}${quote}`
            )
            // A style attribute or block can name one too, and there is no
            // attribute to rename - so the function call itself is broken.
            .replace(/url\(\s*(["']?)(https?:\/\/[^"')]+)\1\s*\)/gi, "url($1about:blank$1)")
    );
}

/**
 * A plain-text message, as markup.
 *
 * Plenty of mail has no HTML half at all - anything sent by a script, a mailing
 * list in digest mode, a colleague on a terminal client - and drawing it as
 * preformatted text leaves every address in it dead. People send links expecting
 * them to be links.
 *
 * Everything is escaped first and the linking happens on the escaped text, which
 * is the order that matters: doing it the other way round would let a message
 * containing `<a href=...>` write its own anchor. What comes out still goes
 * through the sanitizer and into the sandboxed frame like any other message, so
 * this is a convenience rather than a trust boundary.
 */
export function textToHtml(text: string): string {
    const escaped = text
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");

    // One pass, left to right, so a match is never looked at again: an address
    // that carries an email in it (`...#email=someone@example.com`) is one link,
    // not a link with a `mailto:` written into the middle of its own markup.
    // The trailing character class is what stops a sentence's full stop, comma
    // or closing bracket being swallowed into the link - the single most common
    // way an autolinker gets it wrong.
    const linked = escaped.replace(
        /\bhttps?:\/\/[^\s<>"]+|(^|[\s(])(www\.[^\s<>"]+)|\b[\w.+-]+@[\w-]+(?:\.[\w-]+)+\b/g,
        (found: string, before: string | undefined, www: string | undefined) => {
            if (www !== undefined) {
                // A bare `www.` address, which is what people actually type.
                const trimmed = www.replace(/[.,;:!?)\]}'"]+$/, "");
                const tail = www.slice(trimmed.length);
                return `${before ?? ""}<a href="https://${trimmed}">${trimmed}</a>${tail}`;
            }
            // An address somebody can write to.
            if (!/^https?:\/\//i.test(found)) return `<a href="mailto:${found}">${found}</a>`;
            // A bare http(s) address.
            const trimmed = found.replace(/[.,;:!?)\]}'"]+$/, "");
            const tail = found.slice(trimmed.length);
            return `<a href="${trimmed}">${trimmed}</a>${tail}`;
        }
    );

    // Quoted history is dimmed rather than dropped: it is what a reply is
    // answering, and hiding it entirely is how people lose the thread.
    const lines = linked
        .split(/\r?\n/)
        .map((line) => (line.startsWith("&gt;") ? `<span class="quoted">${line}</span>` : line));
    return `<div class="plain">${lines.join("\n")}</div>`;
}

/**
 * The same markup with every outside address pointed at Polaris instead.
 *
 * This is what lets a message show its pictures without telling the sender
 * anything. The browser never fetches from the sender's server: it asks this
 * Polaris, which fetches on its behalf, so what reaches a tracking pixel is the
 * server's own request - not the reader's address, not their browser, not the
 * moment they opened it beyond the moment Polaris asked.
 *
 * **`toProxy` is given the address as well as its number, and that is the whole
 * trick.** Whatever serves those pictures back has to turn a number into the
 * address it stood for, and the only way to be sure it lands on the same one is
 * to run this same function over the same markup and collect what it hands out.
 * A second function that walked the markup separately is what this used to rely
 * on, and it disagreed three ways: it skipped a repeat of an address the sender
 * used twice, it never looked at `srcset` or `poster`, and it read the
 * backgrounds in a different order. Any message with its logo in the header and
 * the footer drew the wrong picture from that point on, and the last few
 * numbers pointed at nothing at all.
 *
 * The address itself is never handed back to the browser and never travels in a
 * link, so this still cannot be turned into an open proxy by anybody typing one.
 */
export function proxyRemoteContent(
    html: string,
    toProxy: (index: number, url: string) => string
): string {
    let index = -1;
    const next = (url: string) => toProxy((index += 1), attributeUrl(url.trim()));
    return (
        html
            // Quoted or bare. A mail server hands over what the sender's client
            // wrote, and plenty of it predates anybody minding: an unquoted
            // address that slipped through here would be the one picture in the
            // message still fetched straight from its sender.
            .replace(
                /\b(src|background|poster)\s*=\s*(?:(["'])(https?:\/\/[^"']*)\2|(https?:\/\/[^\s>"'`]+))/gi,
                (
                    _match,
                    name: string,
                    quote: string | undefined,
                    quoted: string | undefined,
                    bare: string | undefined
                ) => {
                    const wrap = quote ?? '"';
                    return `${name}=${wrap}${next(quoted ?? bare ?? "")}${wrap}`;
                }
            )
            // A srcset names several addresses and the browser picks one. Only
            // the first is kept: the rest are the same picture at other sizes,
            // and a proxy that had to serve every candidate would fetch four
            // pictures to draw one. One with nothing outside in it is left alone
            // rather than numbered, or the count would move for a rewrite that
            // never happened.
            .replace(/\bsrcset\s*=\s*(["'])([^"']*)\1/gi, (match, quote: string, list: string) => {
                const first = firstRemoteCandidate(list);
                return first ? `srcset=${quote}${next(first)}${quote}` : match;
            })
            .replace(
                /url\(\s*(["']?)(https?:\/\/[^"')]+)\1\s*\)/gi,
                (_match, _quote: string, url: string) => `url(${next(url)})`
            )
    );
}

/**
 * An address as a browser reads it out of the markup: `&amp;` and the numeric
 * entities are the characters they stand for. Markup writes a query string's
 * `&` as `&amp;`, as it must; fetched verbatim, `?lat=1&amp;lon=2` is a
 * different address that a server answers with an error page.
 */
function attributeUrl(raw: string): string {
    return raw.replace(
        /&(?:#(\d{1,7})|#x([0-9a-f]{1,6})|(amp|quot|apos|lt|gt));/gi,
        (
            match,
            decimal: string | undefined,
            hex: string | undefined,
            named: string | undefined
        ) => {
            if (named) return NAMED_IN_URLS[named.toLowerCase()] ?? match;
            const point = decimal ? Number.parseInt(decimal, 10) : Number.parseInt(hex ?? "", 16);
            return Number.isInteger(point) && point > 0 && point <= 0x10ffff
                ? String.fromCodePoint(point)
                : match;
        }
    );
}

const NAMED_IN_URLS: Readonly<Record<string, string>> = {
    amp: "&",
    quot: '"',
    apos: "'",
    lt: "<",
    gt: ">"
};

/** The first address in a srcset worth fetching. A list can hold a `cid:` or a
 *  data URI, and neither is something to proxy. */
function firstRemoteCandidate(srcset: string): string {
    for (const candidate of srcset.split(",")) {
        const url = candidate.trim().split(/\s+/)[0] ?? "";
        if (/^https?:\/\//i.test(url)) return url;
    }
    return "";
}
