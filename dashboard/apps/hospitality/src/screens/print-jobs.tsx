"use client";

/**
 * Kitchen paper that has not come out, above the screen that needs to know:
 * which table, why it is waiting, "Retry" and "Done by hand". Nothing shows
 * while everything printed.
 */

import { TOUCH } from "./touch";
import { Printer } from "lucide-react";
import { useHospitalityT, unwrap } from "./i18n";
import { useHospitalityLive } from "./live-client";
import { Button, useToast } from "@polaris/ui";
import * as actions from "../actions/print-jobs";
import type { PrintJobView } from "../lib/print-outbox";
import { useCallback, useEffect, useState } from "react";

/** How often the list is read again when nothing announces a change. */
const POLL_MS = 20_000;

export function PrintJobs({ venueId }: { venueId: string | null }) {
    const t = useHospitalityT();
    const toast = useToast();
    const [jobs, setJobs] = useState<PrintJobView[]>([]);

    const load = useCallback(() => {
        // The same empty list kept, so a render with no venue never asks for another render.
        if (!venueId) return setJobs((now) => (now.length === 0 ? now : []));
        // A read that fails keeps the list shown: a paper still owed must not vanish.
        unwrap(() => actions.readPrintJobsAction({ venueId }), t("errors.loadFailed"))
            .then((answer) => setJobs(answer.jobs))
            .catch(() => undefined);
    }, [venueId, t]);
    useEffect(load, [load]);
    useHospitalityLive(venueId, load);
    useEffect(() => {
        const timer = setInterval(load, POLL_MS);
        return () => clearInterval(timer);
    }, [load]);

    const act = (job: PrintJobView, work: typeof actions.retryPrintJobAction | typeof actions.dismissPrintJobAction) => {
        if (!venueId) return;
        const before = jobs;
        setJobs(jobs.filter((other) => other.id !== job.id));
        unwrap(() => work({ venueId, id: job.id }), t("errors.saveFailed"))
            .catch((caught: Error) => {
                setJobs(before);
                toast.show({ title: t("errors.saveFailed"), body: caught.message });
            })
            .finally(load);
    };

    if (jobs.length === 0) return null;
    const station = (name: string) => (name === "kitchen" || name === "bar" ? t(`stations.${name}`) : name);
    return (
        <ul aria-label={t("print.jobs.title")} className="flex max-h-40 min-w-0 shrink-0 flex-col divide-y divide-border overflow-y-auto border-b border-border bg-background">
            {jobs.map((job) => (
                <li key={job.id} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
                    <Printer aria-hidden className="size-4 shrink-0 text-red-700 dark:text-red-400" />
                    <div className="flex min-w-0 flex-1 basis-48 flex-col text-sm">
                        <span className="truncate font-semibold" title={job.place}>
                            {t(job.kind === "void" ? "print.jobs.void" : job.kind === "moved" ? "print.jobs.moved" : "print.jobs.order", { place: job.place || "-" })}
                        </span>
                        <span className="break-words text-muted-foreground">
                            {[job.stations.map(station).join(", "), t(`print.jobs.${job.state}`)].filter(Boolean).join(" - ")}
                        </span>
                    </div>
                    <div className="flex min-w-0 flex-wrap gap-2">
                        {job.state !== "waiting" ? (
                            <Button className={TOUCH} onClick={() => act(job, actions.retryPrintJobAction)}>
                                {t("print.jobs.retry")}
                            </Button>
                        ) : null}
                        <Button className={TOUCH} variant="outline" onClick={() => act(job, actions.dismissPrintJobAction)}>
                            {t("print.jobs.dismiss")}
                        </Button>
                    </div>
                </li>
            ))}
        </ul>
    );
}
