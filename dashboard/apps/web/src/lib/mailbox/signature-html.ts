/**
 * A signature written as HTML: what is kept of it, and what it reads as in plain text.
 *
 * Pasted HTML comes from signature generators, other clients and web pages, so it is
 * cut down to what a signature needs and every mail client draws: text formatting,
 * tables, links and images. Everything else goes, with its contents when it is code
 * (scripts, styles, frames, forms) and without them when it is only an unknown tag.
 * Built on a real parser, never on patterns over the markup, and shared by the screen
 * that previews it and the server that sends it, so the preview is what goes out.
 *
 * The plain-text rendition is what the plain part of the message carries, and what
 * the composer puts in the body under the delimiter; the send path swaps that block
 * for the HTML in the HTML part (see `spliceSignatureHtml`).
 */

import { DomUtils, parseDocument } from "htmlparser2";

type Node = ReturnType<typeof parseDocument>["children"][number];

const KEPT_TAGS = new Set([
    "a", "abbr", "b", "big", "blockquote", "br", "center", "code", "div", "em", "font", "h1", "h2",
    "h3", "h4", "h5", "h6", "hr", "i", "img", "li", "ol", "p", "pre", "s", "small", "span", "strike",
    "strong", "sub", "sup", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "u", "ul"
]);

/** Dropped with everything inside them: what they hold is code or chrome, never text. */
const DROPPED_TAGS = new Set([
    "applet", "audio", "base", "button", "canvas", "embed", "form", "frame", "frameset", "head",
    "iframe", "input", "link", "math", "meta", "noscript", "object", "option", "script", "select",
    "style", "svg", "template", "textarea", "title", "video"
]);

const VOID_TAGS = new Set(["br", "hr", "img"]);

const KEPT_ATTRIBUTES = new Set([
    "align", "alt", "bgcolor", "border", "cellpadding", "cellspacing", "color", "colspan", "dir",
    "face", "height", "rowspan", "size", "style", "title", "valign", "width"
]);

