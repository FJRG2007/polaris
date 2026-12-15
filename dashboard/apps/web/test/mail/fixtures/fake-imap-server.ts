/**
 * A small IMAP server on a loopback port, for tests that drive the real mail
 * code - `imapflow` and all - against a mailbox whose timing they control.
 *
 * Only what the sync and the mail actions send is understood, and it behaves
 * the way RFC 3501 says a server must where that matters for a race:
 *
 * - every session keeps its own view of a mailbox, and hears about a message
 *   another session expunged only at a point where an EXPUNGE may be sent (a
 *   NOOP or a UID command, never in the middle of a sequence FETCH);
 * - `N:*` as a UID range always includes the newest message, even when N is
 *   past every uid in the mailbox (6.4.8);
 * - a move answers with COPYUID, so the caller learns the new uids.
 *
 * A test can hold one command until it lets it go (`holdNext`), which is how a
 * pass is caught halfway through while somebody else acts on the same mail.
 */

import { createServer, type Server, type Socket } from "node:net";

export interface FakeMessage {
    readonly uid: number;
    flags: Set<string>;
    readonly messageId: string;
    readonly subject: string;
    readonly from: string;
    readonly date: Date;
    readonly text: string;
}

interface Mailbox {
    readonly path: string;
    readonly messages: FakeMessage[];
    uidNext: number;
}

interface Session {
    readonly socket: Socket;
    selected: Mailbox | null;
    /** This session's view of the selected mailbox, as uids in sequence order. */
    view: number[];
    readOnly: boolean;
}

/** One message's content, kept after it is expunged: a session that has not
 *  been told yet may still FETCH it by sequence number. */
type Tombstones = Map<string, Map<number, FakeMessage>>;

export interface Hold {
    /** Resolves once the held command has arrived and is waiting. */
    readonly reached: Promise<void>;
    /** Let the held command run. */
    readonly release: () => void;
}

export class FakeImapServer {
    private readonly server: Server;

    private readonly mailboxes = new Map<string, Mailbox>();

    private readonly sessions = new Set<Session>();

    private readonly tombstones: Tombstones = new Map();

    private hold: {
        match: (line: string) => boolean;
        reached: () => void;
        gate: Promise<void>;
    } | null = null;

    /** Every command received, in order, without its tag. */
    public readonly log: string[] = [];

    public port = 0;

    public constructor(paths: readonly string[]) {
        for (const path of paths) this.mailboxes.set(path, { path, messages: [], uidNext: 1 });
        this.server = createServer((socket) => this.accept(socket));
    }

    public async start(): Promise<number> {
        await new Promise<void>((resolve) => this.server.listen(0, "127.0.0.1", resolve));
        const address = this.server.address();
        this.port = typeof address === "object" && address ? address.port : 0;
        return this.port;
    }

    public async stop(): Promise<void> {
        for (const session of this.sessions) session.socket.destroy();
        await new Promise<void>((resolve) => this.server.close(() => resolve()));
    }

    public deliver(
        path: string,
        message: Omit<FakeMessage, "uid" | "flags"> & { flags?: readonly string[] }
    ): number {
        const box = this.box(path);
        const uid = box.uidNext++;
        box.messages.push({ ...message, uid, flags: new Set(message.flags ?? []) });
        return uid;
    }

    public uids(path: string): number[] {
        return this.box(path).messages.map((message) => message.uid);
    }

    public uidNext(path: string): number {
        return this.box(path).uidNext;
    }

    /** Hold the next command whose text matches until `release` is called. */
    public holdNext(match: (line: string) => boolean): Hold {
        let reached = (): void => undefined;
        let release = (): void => undefined;
        const arrived = new Promise<void>((resolve) => (reached = resolve));
        const gate = new Promise<void>((resolve) => (release = resolve));
        this.hold = { match, reached, gate };
        return { reached: arrived, release };
    }

    private box(path: string): Mailbox {
        const box = this.mailboxes.get(path.toUpperCase() === "INBOX" ? "INBOX" : path);
        if (!box) throw new Error(`no mailbox ${path}`);
        return box;
    }

