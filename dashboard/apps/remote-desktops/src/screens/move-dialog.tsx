"use client";

/**
 * File one or several computers in a group, or take them out of every group.
 * The choices are this shelf's groups, an inner group named with its parent.
 */

import { useMemo, useState } from "react";
import { unwrap, useRemoteT } from "./i18n";
import * as actions from "../actions/groups";
import { groupPath, orderGroups, type GroupView } from "../model/groups";
import { Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, Select } from "@polaris/ui";

const NONE = "none";

export function MoveDialog({
    ids,
    name,
    groups,
    current,
    onOpenChange,
    onMoved
}: {
    readonly ids: readonly string[];
    /** What is being moved, as the title reads it: the computer's name, or "3 computers". */
    readonly name: string;
    readonly groups: readonly GroupView[];
    /** Where one computer is now; null for none, or for a selection. */
    readonly current: string | null;
    onOpenChange: (open: boolean) => void;
    onMoved: (groupId: string | null) => void;
}) {
    const t = useRemoteT();
    const [choice, setChoice] = useState<string>(current ?? NONE);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const options = useMemo(
        () => [{ value: NONE, label: t("groups.none") }, ...orderGroups(groups).map((group) => ({ value: group.id, label: groupPath(groups, group.id) }))],
        [groups, t]
    );
    const changed = ids.length > 1 || choice !== (current ?? NONE);

    const submit = async () => {
        if (!changed || saving) return;
        setSaving(true);
        setError(null);
        const groupId = choice === NONE ? null : choice;
        try {
            await unwrap(() => actions.moveComputersAction({ ids, groupId }), t("errors.generic"));
            onMoved(groupId);
        } catch (caught) {
            setError(caught instanceof Error ? caught.message : t("errors.generic"));
        } finally {
            setSaving(false);
        }
    };

    return (
        <Dialog open onOpenChange={onOpenChange}>
            <DialogContent className="max-w-sm">
                <DialogHeader>
                    <DialogTitle className="min-w-0 break-words">{t("groups.moveTitle", { name })}</DialogTitle>
                </DialogHeader>
                <div className="flex min-w-0 flex-col gap-3">
                    <Select value={choice} onValueChange={setChoice} aria-label={t("groups.moveTo")} options={options} />
                    {groups.length === 0 ? <p className="text-sm text-muted-foreground">{t("groups.moveNone")}</p> : null}
                    {error ? <p className="min-w-0 break-words text-sm text-danger">{error}</p> : null}
                    <DialogFooter>
                        <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                            {t("form.cancel")}
                        </Button>
                        <Button type="button" aria-disabled={!changed || saving} className={changed ? undefined : "opacity-60"} onClick={() => void submit()}>
                            {saving ? t("form.saving") : t("groups.move")}
                        </Button>
                    </DialogFooter>
                </div>
            </DialogContent>
        </Dialog>
    );
}