const LINK_SCHEMES = /^(?:https?:|mailto:|tel:)/i;
const IMAGE_SOURCES = /^(?:https?:|cid:|data:image\/(?:png|gif|jpe?g|webp);base64,[a-z0-9+/=\s]+$)/i;
/** What a style value may never carry: a remote load, script, or an escape that hides one. */
const UNSAFE_STYLE = /url\s*\(|expression\s*\(|javascript:|vbscript:|behavior\s*:|-moz-binding|@import|\\|<|>/i;
/** Lifted out of the message's own flow, which is how a signature draws over the mail it is in. */
const UNSAFE_POSITION = /^(?:fixed|absolute|sticky)$/i;

function escapeText(text: string): string {
    return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function escapeAttribute(value: string): string {
    return escapeText(value).replace(/"/g, "&quot;");
}

/** A URL as a browser reads it: control characters and whitespace inside it do not hide a scheme. */
function bareUrl(value: string): string {
    // eslint-disable-next-line no-control-regex
    return value.replace(/[\u0000-\u0020\u007f-\u009f]+/g, "");
}

function keptStyle(style: string): string {
    const kept: string[] = [];
    for (const declaration of style.split(";")) {
        const colon = declaration.indexOf(":");
        if (colon < 1) continue;
        const property = declaration.slice(0, colon).trim().toLowerCase();
        const value = declaration.slice(colon + 1).trim();
        if (!/^[a-z-]+$/.test(property) || !value || UNSAFE_STYLE.test(value)) continue;
        if (property === "position" && UNSAFE_POSITION.test(value.replace(/!important/i, "").trim())) continue;
        kept.push(`${property}: ${value}`);
    }
    return kept.join("; ");
}

function attributesOf(tag: string, attributes: Record<string, string>): string {
    const kept: string[] = [];
    for (const [rawName, rawValue] of Object.entries(attributes)) {
        const name = rawName.toLowerCase();
        let value = rawValue;
        if (name === "href") {
            if (tag !== "a" || !LINK_SCHEMES.test(bareUrl(value))) continue;
            value = value.trim();
        } else if (name === "src") {
            if (tag !== "img" || !IMAGE_SOURCES.test(bareUrl(value))) continue;
            value = value.trim();
        } else if (name === "style") {
            value = keptStyle(value);
            if (!value) continue;
        } else if (!KEPT_ATTRIBUTES.has(name)) continue;
        kept.push(` ${name}="${escapeAttribute(value)}"`);
    }
    // A link opens beside the message, and the page it opens is not handed the mail it came from.
    if (tag === "a" && kept.some((one) => one.startsWith(" href="))) kept.push(' target="_blank" rel="noopener noreferrer"');
    return kept.join("");
}

function render(nodes: readonly Node[]): string {
    let out = "";
    for (const node of nodes) {
        if (DomUtils.isText(node)) out += escapeText(node.data);
        else if (DomUtils.isTag(node)) {
            const tag = node.name.toLowerCase();
            if (DROPPED_TAGS.has(tag)) continue;
            if (!KEPT_TAGS.has(tag)) {
                out += render(node.children);
                continue;
            }
            out += `<${tag}${attributesOf(tag, node.attribs)}>`;
            if (VOID_TAGS.has(tag)) continue;
            out += `${render(node.children)}</${tag}>`;
        } else if (DomUtils.isCDATA(node)) out += render(node.children);
        // Comments and directives (a doctype, `<?xml`) carry nothing a reader sees.
    }
    return out;
}

/** The signature with only what a signature may carry. Idempotent. */
export function sanitizeSignatureHtml(html: string): string {
    if (!html.trim()) return "";
    const document = parseDocument(html, { decodeEntities: true, lowerCaseTags: true, lowerCaseAttributeNames: true });
    return render(document.children).trim();
}

const BLOCK_TAGS = new Set([
    "blockquote", "center", "div", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "li", "ol", "p", "pre",
    "table", "tbody", "tfoot", "thead", "tr", "ul"
]);

function textOf(nodes: readonly Node[], into: string[]): void {
    for (const node of nodes) {
        if (DomUtils.isText(node)) into.push(node.data.replace(/\s+/g, " "));
        else if (DomUtils.isTag(node)) {
            const tag = node.name.toLowerCase();
            if (DROPPED_TAGS.has(tag)) continue;
            if (tag === "br") {
                into.push("\n");
                continue;
            }
            if (tag === "img") {
                const alt = (node.attribs.alt ?? "").trim();
                if (alt) into.push(alt);
                continue;
            }
            const block = BLOCK_TAGS.has(tag);
            if (block) into.push("\n");
            if (tag === "td" || tag === "th") into.push(" ");
            const start = into.length;
            textOf(node.children, into);
            if (tag === "a") {
                const href = (node.attribs.href ?? "").trim();
                const said = into.slice(start).join("").trim();
                const shown = href.replace(/^mailto:|^tel:/i, "");
                // A link that says where it goes is not followed by where it goes.
                const bare = shown.replace(/^https?:\/\//i, "").replace(/\/$/, "");
                if (href && LINK_SCHEMES.test(bareUrl(href)) && shown !== said && bare !== said) into.push(` <${shown}>`);
            }
            if (block) into.push("\n");
        } else if (DomUtils.isCDATA(node)) textOf(node.children, into);
    }
}

/** What the signature reads as in plain text: the plain part of the message, and the composer's body. */
export function signatureHtmlText(html: string): string {
    const clean = sanitizeSignatureHtml(html);
    if (!clean) return "";
    const parts: string[] = [];
    textOf(parseDocument(clean, { decodeEntities: true }).children, parts);
    return parts
        .join("")
        .split("\n")
        .map((line) => line.replace(/[ \t\u00a0]+/g, " ").trim())
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

/** The account's signature as text: the one the composer inserts and the plain part carries. */
export function accountSignatureText(account: {
    readonly signature: string;
    readonly signatureFormat: string;
    readonly signatureHtml: string;
}): string {
    return account.signatureFormat === "html" ? signatureHtmlText(account.signatureHtml) : account.signature;
}

/**
 * One line as the comparison reads it: the Markdown editor's escapes, its hard-break
 * backslash, autolink brackets and runs of whitespace do not make a signature another one.
 */
function comparable(text: string): string {
    return text
        .replace(/\\$/gm, "")
        .replace(/\\([\\`*_{}[\]()#+\-.!<>|~])/g, "$1")
        .replace(/[<>]/g, "")
        .replace(/\s+/g, " ")
        .trim();
}

/**
 * The body around its HTML signature: the Markdown before the delimiter, and after the
 * signature's text. Null when the body has no delimiter, or what is under it is not the
 * signature's text any more - somebody edited it for this message, and then what they
 * typed is what goes, in both parts.
 */
export function spliceSignatureHtml(
    markdown: string,
    text: string
): { readonly before: string; readonly after: string } | null {
    const wanted = comparable(text);
    if (!wanted) return null;
    const lines = markdown.split("\n");
    const delimiter = lines.findIndex((line) => /^-- ?\r?$/.test(line));
    if (delimiter < 0) return null;
    for (let end = delimiter + 1; end <= lines.length; end += 1) {
        const under = comparable(lines.slice(delimiter + 1, end).join("\n"));
        if (under === wanted) return { before: lines.slice(0, delimiter).join("\n"), after: lines.slice(end).join("\n") };
        if (under.length > wanted.length) return null;
    }
    return null;
}