    private accept(socket: Socket): void {
        const session: Session = { socket, selected: null, view: [], readOnly: false };
        this.sessions.add(session);
        socket.on("close", () => this.sessions.delete(session));
        socket.on("error", () => undefined);
        socket.write("* OK [CAPABILITY IMAP4rev1 UIDPLUS MOVE] fixture ready\r\n");
        let buffered = "";
        let queue = Promise.resolve();
        socket.on("data", (chunk) => {
            buffered += chunk.toString("utf8");
            let end = buffered.indexOf("\r\n");
            while (end !== -1) {
                const line = buffered.slice(0, end);
                buffered = buffered.slice(end + 2);
                queue = queue.then(() => this.command(session, line)).catch(() => undefined);
                end = buffered.indexOf("\r\n");
            }
        });
    }

    private async command(session: Session, line: string): Promise<void> {
        const space = line.indexOf(" ");
        const tag = line.slice(0, space);
        const rest = line.slice(space + 1);
        this.log.push(rest);
        const held = this.hold;
        if (held && held.match(rest)) {
            this.hold = null;
            held.reached();
            await held.gate;
        }
        const out: string[] = [];
        const ok = (text = "done"): void => {
            out.push(`${tag} OK ${text}`);
        };
        const [verb = "", ...words] = rest.split(" ");
        const upper = verb.toUpperCase();
        const args = words.join(" ");
        try {
            if (upper === "CAPABILITY") {
                out.push("* CAPABILITY IMAP4rev1 UIDPLUS MOVE");
                ok();
            } else if (upper === "LOGIN" || upper === "ENABLE" || upper === "ID") {
                ok();
            } else if (upper === "LOGOUT") {
                out.push("* BYE fixture closing");
                ok();
                session.socket.end(`${out.join("\r\n")}\r\n`);
                return;
            } else if (upper === "NOOP" || upper === "CHECK") {
                this.tell(session, out);
                ok();
            } else if (upper === "LIST" || upper === "LSUB") {
                const pattern = unquote(args.slice(args.indexOf(" ") + 1));
                if (pattern === "") out.push(`* ${upper} (\\Noselect) "/" ""`);
                for (const path of this.mailboxes.keys()) {
                    if (pattern === "*" || pattern === "%" || pattern === path)
                        out.push(`* ${upper} () "/" ${quote(path)}`);
                }
                ok();
            } else if (upper === "SELECT" || upper === "EXAMINE") {
                const box = this.box(unquote(args.split(" ")[0] ?? ""));
                session.selected = box;
                session.view = box.messages.map((message) => message.uid);
                session.readOnly = upper === "EXAMINE";
                out.push("* FLAGS (\\Answered \\Flagged \\Deleted \\Seen \\Draft)");
                out.push(
                    "* OK [PERMANENTFLAGS (\\Answered \\Flagged \\Deleted \\Seen \\Draft)] ok"
                );
                out.push(`* ${session.view.length} EXISTS`);
                out.push("* 0 RECENT");
                out.push("* OK [UIDVALIDITY 1] ok");
                out.push(`* OK [UIDNEXT ${box.uidNext}] ok`);
                ok(session.readOnly ? "[READ-ONLY] done" : "[READ-WRITE] done");
            } else if (upper === "CLOSE" || upper === "UNSELECT") {
                session.selected = null;
                session.view = [];
                ok();
            } else if (upper === "STATUS") {
                const path = unquote(args.split(" ")[0] ?? "");
                const box = this.box(path);
                const unseen = box.messages.filter(
                    (message) => !message.flags.has("\\Seen")
                ).length;
                out.push(
                    `* STATUS ${quote(path)} (MESSAGES ${box.messages.length} UNSEEN ${unseen} UIDNEXT ${box.uidNext} UIDVALIDITY 1)`
                );
                ok();
            } else if (upper === "FETCH") {
                this.fetch(session, args, false, out);
                ok();
            } else if (upper === "SEARCH") {
                out.push(`* SEARCH ${this.search(session, args, false).join(" ")}`.trimEnd());
                ok();
            } else if (upper === "EXPUNGE") {
                this.expunge(session, null, out);
                ok();
            } else if (upper === "UID") {
                const [sub = "", ...more] = words;
                const subArgs = more.join(" ");
                // A UID command is a point where what this session is owed may be said.
                this.tell(session, out);
                const kind = sub.toUpperCase();
                if (kind === "FETCH") this.fetch(session, subArgs, true, out);
                else if (kind === "SEARCH")
                    out.push(`* SEARCH ${this.search(session, subArgs, true).join(" ")}`.trimEnd());
                else if (kind === "MOVE") this.move(session, subArgs, out);
                else if (kind === "STORE") this.store(session, subArgs, out);
                else if (kind === "EXPUNGE") this.expunge(session, subArgs, out);
                else throw new Error(`UID ${sub}`);
                ok();
            } else {
                out.push(`${tag} BAD unknown command`);
            }
        } catch (caught) {
            out.push(`${tag} NO ${caught instanceof Error ? caught.message : "failed"}`);
        }
        session.socket.write(`${out.join("\r\n")}\r\n`);
    }

