/**
 * The bytes of one file of a session's checkout, for the viewers: an image, a
 * PDF, a video. Streamed from the session's container and never copied here.
 *
 * A container session only: a person's own computer answers its workspace with
 * text, so there are no bytes to hand over from one.
 */

import { containerPorts } from "./session-ports";
import { checkoutPath, containerOf } from "./session-files";
import { sliceStream } from "@/lib/polar/workbench/file-kind";

/** The largest file handed to the browser. */
export const MAX_RAW_BYTES = 64 * 1024 * 1024;

export type RawFile =
    | {
          kind: "file";
          size: number;
          /** Called once: the connection is let go when the read ends. */
          read: (from: number, to: number) => Promise<ReadableStream<Uint8Array>>;
      }
    | { kind: "missing" | "tooLarge" | "unavailable" };

export async function openSessionBytes(sessionId: string, rawPath: string): Promise<RawFile> {
    const path = checkoutPath(rawPath);
    if (!path) return { kind: "missing" };
    const container = await containerOf(sessionId);
    if (!container) return { kind: "unavailable" };
    const ports = await containerPorts(container.hostId);
    const release = () => void Promise.resolve(ports.dispose?.()).catch(() => undefined);
    let reading = false;
    try {
        // A link is followed only while it stays inside the checkout.
        const sized = await ports.runIn(container.containerId, [
            "sh",
            "-c",
            'cd "$1" && [ -f "$2" ] && case "$(readlink -f -- "$2")" in "$(pwd -P)"/*) wc -c < "$2" ;; *) exit 1 ;; esac',
            "sh",
            container.workdir,
            path
        ]);
        const size = Number(sized.output.trim());
        if (sized.code !== 0 || !Number.isFinite(size)) return { kind: "missing" };
        if (size > MAX_RAW_BYTES) return { kind: "tooLarge" };
        reading = true;
        return {
            kind: "file",
            size,
            read: async (from, to) => {
                try {
                    const stream = await ports.readFile(
                        container.containerId,
                        `${container.workdir}/${path}`
                    );
                    return sliceStream(stream, from, to, release);
                } catch (error) {
                    release();
                    throw error;
                }
            }
        };
    } catch (error) {
        console.error(`[agent-session] ${sessionId}: could not open ${path}:`, error);
        return { kind: "unavailable" };
    } finally {
        if (!reading) release();
    }
}
