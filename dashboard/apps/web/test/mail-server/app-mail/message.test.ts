/** What an application may ask to be sent, what is made of it, and what is read back about it. */

import { describe, expect, it, vi } from "vitest";

vi.mock("@polaris/config", () => ({ loadEnv: () => ({ POLARIS_MASTER_KEY: "test-master-key" }) }));

const keys = await import("@/lib/mail-server/app-mail/keys");
const compose = await import("@/lib/mail-server/app-mail/compose");
const outcome = await import("@/lib/mail-server/app-mail/outcome");

const ID = "01a2c8c7-b390-76a0-ab1e-ce795717f8c4";
const SHORT = "01a2c8c7b39076a0ab1ece795717f8c4";
const base = { to: "ana@example.com", subject: "Hello", text: "Hi" };
const problem = (input: object) => {
    const parsed = compose.sendEmailSchema.safeParse({ ...base, ...input });
    return parsed.success ? null : parsed.error.issues[0]!.path[0];
};

describe("what may be sent", () => {
    it("reads addresses with and without a name, once each", () => {
        const mail = compose.sendEmailSchema.parse({
            ...base,
            from: '"Shop, Inc" <Orders@Shop.test>',
            to: ["ana@example.com", "Ana <ANA@example.com>"],
            bcc: ["ana@example.com", "leo@example.com"]
        });
        expect(mail.from).toEqual({ address: "orders@shop.test", name: "Shop, Inc" });
        expect(compose.recipientsOf(mail)).toEqual([
            { address: "ana@example.com", kind: "to" },
            { address: "leo@example.com", kind: "bcc" }
        ]);
    });

    it("refuses what could add a header, a recipient or a file name of its own", () => {
        expect(problem({ subject: "Hi\r\nBcc: x@example.com" })).toBe("subject");
        expect(problem({ headers: { "X-A": "1\r\nBcc: x@example.com" } })).toBe("headers");
        expect(problem({ headers: { Bcc: "x@example.com" } })).toBe("headers");
        expect(problem({ headers: { "return-path": "x@example.com" } })).toBe("headers");
        expect(problem({ from: "a@example.com, b@example.com" })).toBe("from");
        expect(problem({ to: [] })).toBe("to");
        expect(problem({ to: Array.from({ length: 51 }, (_, i) => `a${i}@example.com`) })).toBe("to");
        expect(problem({ text: undefined })).toBe("html");
        expect(problem({ attachments: [{ filename: "../x", content: "aGk=" }] })).toBe("attachments");
        expect(problem({ attachments: [{ filename: "x", content: "not base64!" }] })).toBe("attachments");
        expect(problem({ headers: { "X-Order": "7" } })).toBeNull();
    });
});

describe("the message", () => {
    it("writes the words of an HTML message", () => {
        const text = compose.textOf(
            "<head><title>no</title></head><style>p{}</style><h1>Hi</h1><p>It  is\n on <a href='https://a.test/x?a=1&amp;b=2'>its way</a>.</p><ul><li>One</li><li>Two</li></ul>"
        );
        expect(text).toBe("Hi\n\nIt is on its way (https://a.test/x?a=1&b=2).\n\n- One\n\n- Two");
    });

    it("rewrites only links, and leaves the rest as it was", () => {
        const html = `<p>Hi</p><!-- <a href="https://no.test"> --><A class=b title="href=x" HREF=https://a.test/?a=1&amp;b=2>go</A><a href="mailto:x@a.test">m</a><a data-track="off" href="https://a.test/code">c</a><img src="https://a.test/i.png">`;
        const seen: string[] = [];
        const out = compose.rewriteLinks(html, (url) => {
            seen.push(url);
            return "https://p.test/c?u=1&s=2";
        });
        expect(seen).toEqual(["https://a.test/?a=1&b=2"]);
        expect(out).toBe(
            html.replace("HREF=https://a.test/?a=1&amp;b=2", 'href="https://p.test/c?u=1&amp;s=2"')
        );
    });

    it("puts the open mark inside the body", () => {
        expect(compose.withOpenMark("<body>x</body></html>", "https://p.test/o?s=1")).toMatch(
            /^<body>x<img src="https:\/\/p\.test\/o\?s=1"[^>]*><\/body><\/html>$/
        );
        expect(compose.withOpenMark("x", "https://p.test/o")).toMatch(/^x<img /);
    });
});

