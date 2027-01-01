"use client";

/**
 * Bring another setup's memory file into this agent's notes. What was read is
 * shown first; nothing is saved until the person says so.
 */

import * as ui from "@polaris/ui";
import { Upload } from "lucide-react";
import { useRef, useState } from "react";
import type { Send } from "./agent-page";
import * as imports from "@/lib/polar/always-on/import-notes";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function ImportNotesButton({ send }: { send: Send }) {
    const t = useTranslations("polar");
    const input = useRef<HTMLInputElement>(null);
    const [notes, setNotes] = useState<imports.ImportedNote[] | null>(null);
    const [problem, setProblem] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);
    const read = async (file: File | undefined) => {
        setProblem(null);
        if (!file) return;
        if (file.size > imports.IMPORT_FILE_MAX_BYTES) return setProblem(t("alwaysOn.import.large"));
        const found = imports.notesFromFile(file.name, await file.text().catch(() => ""));
        if (found.length === 0) return setProblem(t("alwaysOn.import.empty"));
        setNotes(found);
    };
    const save = async () => {
        if (!notes || saving) return;
        setSaving(true);
        const left: imports.ImportedNote[] = [];
        for (const note of notes)
            if (!(await send({ action: "note", name: note.name, body: note.body })))
                left.push(note);
        setSaving(false);
        setNotes(left.length > 0 ? left : null);
        setProblem(left.length > 0 ? t("alwaysOn.import.left", { count: left.length }) : null);
    };
    return (
        <>
            <ui.Button size="sm" variant="ghost" onClick={() => input.current?.click()}>
                <Upload className="size-3.5" aria-hidden />
                {t("alwaysOn.import.open")}
            </ui.Button>
            <input
                ref={input}
                type="file"
                accept=".md,.markdown,.txt,text/markdown,text/plain"
                hidden
                onChange={(event) => {
                    const target = event.target;
                    void read(target.files?.[0]).then(() => (target.value = ""));
                }}
            />
            {problem && !notes ? (
                <p role="alert" className="w-full text-xs text-danger-ink">
                    {problem}
                </p>
            ) : null}
            <ui.Dialog
                open={notes !== null}
                onOpenChange={(open) => {
                    if (open) return;
                    setNotes(null);
                    setProblem(null);
                }}
            >
                <ui.DialogContent className="max-h-[90dvh] overflow-y-auto overscroll-contain">
                    <ui.DialogHeader>
                        <ui.DialogTitle>{t("alwaysOn.import.title")}</ui.DialogTitle>
                        <ui.DialogDescription>{t("alwaysOn.import.hint")}</ui.DialogDescription>
                    </ui.DialogHeader>
                    <ul className="divide-y divide-border">
                        {notes?.map((note) => (
                            <li key={note.name} className="min-w-0 py-2">
                                <p className="truncate text-sm font-medium" title={note.name}>
                                    {note.name}
                                </p>
                                <p className="line-clamp-3 whitespace-pre-wrap break-words text-xs text-muted-foreground">
                                    {note.body}
                                </p>
                            </li>
                        ))}
                    </ul>
                    {problem ? (
                        <p role="alert" className="text-xs text-danger-ink">
                            {problem}
                        </p>
                    ) : null}
                    <ui.DialogFooter>
                        <ui.Button disabled={saving} onClick={() => void save()}>
                            {t("alwaysOn.import.save", { count: notes?.length ?? 0 })}
                        </ui.Button>
                    </ui.DialogFooter>
                </ui.DialogContent>
            </ui.Dialog>
        </>
    );
}