    /** What this session is owed: expunges and arrivals it has not heard of. */
    private tell(session: Session, out: string[]): void {
        const box = session.selected;
        if (!box) return;
        const present = new Set(box.messages.map((message) => message.uid));
        for (let index = session.view.length - 1; index >= 0; index -= 1) {
            const uid = session.view[index] ?? 0;
            if (!present.has(uid)) {
                out.push(`* ${index + 1} EXPUNGE`);
                session.view.splice(index, 1);
            }
        }
        const known = new Set(session.view);
        const arrived = box.messages.filter((message) => !known.has(message.uid));
        if (arrived.length > 0) {
            session.view.push(...arrived.map((message) => message.uid));
            out.push(`* ${session.view.length} EXISTS`);
        }
    }

    private resolve(session: Session, set: string, byUid: boolean): { seq: number; uid: number }[] {
        const view = session.view;
        const max = byUid ? Math.max(0, ...view) : view.length;
        const wanted = new Set<number>();
        for (const part of set.split(",")) {
            const [low = "", high] = part.split(":");
            const from = low === "*" ? max : Number(low);
            const to = high === undefined ? from : high === "*" ? max : Number(high);
            const [a, b] = from <= to ? [from, to] : [to, from];
            for (const [index, uid] of view.entries()) {
                const key = byUid ? uid : index + 1;
                if (key >= a && key <= b) wanted.add(index);
            }
        }
        return [...wanted]
            .sort((x, y) => x - y)
            .map((index) => ({ seq: index + 1, uid: view[index] ?? 0 }));
    }

    private find(session: Session, uid: number): FakeMessage | undefined {
        const box = session.selected;
        if (!box) return undefined;
        return (
            box.messages.find((message) => message.uid === uid) ??
            this.tombstones.get(box.path)?.get(uid)
        );
    }