describe("the keys", () => {
    it("reads a project's own key and no other", () => {
        const key = keys.senderKey(ID);
        expect(key).toMatch(/^pme_[\w-]{22}_[\w-]{32}$/);
        expect(keys.readSenderKey(key)).toBe(ID);
        const [prefix, , signature] = [key.slice(0, 4), key.slice(4, 26), key.slice(27)];
        const other = keys.senderKey(ID.replace("01a2", "01a3")).slice(4, 26);
        expect(keys.readSenderKey(`${prefix}${other}_${signature}`)).toBeNull();
        expect(keys.readSenderKey("pme_x")).toBeNull();
    });

    it("signs a link with where it goes", () => {
        const query = new URL(`https://p.test${keys.clickPath(ID, "https://a.test/?a=1&b=2")}`).searchParams;
        expect(query.get("u")).toBe("https://a.test/?a=1&b=2");
        expect(keys.clickIsOurs(ID, "https://a.test/?a=1&b=2", query.get("s")!)).toBe(true);
        expect(keys.clickIsOurs(ID, "https://evil.test/", query.get("s")!)).toBe(false);
    });
});

describe("what became of it", () => {
    const from = outcome.returnAddress(SHORT, "shop.test");

    it("reads the engine's notices about our own messages only", () => {
        const news = (type: string, data: object) => outcome.outcomeOf({ type, data: { from, to: "Ana@Example.com", ...data } });
        expect(news("delivery.dsn-success", { code: 250, details: "OK" })).toEqual({
            messageId: ID,
            address: "ana@example.com",
            outcome: "delivered",
            detail: "250 OK"
        });
        expect(news("delivery.dsn-perm-fail", {})?.outcome).toBe("bounced");
        expect(news("delivery.dsn-success", { from: "ana@shop.test" })).toBeNull();
        expect(news("message-ingest.ham", {})).toBeNull();
    });

    it("reads a bounce and a report of spam, and not an automatic reply", () => {
        const bounce = [
            `To: ${from}`, "Content-Type: multipart/report", "",
            "Final-Recipient: rfc822;leo@away.test", "Action: failed", "Status: 5.1.1",
            "Diagnostic-Code: smtp; 550 5.1.1 No such", " user here", ""
        ].join("\r\n");
        expect(outcome.outcomeOfReturn(bounce)).toEqual({
            messageId: ID,
            address: "leo@away.test",
            outcome: "bounced",
            detail: "550 5.1.1 No such user here"
        });
        const report = `To: ${from}\r\n\r\nFeedback-Type: abuse\r\nUser-Agent: Loop/1\r\nOriginal-Rcpt-To: <leo@away.test>\r\n`;
        expect(outcome.outcomeOfReturn(report)).toMatchObject({ outcome: "complained", address: "leo@away.test" });
        expect(outcome.outcomeOfReturn(`To: ${from}\r\nAuto-Submitted: auto-replied\r\n\r\nAway until Monday`)).toBeNull();
        expect(outcome.outcomeOfReturn("To: ana@shop.test\r\n\r\nAction: failed")).toBeNull();
    });

    it("gives up on an address that does not exist, not on a full or fussy one", () => {
        expect(outcome.addressIsBad("550 5.1.1 No such user here")).toBe(true);
        expect(outcome.addressIsBad("552 5.2.2 Mailbox full")).toBe(false);
        expect(outcome.addressIsBad("550 5.7.1 Message rejected as spam")).toBe(false);
    });
});
