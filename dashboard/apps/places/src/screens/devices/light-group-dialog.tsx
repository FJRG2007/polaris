"use client";

/**
 * Making a group of lights, or changing one: its name, which of the place's
 * lights are in it, and whether they keep each other in sync. Deleting it leaves
 * the lights as they are.
 */

import * as actions from "../actions";
import { useEffect, useState } from "react";
import {
    Button,
    Checkbox,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    Switch,
    isDirty,
    useToast,
    createDepartures
} from "@polaris/ui";
import { usePlacesT } from "../use-places-t";
import { hostUi } from "@polaris/app-host/client";
import type { DeviceView } from "../../lib/device-kinds";
import { placesRefusalText } from "../../lib/refusal-text";
import { lightGroupInputSchema, type LightGroupView } from "../../lib/light-group-kinds";

const { runAction } = hostUi.runAction;

/** Groups deleted from this dialog, left out of the list while the server answers. */
export const lightGroupDepartures = createDepartures();

export function LightGroupDialog({
    target,
    placeId,
    lights,
    onClose,
    onChanged
}: {
    /** A group to change, "new" for a new one, null for closed. */
    target: LightGroupView | "new" | null;
    placeId: string;
    /** Every light at the place that can be put in a group. */
    lights: readonly DeviceView[];
    onClose: () => void;
    onChanged: () => void;
}) {
    const t = usePlacesT();
    const toast = useToast();
    const group = target !== null && target !== "new" ? target : null;
    const [name, setName] = useState("");
    const [sync, setSync] = useState(false);
    const [picked, setPicked] = useState<string[]>([]);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState("");

    useEffect(() => {
        if (target === null) return;
        setName(group?.name ?? "");
        setSync(group?.keepInSync ?? false);
        setPicked([...(group?.memberIds ?? [])]);
        setError("");
    }, [target, group]);

    const typed = name.trim();
    const nameIssueRaw = typed
        ? (lightGroupInputSchema.shape.name.safeParse(typed).error?.issues[0]?.message ?? null)
        : null;
    const nameIssue = nameIssueRaw ? placesRefusalText(t, nameIssueRaw) : null;
    const changed =
        group === null ||
        isDirty(
            { name: group.name, sync: group.keepInSync, lights: [...group.memberIds].sort().join() },
            { name: typed, sync, lights: [...picked].sort().join() }
        );
    const canSave = typed.length > 0 && !nameIssue && picked.length > 0 && changed && !saving;

    const toggle = (id: string, on: boolean) =>
        setPicked((list) => (on ? [...new Set([...list, id])] : list.filter((each) => each !== id)));

    const save = async () => {
        if (!canSave) return;
        setSaving(true);
        setError("");
        const result = await runAction(
            () =>
                actions.saveLightGroupAction(group?.id ?? null, {
                    ...(group ? {} : { placeId }),
                    name: typed,
                    keepInSync: sync,
                    deviceIds: picked
                }),
            setError
        );
        setSaving(false);
        if (!result) return;
        if (result.error) {
            setError(result.error);
            return;
        }
        onChanged();
    };

    const remove = () => {
        if (!group || saving) return;
        const { id, name } = group;
        void lightGroupDepartures
            .leave(id, () => actions.deleteLabelAction(id))
            .then((refused) => {
                if (refused === null) return onChanged();
                toast.show({ title: refused || t("lightGroups.deleteFailed", { name }) });
            });
        onClose();
    };

    return (
        <Dialog open={target !== null} onOpenChange={(next) => (next ? undefined : onClose())}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle>{group ? t("lightGroups.edit") : t("lightGroups.new")}</DialogTitle>
                    <DialogDescription>{t("lightGroups.syncHint")}</DialogDescription>
                </DialogHeader>
                <div className="flex flex-col gap-4">
                    <label className="flex flex-col gap-1.5">
                        <span className="text-xs text-muted-foreground">
                            {t("lightGroups.name")} <span className="text-danger">*</span>
                        </span>
                        <Input
                            autoFocus
                            value={name}
                            maxLength={40}
                            aria-label={t("lightGroups.name")}
                            placeholder={t("lightGroups.namePlaceholder")}
                            onChange={(event) => setName(event.target.value)}
                        />
                        {nameIssue && <span className="text-xs text-danger">{nameIssue}</span>}
                    </label>

                    <fieldset className="flex min-w-0 flex-col gap-1.5">
                        <legend className="mb-1 text-xs text-muted-foreground">
                            {t("lightGroups.members")} <span className="text-danger">*</span>
                        </legend>
                        {lights.length === 0 ? (
                            <p className="text-sm text-muted-foreground">{t("lightGroups.noLights")}</p>
                        ) : (
                            <ul className="flex max-h-56 min-w-0 flex-col gap-1 overflow-y-auto">
                                {lights.map((light) => (
                                    <li key={light.id}>
                                        <label className="flex min-w-0 items-center gap-2 text-sm">
                                            <Checkbox
                                                checked={picked.includes(light.id)}
                                                onChange={(event) =>
                                                    toggle(light.id, event.target.checked)
                                                }
                                            />
                                            <span className="min-w-0 truncate" title={light.name}>
                                                {light.name}
                                            </span>
                                        </label>
                                    </li>
                                ))}
                            </ul>
                        )}
                    </fieldset>

                    <label className="flex items-center justify-between gap-3">
                        <span className="min-w-0 text-sm">{t("lightGroups.sync")}</span>
                        <Switch
                            checked={sync}
                            onChange={setSync}
                            aria-label={t("lightGroups.sync")}
                        />
                    </label>

                    {group && (
                        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                            <span className="min-w-0 flex-[1_1_12rem] text-xs text-foreground-subtle">
                                {t("lightGroups.deleteHint")}
                            </span>
                            <Button
                                size="sm"
                                variant="outline"
                                disabled={saving}
                                onClick={() => void remove()}
                            >
                                {t("lightGroups.delete")}
                            </Button>
                        </div>
                    )}

                    {error && (
                        <p
                            role="alert"
                            className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger-ink"
                        >
                            {error}
                        </p>
                    )}
                </div>
                <DialogFooter>
                    <Button variant="ghost" onClick={onClose} disabled={saving}>
                        {t("common.cancel")}
                    </Button>
                    <Button onClick={() => void save()} disabled={!canSave}>
                        {saving ? t("deviceDialog.saving") : t("common.save")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
