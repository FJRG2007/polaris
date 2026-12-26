/**
 * A signature pasted as HTML: what is kept of it, what it reads as in plain text,
 * and the message it goes out in - the markup in the HTML part, the text in the
 * plain one, and what somebody typed over it for one message winning in both.
 */

import { describe, expect, it } from "vitest";
import { composeMime, type OutgoingMessage } from "@/lib/mailbox/send";
import {
    accountSignatureText,
    sanitizeSignatureHtml,
    signatureHtmlText,
    spliceSignatureHtml
} from "@/lib/mailbox/signature-html";

const SIGNATURE = [
    '<table cellpadding="0" style="font-family: Arial; color: #333">',
    "<tr><td><img src=\"https://example.test/logo.png\" alt=\"Example Co\" width=\"40\"></td>",
    "<td><strong>Ana Ruiz</strong><br>Sales &amp; support<br>",
    '<a href="https://example.test">example.test</a> | <a href="mailto:ana@example.test">Write to me</a></td></tr>',
    "</table>"
].join("");

function decodedParts(mime: Buffer): string {
    // Quoted-printable soft breaks and escapes, enough to read the parts back.
    return mime
        .toString("utf8")
        .replace(/=\r\n/g, "")
        .replace(/=([0-9A-F]{2})/g, (_, hex: string) => String.fromCharCode(Number.parseInt(hex, 16)));
}

describe("what an HTML signature keeps", () => {
    it("keeps formatting, tables, links and images", () => {
        const clean = sanitizeSignatureHtml(SIGNATURE);
        expect(clean).toContain("<table");
        expect(clean).toContain('<img src="https://example.test/logo.png" alt="Example Co" width="40">');
        expect(clean).toContain("<strong>Ana Ruiz</strong>");
        expect(clean).toContain('href="mailto:ana@example.test"');
        expect(clean).toContain('style="font-family: Arial; color: #333"');
    });

    it("drops scripts, styles, frames and forms with what they hold", () => {
        const clean = sanitizeSignatureHtml(
            '<p>Ana</p><script>alert(1)</script><style>p{color:red}</style><iframe src="https://x.test"></iframe><form><input name="p"></form><svg><circle/></svg>'
        );
        expect(clean).toBe("<p>Ana</p>");
    });

    it("drops event handlers and script links however they are spelled", () => {
        const clean = sanitizeSignatureHtml(
            [
                '<a href="javascript:alert(1)">a</a>',
                '<a href="  JaVaScRiPt:alert(1)">b</a>',
                '<a href="java\tscript:alert(1)">c</a>',
                '<a href="javascript&colon;alert(1)">d</a>',
                '<img src="x" onerror="alert(1)">',
                '<img src="data:text/html;base64,PHNjcmlwdD4=">',
                '<p onclick="alert(1)">e</p>'
            ].join("")
        );
        expect(clean).not.toMatch(/javascript|onerror|onclick|data:text/i);
        expect(clean).not.toMatch(/href=/);
    });

    it("drops style values that load, run or escape", () => {
        const clean = sanitizeSignatureHtml(
            '<div style="color: red; background: url(https://t.test/p.gif); width: expression(alert(1)); position: fixed; font: \\75rl(x)">x</div>'
        );
        expect(clean).toBe('<div style="color: red">x</div>');
    });

    it("unwraps tags it does not know and keeps their text", () => {
        expect(sanitizeSignatureHtml("<custom-tag><b>Ana</b></custom-tag>")).toBe("<b>Ana</b>");
    });

    it("escapes text that looks like markup, and is idempotent", () => {
        const once = sanitizeSignatureHtml("<p>1 &lt; 2 &amp; &lt;b&gt;</p>");
        expect(once).toBe("<p>1 &lt; 2 &amp; &lt;b&gt;</p>");
        expect(sanitizeSignatureHtml(once)).toBe(once);
        expect(sanitizeSignatureHtml(sanitizeSignatureHtml(SIGNATURE))).toBe(sanitizeSignatureHtml(SIGNATURE));
    });

    it("opens links beside the message without handing over the mail", () => {
        expect(sanitizeSignatureHtml('<a href="https://example.test">x</a>')).toBe(
            '<a href="https://example.test" target="_blank" rel="noopener noreferrer">x</a>'
        );
    });
});

