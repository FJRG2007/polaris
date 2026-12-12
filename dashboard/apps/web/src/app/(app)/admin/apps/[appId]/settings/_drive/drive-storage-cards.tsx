"use client";

/**
 * Where Drive keeps people's own drives and organizations' shelves, edited
 * from Drive's settings under Polaris apps.
 */

import { useState } from "react";
import { useRouter } from "next/navigation";
import { runAction } from "@/lib/run-action";
import { Card, CardBody, settingType } from "@polaris/ui";
import type { PersonalDriveSettings } from "@/lib/personal-drive";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { OrganizationDriveSettings } from "@/lib/organization-drive";
import { CheckButton, SaveRow } from "@/app/(app)/admin/uploads/storage-controls";
import { ResolvedTarget, TargetPicker } from "@/app/(app)/admin/uploads/target-picker";
import {
    setOrganizationDriveTargetAction,
    setPersonalDriveTargetAction
} from "@/app/(app)/admin/uploads/actions";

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
    return <DriveStorageCard settings={settings} kind="drives" />;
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
    return <DriveStorageCard settings={settings} kind="shelves" />;
}

const KINDS = {
    drives: { check: "drive", save: setPersonalDriveTargetAction },
    shelves: { check: "orgDrive", save: setOrganizationDriveTargetAction }
} as const;

function DriveStorageCard({
    settings,
    kind
}: {
    settings: PersonalDriveSettings | OrganizationDriveSettings;
    kind: keyof typeof KINDS;
}) {
    const t = useTranslations("admin");
    const router = useRouter();
    const [baseline, setBaseline] = useState(settings.choice);
    const [target, setTarget] = useState(settings.choice);
    const [saving, setSaving] = useState(false);
    const [saved, setSaved] = useState(false);
    const [error, setError] = useState("");

    const dirty = target !== baseline;
    const made = settings.existing.reduce((total, row) => total + row.count, 0);
    // Only worth saying when it would surprise: drives already sitting somewhere
    // other than where this setting now points.
    const elsewhere = settings.existing
        .filter((row) => row.targetId !== settings.resolved.id)
        .reduce((total, row) => total + row.count, 0);

    const save = async () => {
        if (saving) return;
        const chosen = target;
        setSaving(true);
        setError("");
        const result = await runAction(() => KINDS[kind].save({ target: chosen }), setError);
        setSaving(false);
        if (!result) return;
        if (result.error) {
            setError(result.error);
            return;
        }
        setBaseline(chosen);
        setSaved(true);
        router.refresh();
    };

    const words =
        kind === "drives"
            ? {
                  title: t("uploads.drives.title"),
                  intro: t("uploads.drives.intro"),
                  automatic: t("uploads.automatic.drives"),
                  hint: t("uploads.drives.hint"),
                  made:
                      elsewhere > 0
                          ? t("uploads.drives.madeElsewhere", { count: made, elsewhere })
                          : t("uploads.drives.made", { count: made })
              }
            : {
                  title: t("uploads.shelves.title"),
                  intro: t("uploads.shelves.intro"),
                  automatic: t("uploads.automatic.shelves"),
                  hint: t("uploads.shelves.hint"),
                  made:
                      elsewhere > 0
                          ? t("uploads.shelves.madeElsewhere", { count: made, elsewhere })
                          : t("uploads.shelves.made", { count: made })
              };

    return (
        <Card>
            <CardBody className="flex flex-col gap-4 p-4">
                <div>
                    <h2 className="text-sm font-medium">{words.title}</h2>
                    <p className={settingType.hint}>{words.intro}</p>
                </div>

                <ResolvedTarget resolved={settings.resolved} automatic={words.automatic} />

                <TargetPicker
                    label={t("uploads.whereThem")}
                    hint={words.hint}
                    value={target}
                    options={settings.options}
                    resolvedName={settings.resolved.name}
                    onChange={(value) => {
                        setTarget(value);
                        setSaved(false);
                    }}
                />

                {made > 0 && <p className={settingType.hint}>{words.made}</p>}

                <div>
                    <CheckButton which={KINDS[kind].check} />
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
