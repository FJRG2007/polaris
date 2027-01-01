"use client";

/**
 * Closing a tab with something unsaved asks first, whichever way it is closed:
 * the cross, the keyboard, "close others", or another file taking its place.
 */

import * as ui from "@polaris/ui";
import { saveDraft } from "./file-editor";
import * as bench from "@/lib/polar/workbench/layout";
import { useCallback, useEffect, useState } from "react";
import * as drafts from "@/lib/polar/workbench/file-drafts";
import type { ChangeLayout, LayoutStep as Step } from "@/lib/polar/workbench/layout-keeper";
import { useTranslations } from "@/components/i18n/i18n-provider";

type FileTarget = Extract<bench.TabTarget, { kind: "file" }>;

export interface Leaving {
    readonly step: Step;
    readonly files: readonly FileTarget[];
}

function filesOf(layout: bench.WorkbenchLayout): Map<string, FileTarget> {
    const files = new Map<string, FileTarget>();
    for (const group of layout.groups)
        for (const { target } of group.tabs)
            if (target.kind === "file")
                files.set(drafts.fileKey(target.sessionId, target.path), target);
    return files;
}

export function useUnsavedGuard(layout: bench.WorkbenchLayout, setLayout: ChangeLayout) {
    const unsaved = drafts.useDrafts();
    const [leaving, setLeaving] = useState<Leaving | null>(null);
    const change = useCallback(
        (step: Step) =>
            setLayout((now) => {
                const next = step(now);
                if (next === now) return now;
                const kept = filesOf(next);
                const files = [...filesOf(now)]
                    .filter(([key]) => !kept.has(key) && drafts.draftOf(key))
                    .map(([, target]) => target);
                if (files.length === 0) return next;
                queueMicrotask(() => setLeaving({ step, files }));
                return now;
            }),
        [setLayout]
    );
    // A preview somebody typed in is a file they are working on.
    useEffect(() => {
        const typed = layout.groups
            .flatMap((group) => group.tabs)
            .filter(
                ({ preview, target }) =>
                    preview &&
                    target.kind === "file" &&
                    unsaved.has(drafts.fileKey(target.sessionId, target.path))
            );
        if (typed.length > 0)
            setLayout((now) =>
                typed.reduce((all, tab) => bench.editTab(all, tab.id, { preview: false }), now)
            );
    }, [layout, unsaved, setLayout]);
    /** With nothing unsaved left, what was asked for is done. */
    const settle = useCallback(
        (close: boolean) => {
            if (close && leaving) {
                for (const file of leaving.files)
                    drafts.setDraft(drafts.fileKey(file.sessionId, file.path), null);
                setLayout(leaving.step);
            }
            setLeaving(null);
        },
        [leaving, setLayout]
    );
    return { change, unsaved, leaving, settle };
}

export function UnsavedDialog({
    leaving,
    settle
}: {
    leaving: Leaving | null;
    settle: (close: boolean) => void;
}) {
    const t = useTranslations("polar");
    const [saving, setSaving] = useState(false);
    const [failed, setFailed] = useState<string | null>(null);
    const done = (close: boolean) => {
        setFailed(null);
        settle(close);
    };
    const save = async () => {
        setSaving(true);
        setFailed(null);
        for (const { sessionId, path } of leaving?.files ?? []) {
            const answer = await saveDraft(sessionId, path);
            if ("problem" in answer) {
                setFailed(`${path}: ${t(`bench.problem.${answer.problem}`)}`);
                return setSaving(false);
            }
        }
        setSaving(false);
        done(true);
    };
    const files = leaving?.files ?? [];
    return (
        <ui.Dialog open={leaving !== null} onOpenChange={(open) => !open && !saving && done(false)}>
            <ui.DialogContent className="max-w-md">
                <ui.DialogHeader>
                    <ui.DialogTitle>
                        {t("bench.unsaved.title", { count: files.length })}
                    </ui.DialogTitle>
                    <ui.DialogDescription>{t("bench.unsaved.body")}</ui.DialogDescription>
                </ui.DialogHeader>
                <ul className="max-h-48 space-y-1 overflow-y-auto overscroll-contain font-mono text-xs">
                    {files.map((file) => (
                        <li
                            key={`${file.sessionId}:${file.path}`}
                            className="truncate"
                            title={file.path}
                        >
                            {file.path}
                        </li>
                    ))}
                </ul>
                {failed ? (
                    <p role="alert" className="text-sm text-danger-ink">
                        {failed}
                    </p>
                ) : null}
                <div className="flex flex-wrap justify-end gap-2">
                    <ui.Button variant="ghost" disabled={saving} onClick={() => done(false)}>
                        {t("bench.unsaved.cancel")}
                    </ui.Button>
                    <ui.Button variant="outline" disabled={saving} onClick={() => done(true)}>
                        {t("bench.unsaved.discard")}
                    </ui.Button>
                    <ui.Button disabled={saving} onClick={() => void save()}>
                        {t(saving ? "bench.editor.saving" : "bench.unsaved.save")}
                    </ui.Button>
                </div>
            </ui.DialogContent>
        </ui.Dialog>
    );
}
