/**
 * What an application may ask to be sent, and what is made of it.
 *
 * No database and no engine here: a request in, a message out.
 */

import { z } from "zod";
import { Parser } from "htmlparser2";
import addressparser from "nodemailer/lib/addressparser";

export const MAX_RECIPIENTS = 50;
/** Attachments of one message, unpacked. */
export const MAX_ATTACHMENTS = 15 * 1024 * 1024;
/** The largest request: the attachments as base64, and the message around them. */
export const MAX_REQUEST = 24 * 1024 * 1024;

const plainAddress = z.string().email().max(254);

export interface NamedAddress {
    readonly address: string;
    readonly name: string;
}

/** `ana@example.com`, or `Ana <ana@example.com>`: exactly one, or null. */
function readAddress(value: string): NamedAddress | null {
    const found = value.length <= 400 ? addressparser(value, { flatten: true }) : [];
    const address = found[0]?.address?.trim().toLowerCase() ?? "";
    if (found.length !== 1 || !plainAddress.safeParse(address).success) return null;
    return {
        address,
        name: (found[0]!.name ?? "")
            .replace(/[\r\n]+/g, " ")
            .trim()
            .slice(0, 100)
    };
}

const NOT_AN_ADDRESS = "Not an email address";

const oneAddress = z.string().transform((value, context) => {
    const address = readAddress(value);
    if (address) return address;
    context.addIssue({ code: "custom", message: NOT_AN_ADDRESS });
    return z.NEVER;
});

const manyAddresses = z
    .union([z.string(), z.array(z.string()).max(MAX_RECIPIENTS)])
    .transform((value, context) =>
        (typeof value === "string" ? [value] : value).map((one, index) => {
            const address = readAddress(one);
            if (address) return address;
            const path = typeof value === "string" ? [] : [index];
            context.addIssue({ code: "custom", message: NOT_AN_ADDRESS, path });
            return z.NEVER;
        })
    );

/** Headers a message is made of, which are Polaris's and the engine's to write. */
const OURS =
    /^(?:from|sender|to|cc|bcc|reply-to|subject|date|message-id|return-path|received|dkim-.*|arc-.*|authentication-results|content-.*|mime-version|x-polaris-.*)$/i;

const headers = z
    .record(
        z.string().regex(/^[A-Za-z0-9-]{1,76}$/, "Not a header name"),
        z.string().regex(/^[\x20-\x7e]{0,900}$/, "Plain characters only, on one line")
    )
    .refine((all) => Object.keys(all).length <= 30, "At most 30 headers")
    .refine((all) => !Object.keys(all).some((name) => OURS.test(name)), "One of these headers cannot be set");

const attachment = z.object({
    filename: z
        .string()
        .trim()
        .min(1)
        .max(200)
        .regex(/^[^\x00-\x1f\\/]+$/, "Not a file name"),
    /** The file, as base64. */
    content: z.string().min(1).regex(/^[A-Za-z0-9+/\r\n]+={0,2}[\r\n]*$/, "Not base64"),
    contentType: z
        .string()
        .trim()
        .regex(/^[\w.+-]+\/[\w.+-]+$/, "Not a content type")
        .max(120)
        .optional(),
    /** What the HTML refers to it by, as in `<img src="cid:logo">`. */
    contentId: z.string().trim().regex(/^[\w.@-]{1,100}$/, "Not a content id").optional()
});

const sizeOf = (content: string) => Math.floor((content.length * 3) / 4);

export const sendEmailSchema = z
    .object({
        from: oneAddress.optional().describe("Left out, no-reply at the project's domain."),
        to: manyAddresses.describe("One address or up to 50, as `ana@example.com` or `Ana <ana@example.com>`."),
        cc: manyAddresses.default([]),
        bcc: manyAddresses.default([]),
        replyTo: oneAddress.optional(),
        subject: z
            .string()
            .trim()
            .min(1)
            .max(998)
            .regex(/^[^\r\n]+$/, "One line only"),
        html: z.string().max(5_000_000).optional(),
        text: z.string().max(5_000_000).optional().describe("Left out, made from the HTML."),
        headers: headers.default({}),
        attachments: z.array(attachment).max(20).default([])
    })
    .refine((mail) => mail.html?.trim() || mail.text?.trim(), {
        message: "Send html, text or both",
        path: ["html"]
    })
    .refine((mail) => mail.to.length > 0, { message: "Nobody to send it to", path: ["to"] })
    .refine((mail) => mail.to.length + mail.cc.length + mail.bcc.length <= MAX_RECIPIENTS, {
        message: `At most ${MAX_RECIPIENTS} recipients`,
        path: ["to"]
    })
    .refine(
        (mail) => mail.attachments.reduce((all, one) => all + sizeOf(one.content), 0) <= MAX_ATTACHMENTS,
        { message: "Attachments add up to more than 15 MB", path: ["attachments"] }
    );
