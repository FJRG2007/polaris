"use client";

/**
 * Make a group, or rename one. The name is normalized and checked as it is
 * typed with the same rules the server applies (`model/groups.ts`); an empty
 * name is only incomplete, so Save is switched off without an error over it.
 * A taken name comes back from the server in words and stays under the field.
 */

import { Field } from "./computer-dialog";
import { unwrap, useRemoteT } from "./i18n";
import * as actions from "../actions/groups";
import { useState, type FormEvent } from "react";
import { GROUP_NAME_MAX, groupNameProblem, normalizeGroupName, type GroupView } from "../model/groups";
import { Button, Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, Input } from "@polaris/ui";

export function GroupDialog({
    group,
    parent,
    onOpenChange,
    onSaved
}: {
    /** The group being renamed; null makes a new one. */
    group: GroupView | null;
    /** The group a new one goes inside; null makes a top-level group. */
    parent: GroupView | null;
    onOpenChange: (open: boolean) => void;
    onSaved: () => void;
}) {
    const t = useRemoteT();
    const [name, setName] = useState(group?.name ?? "");
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const clean = normalizeGroupName(name);
    const problem = groupNameProblem(clean);
    const dirty = clean !== (group?.name ?? "");
    const ready = problem === null && dirty && !saving;

    const submit = async (event: FormEvent) => {
        event.preventDefault();
        if (!ready) return;
        setSaving(true);
        setError(null);
        try {
            await unwrap(
                async () => (group ? await actions.renameGroupAction({ id: group.id, name: clean }) : await actions.createGroupAction({ name: clean, parentId: parent?.id ?? null })),
                t("errors.generic")
            );
            onSaved();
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
                    <DialogTitle className="min-w-0 break-words">
                        {group ? t("groups.renameTitle", { name: group.name }) : parent ? t("groups.newInsideTitle", { name: parent.name }) : t("groups.newTitle")}
                    </DialogTitle>
                </DialogHeader>
                <form onSubmit={submit} className="flex min-w-0 flex-col gap-3" noValidate>
                    <Field label={t("groups.name")} required problem={name.length > 0 && problem ? t(`errors.${problem}`) : null}>
                        <Input value={name} maxLength={GROUP_NAME_MAX + 20} autoFocus placeholder={t("groups.namePlaceholder")} onChange={(event) => setName(event.target.value)} />
                    </Field>
                    {error ? <p className="min-w-0 break-words text-sm text-danger">{error}</p> : null}
                    <DialogFooter>
                        <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                            {t("form.cancel")}
                        </Button>
                        <Button type="submit" aria-disabled={!ready} className={ready ? undefined : "opacity-60"}>
                            {saving ? t("form.saving") : t("form.save")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