    private fetch(session: Session, args: string, byUid: boolean, out: string[]): void {
        const open = args.indexOf(" ");
        const set = args.slice(0, open);
        const items = args.slice(open + 1);
        for (const { seq, uid } of this.resolve(session, set, byUid)) {
            const message = this.find(session, uid);
            if (!message) continue;
            const parts: string[] = [`UID ${uid}`];
            if (/\bFLAGS\b/i.test(items)) parts.push(`FLAGS (${[...message.flags].join(" ")})`);
            if (/\bINTERNALDATE\b/i.test(items))
                parts.push(`INTERNALDATE "${imapDate(message.date)}"`);
            if (/\bRFC822\.SIZE\b/i.test(items))
                parts.push(`RFC822.SIZE ${message.text.length + 200}`);
            if (/\bENVELOPE\b/i.test(items)) parts.push(`ENVELOPE ${envelope(message)}`);
            if (/\bBODYSTRUCTURE\b/i.test(items))
                parts.push(
                    `BODYSTRUCTURE ("text" "plain" ("charset" "utf-8") NIL NIL "7bit" ${message.text.length} 1 NIL NIL NIL NIL)`
                );
            let literal = "";
            const header = /BODY\.PEEK\[(HEADER\.FIELDS \([^)]*\))\]/i.exec(items);
            if (header) literal += ` BODY[${header[1]}] {2}\r\n\r\n`;
            const part = /BODY\.PEEK\[(\d+(?:\.\d+)*|TEXT)\](?:<(\d+)\.(\d+)>)?/i.exec(items);
            if (part) {
                const from = Number(part[2] ?? 0);
                const text = message.text.slice(
                    from,
                    from + Number(part[3] ?? message.text.length)
                );
                const origin = part[2] === undefined ? "" : `<${from}>`;
                literal += ` BODY[${part[1]}]${origin} {${Buffer.byteLength(text)}}\r\n${text}`;
            }
            out.push(`* ${seq} FETCH (${parts.join(" ")}${literal})`);
        }
    }

    private search(session: Session, args: string, byUid: boolean): number[] {
        const box = session.selected;
        if (!box) return [];
        const uidSet = /UID ([\d:,*]+)/i.exec(args);
        const rows = uidSet
            ? this.resolve(session, uidSet[1] ?? "", true)
            : session.view.map((uid, index) => ({ seq: index + 1, uid }));
        // Only what is still in the mailbox: a search is answered from the store.
        const present = new Set(box.messages.map((message) => message.uid));
        return rows.filter((row) => present.has(row.uid)).map((row) => (byUid ? row.uid : row.seq));
    }

    private move(session: Session, args: string, out: string[]): void {
        const box = session.selected;
        if (!box || session.readOnly) throw new Error("not writable");
        const [set = "", ...target] = args.split(" ");
        const destination = this.box(unquote(target.join(" ")));
        const moving = this.resolve(session, set, true);
        const from: number[] = [];
        const to: number[] = [];
        for (const { uid } of moving) {
            const message = box.messages.find((one) => one.uid === uid);
            if (!message) continue;
            const landed = destination.uidNext++;
            destination.messages.push({ ...message, uid: landed, flags: new Set(message.flags) });
            this.remove(box, uid);
            from.push(uid);
            to.push(landed);
        }
        if (from.length > 0) out.push(`* OK [COPYUID 1 ${from.join(",")} ${to.join(",")}] moved`);
        this.tell(session, out);
    }

    private store(session: Session, args: string, out: string[]): void {
        const box = session.selected;
        if (!box) throw new Error("nothing selected");
        const match = /^([\d:,*]+) ([+-]?)FLAGS(\.SILENT)? \(([^)]*)\)/i.exec(args);
        if (!match) throw new Error("bad store");
        const flags = (match[4] ?? "").split(" ").filter(Boolean);
        for (const { seq, uid } of this.resolve(session, match[1] ?? "", true)) {
            const message = box.messages.find((one) => one.uid === uid);
            if (!message) continue;
            if (match[2] === "-") for (const flag of flags) message.flags.delete(flag);
            else if (match[2] === "+") for (const flag of flags) message.flags.add(flag);
            else message.flags = new Set(flags);
            if (!match[3])
                out.push(`* ${seq} FETCH (UID ${uid} FLAGS (${[...message.flags].join(" ")}))`);
        }
    }

    private expunge(session: Session, set: string | null, out: string[]): void {
        const box = session.selected;
        if (!box) throw new Error("nothing selected");
        const allowed = set
            ? new Set(this.resolve(session, set, true).map((row) => row.uid))
            : null;
        for (const message of [...box.messages]) {
            if (!message.flags.has("\\Deleted")) continue;
            if (allowed && !allowed.has(message.uid)) continue;
            this.remove(box, message.uid);
        }
        this.tell(session, out);
    }

    private remove(box: Mailbox, uid: number): void {
        const index = box.messages.findIndex((message) => message.uid === uid);
        if (index === -1) return;
        const [gone] = box.messages.splice(index, 1);
        if (!gone) return;
        const kept = this.tombstones.get(box.path) ?? new Map<number, FakeMessage>();
        kept.set(uid, gone);
        this.tombstones.set(box.path, kept);
    }
}

function unquote(value: string): string {
    return value.startsWith('"') && value.endsWith('"') ? value.slice(1, -1) : value;
}

function quote(value: string): string {
    return `"${value}"`;
}

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function imapDate(date: Date): string {
    const day = String(date.getUTCDate()).padStart(2, "0");
    const time = date.toISOString().slice(11, 19);
    return `${day}-${MONTHS[date.getUTCMonth()]}-${date.getUTCFullYear()} ${time} +0000`;
}

function envelope(message: FakeMessage): string {
    const [user, host] = message.from.split("@");
    const sender = `((NIL NIL "${user}" "${host}"))`;
    const to = `((NIL NIL "owner" "example.test"))`;
    return `("${message.date.toUTCString()}" "${message.subject}" ${sender} ${sender} ${sender} ${to} NIL NIL NIL "<${message.messageId}>")`;
}