export type OutgoingEmail = z.output<typeof sendEmailSchema>;

export type RecipientKind = "to" | "cc" | "bcc";

/** Everybody it goes to, each once. */
export function recipientsOf(mail: OutgoingEmail): { address: string; kind: RecipientKind }[] {
    const all = new Map<string, RecipientKind>();
    for (const kind of ["to", "cc", "bcc"] as const)
        for (const { address } of mail[kind]) if (!all.has(address)) all.set(address, kind);
    return [...all].map(([address, kind]) => ({ address, kind }));
}

const BLOCKS = new Set(
    "address article aside blockquote br div dl dt dd footer h1 h2 h3 h4 h5 h6 header hr li main ol p pre section table tr ul".split(" ")
);
const UNSEEN = new Set(["style", "script", "head", "title", "template"]);

/** The words of an HTML message, for a reader that shows no HTML. A link's address
 *  follows its words. */
export function textOf(html: string): string {
    let text = "";
    let hidden = 0;
    const links: (string | null)[] = [];
    const parser = new Parser({
        onopentag(name, attributes) {
            if (UNSEEN.has(name)) hidden += 1;
            if (BLOCKS.has(name)) text += "\n";
            if (name === "li") text += "- ";
            if (name === "td" || name === "th") text += " ";
            if (name === "a") links.push(/^https?:/i.test(attributes.href ?? "") ? attributes.href! : null);
        },
        ontext(words) {
            if (!hidden) text += words.replace(/\s+/g, " ");
        },
        onclosetag(name) {
            if (UNSEEN.has(name)) hidden = Math.max(0, hidden - 1);
            if (name === "a") {
                const address = links.pop();
                if (address && !text.trimEnd().endsWith(address)) text += ` (${address})`;
            }
            if (BLOCKS.has(name) && name !== "br") text += "\n";
        }
    });
    parser.write(html);
    parser.end();
    return text
        .split("\n")
        .map((line) => line.replace(/[ \t]+/g, " ").trim())
        .join("\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
}

const escaped = (value: string) => value.replaceAll("&", "&amp;").replaceAll('"', "&quot;");

/** The same tag with another `href`; its other attributes are left as written. */
function withHref(tag: string, href: string): string {
    const attribute = /([^\s"'<>/=]+)(?:\s*=\s*("[^"]*"|'[^']*'|[^\s"'>]+))?/g;
    const name = attribute.exec(tag);
    if (!name) return tag;
    for (let found = attribute.exec(tag); found; found = attribute.exec(tag)) {
        if (found[1]!.toLowerCase() !== "href" || found[2] === undefined) continue;
        return `${tag.slice(0, found.index)}href="${escaped(href)}"${tag.slice(found.index + found[0].length)}`;
    }
    return tag;
}

/**
 * Pass every link through `to`. The message is otherwise the bytes it was: only the
 * tags of links are written again. One marked `data-track="off"` is left alone, which
 * is for links that carry a sign-in code.
 */
export function rewriteLinks(html: string, to: (url: string) => string): string {
    let out = "";
    let at = 0;
    const parser = new Parser({
        onopentag(name, attributes) {
            if ((name !== "a" && name !== "area") || attributes["data-track"] === "off") return;
            const href = attributes.href?.trim() ?? "";
            if (!/^https?:\/\//i.test(href)) return;
            out += html.slice(at, parser.startIndex);
            out += withHref(html.slice(parser.startIndex, parser.endIndex + 1), to(href));
            at = parser.endIndex + 1;
        }
    });
    parser.write(html);
    parser.end();
    return out + html.slice(at);
}

/** An image nobody sees, at the end of the message. */
export function withOpenMark(html: string, url: string): string {
    const mark = `<img src="${escaped(url)}" width="1" height="1" alt="" style="display:none">`;
    const end = html.toLowerCase().lastIndexOf("</body>");
    return end < 0 ? html + mark : html.slice(0, end) + mark + html.slice(end);
}