describe("what an HTML signature reads as in plain text", () => {
    it("keeps lines, image text and where links go", () => {
        expect(signatureHtmlText(SIGNATURE)).toBe(
            "Example Co Ana Ruiz\nSales & support\nexample.test | Write to me <ana@example.test>"
        );
    });

    it("is empty for markup with no text", () => {
        expect(signatureHtmlText("<script>x</script><p> </p>")).toBe("");
    });

    it("is what a mailbox signs with when it signs with HTML", () => {
        expect(accountSignatureText({ signature: "Old", signatureFormat: "html", signatureHtml: "<b>Ana</b>" })).toBe("Ana");
        expect(accountSignatureText({ signature: "Old", signatureFormat: "text", signatureHtml: "<b>Ana</b>" })).toBe("Old");
    });
});

describe("finding the signature in the body", () => {
    const text = signatureHtmlText(SIGNATURE);

    it("finds it under the delimiter, above a quote", () => {
        const body = `Thanks!\n\n-- \n${text}\n\nOn Monday, Bo wrote:\n> Hi`;
        expect(spliceSignatureHtml(body, text)).toEqual({
            before: "Thanks!\n",
            after: "\nOn Monday, Bo wrote:\n> Hi"
        });
    });

    it("reads through the editor's escapes and hard breaks", () => {
        const escaped = "Example Co Ana Ruiz\\\nSales & support\\\nexample.test | Write to me \\<ana@example.test\\>";
        expect(spliceSignatureHtml(`Hi\n\n-- \n${escaped}`, text)).not.toBeNull();
    });

    it("lets a signature edited for one message stay as typed", () => {
        expect(spliceSignatureHtml(`Hi\n\n-- \nAna, on holiday`, text)).toBeNull();
        expect(spliceSignatureHtml("Hi, no signature here", text)).toBeNull();
    });
});

describe("the message an HTML signature goes out in", () => {
    const text = signatureHtmlText(SIGNATURE);
    const message: OutgoingMessage = {
        from: { name: "Ana", address: "ana@example.test" },
        to: [{ name: "", address: "bo@example.test" }],
        cc: [],
        bcc: [],
        replyTo: "",
        subject: "Plans",
        body: `**Yes**, Thursday.\n\n-- \n${text}`,
        signatureHtml: { html: sanitizeSignatureHtml(SIGNATURE), text },
        attachments: [],
        inReplyTo: "",
        references: [],
        requestReceipt: false
    };

    it("carries the markup in the HTML part and the text in the plain part", async () => {
        const { mime } = await composeMime(message);
        const raw = decodedParts(mime);
        const [plain, html] = raw.split(/Content-Type: text\/html/i);
        expect(plain).toContain(`-- \n${text}`);
        expect(html).toContain("<strong>Yes</strong>");
        expect(html).toContain("<div>-- <br><table");
        expect(html).toContain('<img src="https://example.test/logo.png"');
        expect(html).not.toContain("Write to me &lt;ana@example.test&gt;");
    });

    it("cleans the markup again on the way out", async () => {
        const { mime } = await composeMime({
            ...message,
            body: "Hi\n\n-- \nAna",
            signatureHtml: { html: "<b>Ana</b><script>alert(1)</script>", text: "Ana" }
        });
        const html = decodedParts(mime).split(/Content-Type: text\/html/i)[1] ?? "";
        expect(html).toContain("<b>Ana</b>");
        expect(html).not.toContain("<script");
    });

    it("sends what was typed when the signature was edited for this message", async () => {
        const { mime } = await composeMime({ ...message, body: "Hi\n\n-- \nAna, on holiday" });
        const html = decodedParts(mime).split(/Content-Type: text\/html/i)[1] ?? "";
        expect(html).toContain("Ana, on holiday");
        expect(html).not.toContain("<div>-- <br>");
    });
});
