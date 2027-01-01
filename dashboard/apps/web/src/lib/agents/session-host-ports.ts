/**
 * The files of a session that runs straight on a server, reached with the shape
 * a container's ports have, over the SSH connection its commands already borrow.
 *
 * A server is somebody's own machine, so unlike a container there is a boundary
 * to keep here: a file is read or written only where its real path - links
 * followed - is inside the session's checkout, or inside the session's own
 * scratch folder. Nothing here ends a process.
 *
 * Server-only.
 */

import type { Client } from "ssh2";
import { Readable } from "node:stream";
import { borrowSsh } from "@/lib/connection-pool";
import { streamExec } from "@/lib/deploy/ports-ssh";
import { execCommand, quoteWord } from "@polaris/ssh";
import { shellPath, shellQuote } from "./session-hooks";
import { getHostConnectionUnscoped } from "@/lib/host-service";
import type { ReadableStream as NodeReadableStream } from "node:stream/web";

/** What one command may print; past it the rest is dropped. */
const MAX_OUTPUT = 200_000;

/** What reading a session's files asks of a machine. A container's ports fit it. */
export interface SessionPorts {
    runIn(ref: string, argv: readonly string[]): Promise<{ code: number; output: string }>;
    readFile(ref: string, path: string): Promise<ReadableStream<Uint8Array>>;
    dispose?(): void | Promise<void>;
}

/** The two folders of a server session that may be read, as real paths. */
export interface HostRoots {
    readonly workdir: string;
    /** Where listings and copies are left: the session's own, never `/tmp`. */
    readonly scratch: string;
}

/** Prints the checkout's real path and the scratch folder's, a line each. */
export function rootsScript(workdir: string, sessionId: string): string {
    if (!/^[A-Za-z0-9-]{1,64}$/.test(sessionId)) throw new Error("That is not a session id.");
    return [
        `s="$HOME"/${shellQuote(`.polaris/sessions/${sessionId}/scratch`)}`,
        'mkdir -p "$s" && chmod 700 "$s" || exit 1',
        `(cd ${shellPath(workdir)} && pwd -P) || exit 1`,
        'cd "$s" && pwd -P'
    ].join("\n");
}

/** Sends `$3` only when it is really a file under `$1` or `$2`. */
export const READ_SCRIPT = `f=$(readlink -f -- "$3") && [ -f "$f" ] || exit 1
for r in "$1" "$2"; do
    r=$(cd -- "$r" 2>/dev/null && pwd -P) || continue
    case $f in "$r"/*) exec cat -- "$f" ;; esac
done
exit 1`;

/**
 * Puts standard input at `$2` under the checkout `$1`, `$3` bytes of it. The
 * nearest folder already there is checked before any is made, and the file is
 * written beside and renamed over, so a broken upload leaves nothing.
 */
export const WRITE_SCRIPT = `root=$(cd -- "$1" && pwd -P) || exit 1
f=$root/$2
d=\${f%/*}
p=$d
while [ ! -e "$p" ] && [ ! -L "$p" ]; do p=\${p%/*}; done
r=$(cd -- "$p" 2>/dev/null && pwd -P) || exit 1
case $r/ in "$root"/*) ;; *) exit 1 ;; esac
mkdir -p -- "$d" || exit 1
[ -d "$f" ] && exit 1
t=$f.polaris-$$
trap 'rm -f -- "$t"' EXIT
cat > "$t" || exit 1
[ "$(wc -c < "$t" | tr -d ' ')" = "$3" ] || exit 1
if [ -f "$f" ] && [ ! -L "$f" ]; then chmod --reference="$f" "$t" 2>/dev/null; fi
mv -f -- "$t" "$f"`;

const line = (argv: readonly string[]) => argv.map(quoteWord).join(" ");

async function borrow(hostId: string) {
    const host = await getHostConnectionUnscoped(hostId);
    return borrowSsh("exec", host.id, {
        host: host.address,
        port: host.port,
        username: host.username,
        auth: host.auth,
        pinnedHostKey: host.hostKey
    });
}

async function run(client: Client, command: string, input?: string) {
    let output = "";
    const result = await execCommand(client, command, {
        input,
        onStdout: (chunk) => {
            if (output.length < MAX_OUTPUT) output += chunk.toString("utf8");
        }
    });
    return { code: result.code, output };
}

/** The ports of a server session, over one borrowed connection that `dispose`
 *  gives back: call it once the last stream has ended or been cancelled. */
export async function hostPorts(hostId: string, roots: HostRoots): Promise<SessionPorts> {
    const lease = await borrow(hostId);
    let held = true;
    return {
        runIn: (_ref, argv) => run(lease.client, line(argv)),
        readFile: (_ref, path) =>
            streamExec(
                lease.client,
                line(["sh", "-c", READ_SCRIPT, "sh", roots.workdir, roots.scratch, path]),
                path
            ),
        dispose: () => {
            if (!held) return;
            held = false;
            lease.release();
        }
    };
}

/** Where a server session's checkout really is, or null when it has none. */
export async function hostRoots(
    sessionId: string,
    hostId: string,
    workdir: string
): Promise<HostRoots | null> {
    const lease = await borrow(hostId);
    try {
        const said = await run(lease.client, "sh -s", rootsScript(workdir, sessionId));
        const [real, scratch] = said.output.split("\n");
        if (said.code !== 0 || !real?.startsWith("/") || !scratch?.startsWith("/")) return null;
        return { workdir: real, scratch };
    } finally {
        lease.release();
    }
}

/** Write a file of a server session's checkout. `path` is already checkout
 *  relative (`checkoutPath`); the bytes are passed on as they arrive. */
export async function writeHostFile(
    hostId: string,
    workdir: string,
    path: string,
    body: ReadableStream<Uint8Array> | null,
    size: number
): Promise<void> {
    const lease = await borrow(hostId);
    try {
        const command = line(["sh", "-c", WRITE_SCRIPT, "sh", workdir, path, String(size)]);
        const code = await new Promise<number>((resolve, reject) => {
            lease.client.exec(command, (error, channel) => {
                if (error || !channel) {
                    reject(error ?? new Error("could not open the exec channel"));
                    return;
                }
                channel.on("data", () => undefined);
                channel.stderr.on("data", () => undefined);
                channel.on("close", (status: number | null) => resolve(status ?? 1));
                channel.on("error", reject);
                const source = body
                    ? Readable.fromWeb(body as unknown as NodeReadableStream<Uint8Array>)
                    : Readable.from([]);
                // A body cut short ends the input, and the size check refuses it.
                source.on("error", () => channel.end());
                source.pipe(channel);
            });
        });
        if (code !== 0) throw new Error(`the server answered ${code}`);
    } finally {
        lease.release();
    }
}
