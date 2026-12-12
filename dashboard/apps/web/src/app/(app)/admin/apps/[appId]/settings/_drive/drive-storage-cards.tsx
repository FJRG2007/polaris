"use client";

/**
 * Where Drive keeps people's own drives and organizations' shelves, edited
 * from Drive's settings under Polaris apps.
 */

import { useState } from "react";
import { runAction } from "@/lib/run-action";
import { Card, CardBody, settingType } from "@polaris/ui";
import type { PersonalDriveSettings } from "@/lib/personal-drive";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { OrganizationDriveSettings } from "@/lib/organization-drive";
import { CheckButton, SaveRow } from "@/app/(app)/admin/uploads/storage-controls";
import { ResolvedTarget, TargetPicker } from "@/app/(app)/admin/uploads/target-picker";
import { setOrganizationDriveTargetAction, setPersonalDriveTargetAction } from "@/app/(app)/admin/uploads/actions";

/**
 * Where people's own drives are kept.
 *
 * The biggest thing the instance will ever hold: everything else is what
 * somebody attached to something, and this is everything they have. Changing it points the drives made from now on at the
 * new disk and moves nothing - a drive records where its files actually are when
 * it is made, so somebody who has been using Polaris for a year keeps opening
 * theirs where it is.
 */
export function DrivesCard({ settings }: { settings: PersonalDriveSettings }) {
    const t = useTranslations("admin");
    const initial = settings.choice;
    const [target, setTarget] = useState(initial);
    const [saving, setSaving] = useState(false);
    const [saved, setSaved] = useState(false);
    const [error, setError] = useState("");

    const dirty = target !== initial;
    const made = settings.existing.reduce((total, row) => total + row.count, 0);
    // Only worth saying when it would surprise: drives already sitting somewhere
    // other than where this setting now points.
    const elsewhere = settings.existing.filter((row) => row.targetId !== settings.resolved.id);

    const save = async () => {
        if (saving) return;
        setSaving(true);
        setError("");
        const result = await runAction(() => setPersonalDriveTargetAction({ target }), setError);
        setSaving(false);
        if (result?.error) {
            setError(result.error);
            return;
        }
        setSaved(true);
    };

    return (
        <Card>
            <CardBody className="flex flex-col gap-4 p-4">
                <div>
                    <h2 className="text-sm font-medium">{t("uploads.drives.title")}</h2>
                    <p className={settingType.hint}>{t("uploads.drives.intro")}</p>
                </div>

                <ResolvedTarget
                    resolved={settings.resolved}
                    automatic={t("uploads.automatic.drives")}
                />

                <TargetPicker
                    label={t("uploads.whereThem")}
                    hint={t("uploads.drives.hint")}
                    value={target}
                    options={settings.options}
                    resolvedName={settings.resolved.name}
                    onChange={(value) => {
                        setTarget(value);
                        setSaved(false);
                    }}
                />

                {made > 0 && (
                    <p className={settingType.hint}>
                        {elsewhere.length > 0
                            ? t("uploads.drives.madeElsewhere", {
                                  count: made,
                                  elsewhere: elsewhere.reduce((total, row) => total + row.count, 0)
                              })
                            : t("uploads.drives.made", { count: made })}
                    </p>
                )}

                <div>
                    <CheckButton which="drive" />
                </div>
                <SaveRow
                    dirty={dirty}
                    valid
                    saving={saving}
                    saved={saved}
                    error={error}
                    onSave={() => void save()}
                />
            </CardBody>
        </Card>
    );
}

/**
 * Where organizations' shelves are kept.
 *
 * Its own choice rather than the one above, because the two fill up for
 * different reasons: personal drives grow one person at a time, and a company's
 * holds the things everybody there works on. An instance may reasonably want the
 * company's documents on the NAS and everybody's own on the box.
 */
export function OrganizationDrivesCard({ settings }: { settings: OrganizationDriveSettings }) {
    const t = useTranslations("admin");
    const initial = settings.choice;
    const [target, setTarget] = useState(initial);
    const [saving, setSaving] = useState(false);
    const [saved, setSaved] = useState(false);
    const [error, setError] = useState("");

    const made = settings.existing.reduce((total, row) => total + row.count, 0);
    const elsewhere = settings.existing.filter((row) => row.targetId !== settings.resolved.id);

    const save = async () => {
        if (saving) return;
        setSaving(true);
        setError("");
        const result = await runAction(
            () => setOrganizationDriveTargetAction({ target }),
            setError
        );
        setSaving(false);
        if (result?.error) {
            setError(result.error);
            return;
        }
        setSaved(true);
    };

    return (
        <Card>
            <CardBody className="flex flex-col gap-4 p-4">
                <div>
                    <h2 className="text-sm font-medium">{t("uploads.shelves.title")}</h2>
                    <p className={settingType.hint}>{t("uploads.shelves.intro")}</p>
                </div>

                <ResolvedTarget
                    resolved={settings.resolved}
                    automatic={t("uploads.automatic.shelves")}
                />

                <TargetPicker
                    label={t("uploads.whereThem")}
                    hint={t("uploads.shelves.hint")}
                    value={target}
                    options={settings.options}
                    resolvedName={settings.resolved.name}
                    onChange={(value) => {
                        setTarget(value);
                        setSaved(false);
                    }}
                />

                {made > 0 && (
                    <p className={settingType.hint}>
                        {elsewhere.length > 0
                            ? t("uploads.shelves.madeElsewhere", {
                                  count: made,
                                  elsewhere: elsewhere.reduce((total, row) => total + row.count, 0)
                              })
                            : t("uploads.shelves.made", { count: made })}
                    </p>
                )}

                <div>
                    <CheckButton which="orgDrive" />
                </div>
                <SaveRow
                    dirty={target !== initial}
                    valid
                    saving={saving}
                    saved={saved}
                    error={error}
                    onSave={() => void save()}
                />
            </CardBody>
        </Card>
    );
}
