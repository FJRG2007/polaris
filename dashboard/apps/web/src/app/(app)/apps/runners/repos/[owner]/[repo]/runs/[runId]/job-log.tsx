"use client";

/**
 * A job's log. While the job runs it is what its runner has written so far,
 * when that runner is one Polaris can read; once the job ends GitHub's whole
 * log takes its place, and what was on screen stays until it has arrived.
 */

import { RowsWaiting } from "@/app/(app)/apps/runners/waiting";
import { LogViewer } from "@/components/log-viewer";
import { startDownload } from "@/lib/drive/downloads";
import { readPoll } from "@/lib/poll-fetch";
import { useEffect, useState } from "react";
import { keepTail } from "@/lib/runners/log-view";
import { Button, pollWhileVisible } from "@polaris/ui";
import type { JobLog as FinalLog, Read } from "@/lib/runners/actions-api";
import type { LiveLog } from "@/app/(app)/apps/runners/reads";
import { ProblemNote, useLive } from "@/app/(app)/apps/runners/live";
import { useTranslations } from "@/components/i18n/i18n-provider";

const EVERY_MS = 2_000;
/** Between two pieces while catching up. */
const CATCH_UP_MS = 50;
/** The most of a live log a tab holds. */
const KEPT = 2 * 1024 * 1024;

interface Tail {
    text: string;
    state: LiveLog["state"] | null;
    skipped: boolean;
}

function useLiveTail(repo: string, jobId: number, running: boolean): Tail {
    const [tail, setTail] = useState<Tail>({ text: "", state: null, skipped: false });

    useEffect(() => {
        if (!running) return;
        const controller = new AbortController();
        let cursor: { file: number; offset: number } | null = null;
        let busy = false;
        let soon = 0;
        const ask = () => {
            if (busy) return;
            busy = true;
            window.clearTimeout(soon);
            const at: Record<string, string> = cursor ? { file: String(cursor.file), offset: String(cursor.offset) } : {};
            readPoll<Read<LiveLog>>("/api/runners/job-log/live", { repo, job: String(jobId), ...at }, controller.signal)
                .then(({ data }) => {
                    busy = false;
                    if (controller.signal.aborted || !data) return;
                    if (data.state !== "live") {
                        setTail((held) => ({ ...held, state: data.state }));
                        return;
                    }
                    cursor = data.next;
                    setTail((held) => {
                        const text = keepTail(held.text + data.text, KEPT);
                        const skipped = held.skipped || data.skipped || text.length < held.text.length + data.text.length;
                        const same = held.state === "live" && held.text === text && held.skipped === skipped;
                        return same ? held : { text, state: "live", skipped };
                    });
                    if (data.more && document.visibilityState === "visible") soon = window.setTimeout(ask, CATCH_UP_MS);
                })
                // The next tick asks again from the same place.
                .catch(() => {
                    busy = false;
                });
        };
        ask();
        const stop = pollWhileVisible(ask, EVERY_MS);
        return () => {
            controller.abort();
            window.clearTimeout(soon);
            stop();
        };
    }, [repo, jobId, running]);

    return tail;
}

export function JobLog({ repo, jobId, running }: { repo: string; jobId: number; running: boolean }) {
    const t = useTranslations("runners");
    const live = useLiveTail(repo, jobId, running);
    const target = { repo, job: String(jobId) };
    const final = useLive<FinalLog | null>(
        `${running ? "log-wait" : "log"}:${repo}:${jobId}`,
        (signal) =>
            running
                ? Promise.resolve({ data: null })
                : readPoll<Read<FinalLog>>("/api/runners/job-log", target, signal),
        // GitHub can take a moment to hand the log over after the job ends.
        (data) => (running || data ? null : 5_000)
    );
    const done = running ? null : final.data;
    const text = done?.text ?? live.text;

    if (!text && !done) {
        if (running) {
            const note = live.state === "remote" ? "view.log.remote" : live.state === "live" ? "view.log.starting" : null;
            return (
                <p className="rounded-md border border-border px-3 py-2 text-xs text-muted-foreground">
                    {t(note ?? "view.log.waiting")}
                </p>
            );
        }
        return final.problem ? (
            <div className="flex flex-col items-start gap-2">
                <ProblemNote problem={final.problem} />
                <Button size="sm" variant="ghost" onClick={final.refresh}>
                    {t("status.retry")}
                </Button>
            </div>
        ) : (
            <RowsWaiting rows={2} />
        );
    }
    const note = done
        ? done.truncated
            ? t("view.log.truncated")
            : null
        : !running
          ? t("view.log.finishing")
          : live.skipped
            ? t("view.log.truncated")
            : null;

    const download = `/api/runners/job-log/download?${new URLSearchParams(target)}`;
    return (
        <div className="flex min-w-0 flex-col gap-2">
            {note ? <p className="text-xs text-muted-foreground">{note}</p> : null}
            <LogViewer
                log={text}
                name={`job-${jobId}`}
                storageKey="runner-job"
                markers
                searchable
                autoScroll={running}
                className="h-[32rem] max-h-[70vh]"
                // GitHub's whole log, once there is one; before that, what is on screen.
                onExport={done ? () => startDownload(download, `job-${jobId}.log`) : undefined}
            />
        </div>
    );
}
