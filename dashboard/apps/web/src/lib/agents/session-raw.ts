/**
 * The bytes of one file of a session's checkout, for the viewers: an image, a
 * PDF, a video. Streamed from where the checkout is and never copied here.
 *
 * Not for a computer: a person's own computer answers its workspace with
 * text, so there are no bytes to hand over from one.
 */

import { prisma } from "@polaris/db";
import { EXTRA_MARK, splitExtraPath } from "./extra-repos";
import { checkoutPath, checkoutOf, extraReposOf } from "./session-files";
import { baseBlobScript, parseBaseBlob } from "./session-changes";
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

export async function openSessionBytes(
    sessionId: string,
    rawPath: string,
    /** The file as it was at the base instead of as it is now. */
    base?: { compare?: string }
): Promise<RawFile> {
    const beside = rawPath.startsWith(EXTRA_MARK)
        ? splitExtraPath(rawPath, await extraReposOf(sessionId))
        : null;
    // A tool names files by their absolute path: one inside the checkout is
    // the same file, and anything else is refused by `checkoutPath` below.
    const asked = beside?.path ?? rawPath;
    const absolute = !beside && asked.startsWith("/");
    if (!absolute && !checkoutPath(asked)) return { kind: "missing" };
    const container = await checkoutOf(sessionId, beside?.dir);
    if (!container) return { kind: "unavailable" };
    const root = `${container.workdir}/`;
    const path = checkoutPath(
        absolute && asked.startsWith(root) ? asked.slice(root.length) : asked
    );
    if (!path) return { kind: "missing" };
    const ports = await container.open();
    const release = () => void Promise.resolve(ports.dispose?.()).catch(() => undefined);
    let reading = false;
    try {
        if (base) {
            const row = await prisma.agentSession.findUnique({
                where: { id: sessionId },
                select: { baseRef: true }
            });
            const answer = await ports.runIn(container.containerId, [
                "sh",
                "-c",
                baseBlobScript({
                    workdir: container.workdir,
                    baseRef: beside ? "" : (row?.baseRef ?? ""),
                    path,
                    compare: base.compare
                })
            ]);
            const blob = parseBaseBlob(answer.output);
            if (!blob) return { kind: "unavailable" };
            if (blob.kind !== "blob") return { kind: blob.kind };
            // The copy made for this read goes with the connection.
            const drop = () =>
                void Promise.resolve(
                    ports.runIn(container.containerId, ["rm", "-f", "--", blob.file])
                )
                    .catch(() => undefined)
                    .finally(release);
            reading = true;
            return {
                kind: "file",
                size: blob.size,
                read: async (from, to) => {
                    try {
                        const stream = await ports.readFile(container.containerId, blob.file);
                        return sliceStream(stream, from, to, drop);
                    } catch (error) {
                        drop();
                        throw error;
                    }
                }
            };
        }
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
