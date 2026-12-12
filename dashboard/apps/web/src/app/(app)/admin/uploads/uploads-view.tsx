"use client";

/**
 * Where the things people upload are kept: the files they attach to their work,
 * and the photos they put on their profile.
 *
 * Two separate choices rather than one, because they are not the same kind of
 * file. An attachment can be a phone video and is read once; a profile photo
 * weighs nothing and is read on every screen, so an instance may reasonably want
 * the photos on its own disk and the attachments on the NAS.
 */

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { Loader2 } from "lucide-react";
import { runAction } from "@/lib/run-action";
import type { FootageSettings } from "@/lib/footage-storage";
import type { AvatarSettings } from "@/lib/avatar-service";
import { NetworkStorageCard } from "./network-card";
import { CheckButton, SaveRow } from "./storage-controls";
import { appSettingsPath } from "@/lib/apps/app-settings";
import { ResolvedTarget, TargetPicker } from "./target-picker";
import type { WhereaboutsView } from "@/lib/storage-whereabouts/follow";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { ChatStorageSettings } from "@/lib/chat/attachments";
import type { UploadSettings } from "@/lib/tasks/attachment-service";
import {
    Button,
    Card,
    CardBody,
    ConfirmDeleteDialog,
    SizeField,
    Switch,
    cn,
    settingType
} from "@polaris/ui";
import {
    setAvatarSettingsAction,
    setChatStorageTargetAction,
    setFootageTargetAction,
    setUploadSettingsAction,
    tidyChatStorageAction
} from "./actions";

/** Megabytes are what people think in; the setting is stored in bytes. */
function toMegabytes(bytes: number): number {
    return Math.round(bytes / (1024 * 1024));
}

/**
 * Take out the folders no conversation answers for.
 *
 * Only on the chat card, because that is the storage that grew them: a
 * conversation deleted by an older build left its whole folder behind, and a
 * message deleted one at a time left an empty one named after a uuid. Nothing
 * else will ever remove either, and neither is reachable from anywhere in
 * Polaris.
 *
 * Asked first, because what it does is a recursive delete on somebody's disk and
 * a press is not a decision. It runs against every storage the instance has ever
 * written chat files to - a NAS share other people may also be using among them -
 * and nothing puts back what it takes.
 *
 * What could not be removed is said as plainly as what was. A run where half the
 * folders refused and the line only counted the other half reads as a clean
 * sweep, which is how a full disk stays full.
 */
function TidyButton() {
    const t = useTranslations("admin");
    const [asking, setAsking] = useState(false);
    const [busy, setBusy] = useState(false);
    const [said, setSaid] = useState<{ detail: string; failed: boolean } | null>(null);

    const tidy = async () => {
        setBusy(true);
        setSaid(null);
        const result = await runAction(
            () => tidyChatStorageAction(),
            () => undefined
        );
        setBusy(false);
        setAsking(false);
        if (!result || result.error) {
            setSaid({ detail: result?.error ?? t("uploads.tidy.failed"), failed: true });
            return;
        }
        const removed = result.removed ?? 0;
        const failed = result.failed ?? 0;
        const took =
            removed === 0 ? t("uploads.tidy.nothing") : t("uploads.tidy.took", { count: removed });
        setSaid({
            detail: failed === 0 ? took : t("uploads.tidy.refused", { took, count: failed }),
            failed: failed > 0
        });
    };

    return (
        <div className="flex flex-col gap-1.5">
            <div>
                <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy}
                    title={t("uploads.tidy.tooltip")}
                    onClick={() => {
                        setSaid(null);
                        setAsking(true);
                    }}
                >
                    {busy && <Loader2 className="size-4 animate-spin" />}
                    {t("uploads.tidy.button")}
                </Button>
            </div>
            {said && (
                <p
                    className={cn(
                        settingType.small,
                        said.failed ? "text-danger" : "text-muted-foreground"
                    )}
                >
                    {said.detail}
                </p>
            )}

            <ConfirmDeleteDialog
                open={asking}
                onOpenChange={(open) => !busy && setAsking(open)}
                requireTyping={false}
                name={t("uploads.tidy.name")}
                kind={t("uploads.tidy.kind")}
                title={t("uploads.tidy.title")}
                confirmLabel={t("uploads.tidy.button")}
                pending={busy}
                description={t("uploads.tidy.description")}
                question={t("uploads.tidy.question")}
                onConfirm={() => void tidy()}
            />
        </div>
    );
}

