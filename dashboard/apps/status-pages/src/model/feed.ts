/** A page's incidents and maintenance as RSS 2.0 or Atom. Pure. */

export interface FeedEntry {
    readonly id: string;
    readonly title: string;
    readonly body: string;
    readonly at: string;
}

export interface Feed {
    readonly title: string;
    readonly url: string;
    readonly updated: string;
    readonly entries: readonly FeedEntry[];
}

/** Text as XML: markup escaped, and the control characters XML cannot hold
 *  dropped. */
export function xmlText(value: string): string {
    return value
        .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;");
}

export function renderRss(feed: Feed): string {
    return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<rss version="2.0"><channel>',
        `<title>${xmlText(feed.title)}</title>`,
        `<link>${xmlText(feed.url)}</link>`,
        `<description>${xmlText(feed.title)}</description>`,
        ...feed.entries.map((entry) =>
            [
                "<item>",
                `<title>${xmlText(entry.title)}</title>`,
                `<link>${xmlText(feed.url)}</link>`,
                `<guid isPermaLink="false">${xmlText(entry.id)}</guid>`,
                `<pubDate>${new Date(entry.at).toUTCString()}</pubDate>`,
                `<description>${xmlText(entry.body)}</description>`,
                "</item>"
            ].join("")
        ),
        "</channel></rss>",
        ""
    ].join("\n");
}

export function renderAtom(feed: Feed): string {
    return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<feed xmlns="http://www.w3.org/2005/Atom">',
        `<title>${xmlText(feed.title)}</title>`,
        `<id>${xmlText(feed.url)}</id>`,
        `<link href="${xmlText(feed.url)}"/>`,
        `<updated>${xmlText(feed.updated)}</updated>`,
        `<author><name>${xmlText(feed.title)}</name></author>`,
        ...feed.entries.map((entry) =>
            [
                "<entry>",
                `<title>${xmlText(entry.title)}</title>`,
                `<id>urn:uuid:${xmlText(entry.id)}</id>`,
                `<link href="${xmlText(feed.url)}"/>`,
                `<updated>${xmlText(entry.at)}</updated>`,
                `<content type="text">${xmlText(entry.body)}</content>`,
                "</entry>"
            ].join("")
        ),
        "</feed>",
        ""
    ].join("\n");
}
