/**
 * A signature written before it had an editor is lines of plain text. Opened
 * and saved in the editor, every line stays its own.
 */

import { describe, expect, it } from "vitest";
import { marked } from "marked";
import { docToMarkdown, markdownToDoc } from "@/components/rich-text/markdown";

const roundTrip = (markdown: string) => docToMarkdown(markdownToDoc(markdown));
/** The HTML the send path makes of it (`lib/mailbox/send.ts`). */
const sent = (markdown: string) => marked.parse(markdown, { async: false, gfm: true, breaks: true });

describe("a plain signature through the editor", () => {
    it("is sent with each line on its own line", () => {
        const plain = "Ada Lovelace\nAnalytical Engines Ltd\n+1 555 0100";
        expect(sent(roundTrip(plain))).toBe(sent(plain));
    });

    it("is sent with its bold and its link", () => {
        const rich = "**Ada** - [site](https://example.com)";
        expect(sent(roundTrip(rich))).toBe(sent(rich));
    });
});
