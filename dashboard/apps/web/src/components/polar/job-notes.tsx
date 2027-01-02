"use client";

/** The person's own instructions for each recurring job of a repository. */

import * as ui from "@polaris/ui";
import { useId, useState } from "react";
import { sendAction } from "@/lib/poll-fetch";
import * as jobs from "@/lib/polar/job-notes-shared";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function JobNotesSetting({
    initial,
    readOnly
}: {
    initial: jobs.JobNotes;
    readOnly: boolean;
}) {
    const t = useTranslations("polar");
    const id = useId();
    const toast = ui.useToast();
    const [saved, setSaved] = useState(initial);
    const [notes, setNotes] = useState(initial);
    const [busy, setBusy] = useState(false);
    const changed = jobs.NOTED_JOBS.some((job) => notes[job].trim() !== saved[job]);
    const save = async () => {
        if (busy || !changed) return;
        setBusy(true);
        const answer = await sendAction<{ notes?: jobs.JobNotes }>(
            "/api/polar/code/job-notes",
            notes
        ).catch(() => null);
        setBusy(false);
        if (!answer?.notes) {
            toast.show({ title: t("settings.jobNotes.failed") });
            return;
        }
        setSaved(answer.notes);
        setNotes(answer.notes);
    };
    return (
        <section className="flex flex-col gap-2">
            <div className="min-w-0">
                <h2 className="text-sm font-medium text-foreground">
                    {t("settings.jobNotes.title")}
                </h2>
                <p className="text-xs text-muted-foreground">{t("settings.jobNotes.intro")}</p>
            </div>
            <form
                className="flex min-w-0 flex-col gap-3 rounded-md border border-border px-3 py-3"
                onSubmit={(event) => {
                    event.preventDefault();
                    void save();
                }}
            >
                {jobs.NOTED_JOBS.map((job) => (
                    <div key={job} className="flex min-w-0 flex-col gap-1">
                        <label htmlFor={`${id}-${job}`} className="text-sm text-foreground">
                            {t(`settings.jobNotes.jobs.${job}`)}
                        </label>
                        <ui.Textarea
                            id={`${id}-${job}`}
                            rows={2}
                            value={notes[job]}
                            disabled={readOnly || busy}
                            maxLength={jobs.JOB_NOTE_MAX}
                            placeholder={t(`settings.jobNotes.examples.${job}`)}
                            onChange={(event) => setNotes({ ...notes, [job]: event.target.value })}
                        />
                    </div>
                ))}
                <ui.Button
                    type="submit"
                    size="sm"
                    variant="outline"
                    className="self-end"
                    disabled={readOnly || busy || !changed}
                >
                    {t("settings.jobNotes.save")}
                </ui.Button>
            </form>
        </section>
    );
}
