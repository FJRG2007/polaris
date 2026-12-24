"use client";

/**
 * Merge the selected records into one: pick the record to keep, and the others
 * fill its empty fields and go to the trash.
 */

import { useCrmT } from "./i18n";
import { messageOf, unwrap } from "./call";
import * as actions from "../actions/records";
import { useState, type FormEvent } from "react";
import { recordName, type CrmObject, type CrmRecord } from "../model/objects";
import {
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    useToast,
    RadioGroup
} from "@polaris/ui";

export interface MergeDialogProps {
    readonly object: CrmObject;
    readonly records: readonly CrmRecord[];
    readonly onMerged: (record: CrmRecord, trashed: string[]) => void;
    readonly onClose: () => void;
}

export function MergeDialog({ object, records, onMerged, onClose }: MergeDialogProps) {
    const t = useCrmT();
    const toast = useToast();
    const [keepId, setKeepId] = useState(records[0]?.id ?? "");
    const [busy, setBusy] = useState(false);

    const submit = (event: FormEvent) => {
        event.preventDefault();
        if (busy || !keepId) return;
        const ids = records.map((record) => record.id).filter((id) => id !== keepId);
        setBusy(true);
        unwrap(() => actions.mergeRecordsAction({ object, keepId, ids }), t("errors.generic"))
            .then(({ record }) => {
                toast.show({ title: t("merge.done") });
                onMerged(record, ids);
            })
            .catch((caught) => {
                toast.show({ title: t("errors.generic"), body: messageOf(caught) });
                setBusy(false);
            });
    };

    return (
        <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
            <DialogContent className="max-w-md">
                <form onSubmit={submit} className="flex flex-col gap-4">
                    <DialogHeader>
                        <DialogTitle>{t("merge.title", { count: records.length })}</DialogTitle>
                        <DialogDescription>{t("merge.keep")}</DialogDescription>
                    </DialogHeader>
                    <RadioGroup
                        aria-label={t("merge.keep")}
                        variant="row"
                        className="max-h-64 min-h-0 overflow-y-auto overscroll-contain"
                        value={keepId}
                        onValueChange={setKeepId}
                        options={records.map((record) => {
                            const name = recordName(object, record);
                            return { value: record.id, label: name, title: name };
                        })}
                    />
                    <DialogFooter>
                        <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
                            {t("actions.cancel")}
                        </Button>
                        <Button type="submit" disabled={busy || !keepId}>
                            {t("merge.confirm")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