function AttachmentsCard({ settings }: { settings: UploadSettings }) {
    const t = useTranslations("admin");
    const router = useRouter();
    const [baseline, setBaseline] = useState({
        target: settings.choice,
        megabytes: toMegabytes(settings.maxBytes)
    });
    const [target, setTarget] = useState(settings.choice);
    const [megabytes, setMegabytes] = useState(String(toMegabytes(settings.maxBytes)));
    const [saving, setSaving] = useState(false);
    const [saved, setSaved] = useState(false);
    const [error, setError] = useState("");

    const limit = Number(megabytes);
    const limitValid = Number.isFinite(limit) && limit >= 1 && limit <= 10240;
    const dirty = target !== baseline.target || baseline.megabytes !== limit;

    const save = async () => {
        if (!limitValid || saving) return;
        const chosen = { target, megabytes: limit };
        setSaving(true);
        setError("");
        const result = await runAction(
            () =>
                setUploadSettingsAction({
                    target: chosen.target,
                    maxBytes: chosen.megabytes * 1024 * 1024
                }),
            setError
        );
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

    return (
        <Card>
            <CardBody className="flex flex-col gap-4 p-4">
                <div>
                    <h2 className="text-sm font-medium">{t("uploads.attachments.title")}</h2>
                    <p className={settingType.hint}>{t("uploads.attachments.intro")}</p>
                </div>

                <ResolvedTarget
                    resolved={settings.resolved}
                    automatic={t("uploads.automatic.files")}
                />

                <TargetPicker
                    label={t("uploads.whereThem")}
                    hint={t("uploads.attachments.hint")}
                    value={target}
                    options={settings.options}
                    resolvedName={settings.resolved.name}
                    onChange={(value) => {
                        setTarget(value);
                        setSaved(false);
                    }}
                />

                <label className="flex flex-col gap-1.5">
                    <span className={cn(settingType.body, "font-medium")}>
                        {t("uploads.attachments.biggest")}
                    </span>
                    <SizeField
                        value={Number(megabytes) || 0}
                        stored="MB"
                        min={1}
                        max={10240}
                        aria-label={t("uploads.attachments.biggest")}
                        onChange={(value) => {
                            setMegabytes(String(value));
                            setSaved(false);
                        }}
                    />
                    {!limitValid && (
                        <span className={settingType.error}>{t("uploads.attachments.range")}</span>
                    )}
                </label>

                <CheckButton which="tasks" />
                <SaveRow
                    dirty={dirty}
                    valid={limitValid}
                    saving={saving}
                    saved={saved}
                    error={error}
                    onSave={() => void save()}
                />
            </CardBody>
        </Card>
    );
}

function PhotosCard({ settings }: { settings: AvatarSettings }) {
    const t = useTranslations("admin");
    const router = useRouter();
    const [baseline, setBaseline] = useState({
        target: settings.choice,
        gravatar: settings.gravatar
    });
    const [target, setTarget] = useState(settings.choice);
    const [gravatar, setGravatar] = useState(settings.gravatar);
    const [saving, setSaving] = useState(false);
    const [saved, setSaved] = useState(false);
    const [error, setError] = useState("");

    const dirty = target !== baseline.target || gravatar !== baseline.gravatar;

    const save = async () => {
        if (saving) return;
        const chosen = { target, gravatar };
        setSaving(true);
        setError("");
        const result = await runAction(() => setAvatarSettingsAction(chosen), setError);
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

    return (
        <Card>
            <CardBody className="flex flex-col gap-4 p-4">
                <div>
                    <h2 className="text-sm font-medium">{t("uploads.photos.title")}</h2>
                    <p className={settingType.hint}>{t("uploads.photos.intro")}</p>
                </div>

                <ResolvedTarget
                    resolved={settings.resolved}
                    automatic={t("uploads.automatic.photos")}
                />

                <TargetPicker
                    label={t("uploads.whereThem")}
                    hint={t("uploads.photos.hint")}
                    value={target}
                    options={settings.options}
                    resolvedName={settings.resolved.name}
                    onChange={(value) => {
                        setTarget(value);
                        setSaved(false);
                    }}
                />

                <label className="flex items-start justify-between gap-4">
                    <span className="flex flex-col gap-0.5">
                        <span className={cn(settingType.body, "font-medium")}>
                            {t("uploads.photos.gravatar")}
                        </span>
                        <span className={settingType.hint}>{t("uploads.photos.gravatarHint")}</span>
                    </span>
                    <Switch
                        checked={gravatar}
                        aria-label={t("uploads.photos.gravatar")}
                        onChange={(value) => {
                            setGravatar(value);
                            setSaved(false);
                        }}
                    />
                </label>

                <CheckButton which="avatars" />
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

function ChatCard({ settings }: { settings: ChatStorageSettings }) {
    const t = useTranslations("admin");
    const router = useRouter();
    const [baseline, setBaseline] = useState(settings.choice);
    const [target, setTarget] = useState(settings.choice);
    const [saving, setSaving] = useState(false);
    const [saved, setSaved] = useState(false);
    const [error, setError] = useState("");

    const dirty = target !== baseline;

    const save = async () => {
        if (saving) return;
        const chosen = target;
        setSaving(true);
        setError("");
        const result = await runAction(
            () => setChatStorageTargetAction({ target: chosen }),
            setError
        );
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

    return (
        <Card>
            <CardBody className="flex flex-col gap-4 p-4">
                <div>
                    <h2 className="text-sm font-medium">{t("uploads.chat.title")}</h2>
                    <p className={settingType.hint}>{t("uploads.chat.intro")}</p>
                </div>

                <ResolvedTarget
                    resolved={settings.resolved}
                    automatic={t("uploads.automatic.files")}
                />

                <TargetPicker
                    label={t("uploads.whereThem")}
                    hint={t("uploads.chat.hint")}
                    value={target}
                    options={settings.options}
                    resolvedName={settings.resolved.name}
                    onChange={(value) => {
                        setTarget(value);
                        setSaved(false);
                    }}
                />

                <div className="flex flex-wrap items-start gap-2">
                    <CheckButton which="chat" />
                    <TidyButton />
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
 * Camera footage.
 *
 * Its own card because it is not like the others: it is written by machines
 * rather than by people, it arrives all day, and it is the only kind here that
 * can fill a disk without anybody doing anything. A camera may still be pointed
 * at a disk of its own - that decision lives on the camera - and this is what
 * every camera that has not been is written to.
 */
function FootageCard({ settings }: { settings: FootageSettings }) {
    const t = useTranslations("admin");
    const router = useRouter();
    const [baseline, setBaseline] = useState(settings.choice);
    const [target, setTarget] = useState(settings.choice);
    const [saving, setSaving] = useState(false);
    const [saved, setSaved] = useState(false);
    const [error, setError] = useState("");

    const dirty = target !== baseline;

    const save = async () => {
        if (saving) return;
        const chosen = target;
        setSaving(true);
        setError("");
        const result = await runAction(() => setFootageTargetAction({ target: chosen }), setError);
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

    return (
        <Card>
            <CardBody className="flex flex-col gap-4 p-4">
                <div>
                    <h2 className="text-sm font-medium">{t("uploads.footage.title")}</h2>
                    <p className={settingType.hint}>{t("uploads.footage.intro")}</p>
                </div>

                <ResolvedTarget
                    resolved={settings.resolved}
                    automatic={t("uploads.automatic.footage")}
                />

                <TargetPicker
                    label={t("uploads.footage.where")}
                    hint={t("uploads.footage.hint")}
                    value={target}
                    options={settings.options}
                    resolvedName={settings.resolved.name}
                    onChange={(value) => {
                        setTarget(value);
                        setSaved(false);
                    }}
                />

                <CheckButton which="footage" />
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
 * Where people's own drives and organizations' shelves are kept is set in
 * Drive's settings, the app they belong to. Said here, where it used to be,
 * so somebody looking for it on this screen is taken to it.
 */
function DriveStorageMoved() {
    const t = useTranslations("admin");
    return (
        <Card>
            <CardBody className="flex flex-col gap-1 p-4">
                <h2 className="text-sm font-medium">{t("uploads.driveMoved.title")}</h2>
                <p className={settingType.hint}>
                    {t.rich("uploads.driveMoved.body", {
                        link: (chunks) => (
                            <Link
                                href={appSettingsPath("drive")}
                                className="text-primary hover:underline"
                            >
                                {chunks}
                            </Link>
                        )
                    })}
                </p>
            </CardBody>
        </Card>
    );
}

export function UploadsView({
    uploads,
    avatars,
    chat,
    footage,
    network
}: {
    uploads: UploadSettings;
    avatars: AvatarSettings;
    chat: ChatStorageSettings;
    /** Absent on an instance with no Home installed - there is nothing recording,
     *  so a card about where recordings go would be a setting for a feature that
     *  is not there. */
    footage: FootageSettings | null;
    /** The storages reached at an address on the local network. */
    network: WhereaboutsView[];
}) {
    return (
        <div className="flex max-w-2xl flex-col gap-4">
            {network.length > 0 ? <NetworkStorageCard storages={network} /> : null}
            <DriveStorageMoved />
            <AttachmentsCard settings={uploads} />
            <PhotosCard settings={avatars} />
            <ChatCard settings={chat} />
            {footage ? <FootageCard settings={footage} /> : null}
        </div>
    );
}
