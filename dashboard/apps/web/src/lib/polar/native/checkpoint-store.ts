/**
 * A conversation's file checkpoints kept on disk, so `/rewind` reaches turns
 * an earlier process ran: the runner starts the agent once per prompt
 * (`-p --resume`), and checkpoints held only in memory ended with each turn.
 *
 * One folder per conversation, beside its transcript: `index.json` lists each
 * checkpoint's prompt and the files it keeps, and every earlier content is a
 * blob named by its SHA-256, written once and shared by every checkpoint that
 * keeps it. A save drops the blobs no checkpoint names any more. A missing or
 * unreadable folder is no checkpoints, never an error: rewinding is a help,
 * and a turn must not fail over it.
 */

import { z } from "zod";
import * as fs from "node:fs";
import * as path from "node:path";
import { createHash } from "node:crypto";
import type { Checkpoint } from "@/lib/polar/native/engine";

export interface CheckpointStore {
    load(): Checkpoint[];
    save(points: readonly Checkpoint[]): void;
}

const BLOB = /^[0-9a-f]{64}$/;

const indexSchema = z
    .array(
        z.object({
            prompt: z.string().max(1_000_000),
            at: z.number().finite(),
            messages: z.number().int().min(0),
            files: z.array(z.object({ path: z.string().min(1).max(4_096), blob: z.string().regex(BLOB).nullable() })).max(10_000)
        })
    )
    .max(1_000);

/** The store in `dir`, made on the first save. */
export function fileCheckpointStore(dir: string): CheckpointStore {
    const index = path.join(dir, "index.json");
    return {
        load() {
            let raw: unknown;
            try {
                raw = JSON.parse(fs.readFileSync(index, "utf8"));
            } catch {
                return [];
            }
            const parsed = indexSchema.safeParse(raw);
            if (!parsed.success) return [];
            const points: Checkpoint[] = [];
            for (const entry of parsed.data) {
                const files = new Map<string, Buffer | null>();
                let whole = true;
                for (const file of entry.files) {
                    if (file.blob === null) {
                        files.set(file.path, null);
                        continue;
                    }
                    try {
                        files.set(file.path, fs.readFileSync(path.join(dir, file.blob)));
                    } catch {
                        whole = false;
                    }
                }
                // A checkpoint missing a blob cannot put every file back: left out.
                if (whole) points.push({ prompt: entry.prompt, at: entry.at, messages: entry.messages, files });
            }
            return points;
        },
        save(points) {
            try {
                fs.mkdirSync(dir, { recursive: true });
                const kept = new Set<string>();
                const entries = points.map((point) => ({
                    prompt: point.prompt,
                    at: point.at,
                    messages: point.messages,
                    files: [...point.files].map(([file, before]) => {
                        if (before === null) return { path: file, blob: null };
                        const blob = createHash("sha256").update(before).digest("hex");
                        kept.add(blob);
                        const where = path.join(dir, blob);
                        if (!fs.existsSync(where)) {
                            const aside = `${where}.${process.pid}.tmp`;
                            fs.writeFileSync(aside, before);
                            fs.renameSync(aside, where);
                        }
                        return { path: file, blob };
                    })
                }));
                const aside = `${index}.${process.pid}.tmp`;
                fs.writeFileSync(aside, JSON.stringify(entries));
                fs.renameSync(aside, index);
                for (const name of fs.readdirSync(dir)) if (BLOB.test(name) && !kept.has(name)) fs.rmSync(path.join(dir, name), { force: true });
            } catch {
                // A full or read-only disk keeps the checkpoints in memory only.
            }
        }
    };
}
