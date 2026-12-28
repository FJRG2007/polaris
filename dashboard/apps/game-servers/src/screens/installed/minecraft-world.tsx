"use client";

/**
 * The map, and the copies of it.
 *
 * Two things an operator does here and they are not the same weight. Backing up
 * is routine and reversible, so it is one button and a list. Replacing the map is
 * neither, so it asks first and says plainly what survives it - which is the part
 * people get wrong: on Java the new world can be generated around everybody's
 * bag, stats and advancements, and the map being left behind is still on disk
 * afterwards. Nothing here destroys a world except the button that says so.
 *
 * The backups card is exported on its own because the Backups app shows the same
 * thing for every server at once, and a second copy of this list is a second
 * place for it to be wrong.
 */

import { ArchiveIntake } from "../../components/archive-intake";
import type { ArchiveInfo } from "../../lib/minecraft/archives/store";
import { formatBytes } from "@polaris/core";
import { useGameText, useSchemaText } from "../game-text";
import * as world from "../../lib/minecraft/world";
import { useCallback, useEffect, useState } from "react";
import type { WorldView } from "../../lib/minecraft/world-service";
import { WorldOptimizeCard } from "./minecraft-optimize";
import { RestoreDialog } from "./world-restore-dialog";
import { pastTrimToReview } from "../../lib/minecraft/world-trim";
import {
    BACKUP_EVERY_OPTIONS,
    MAX_KEEP_LAST,
    type BackupEvery
} from "../../lib/minecraft/backup-policy";
import {
    Archive,
    CalendarClock,
    Download,
    HardDriveDownload,
    Loader2,
    Play,
    RotateCcw,
    Sprout,
    Upload,
    Trash2,
    TriangleAlert
} from "lucide-react";
import {
    backUpWorldAction,
    deleteWorldAction,
    deleteWorldBackupAction,
    newWorldAction,
    importWorldAction,
    restoreWorldBackupAction,
    acknowledgeWorldTrimAction,
    saveBackupPolicyAction,
    switchWorldAction
} from "./minecraft-actions";
import {
    Badge,
    Button,
    Card,
    CardBody,
    CardHeader,
    CardTitle,
    Checkbox,
    ConfirmDeleteDialog,
    Dialog,
    DialogContent,
    DialogHeader,
    DialogTitle,
    Input,
    Select,
    SizeField,
    Skeleton,
    cn,
    useOptimisticRemove
} from "@polaris/ui";
import { hostUi } from "@polaris/app-host/client";

const { CopyButton } = hostUi.copyButton;
const { useDisplayFormat } = hostUi.displayFormat;

/** What every screen here needs: the view, and a way to ask for it again. */
export function useWorldView(installedAppId: string): {
    view: WorldView | null;
    error: string | null;
    reload: () => Promise<void>;
} {
    const t = useGameText("minecraft");
    const [view, setView] = useState<WorldView | null>(null);
    const [error, setError] = useState<string | null>(null);

    const reload = useCallback(async () => {
        try {
            const response = await fetch(`/api/apps/installed/${installedAppId}/minecraft/world`, {
                cache: "no-store"
            });
            const data = (await response.json()) as WorldView & { error?: string };
            if (!response.ok) {
                setError(data.error ?? t("world.readFailed"));
                return;
            }
            setError(null);
            setView(data);
        } catch {
            setError(t("world.readFailed"));
        }
    }, [installedAppId, t]);

    useEffect(() => {
        void reload();
    }, [reload]);

    return { view, error, reload };
}

export function MinecraftWorld({ installedAppId, name }: { installedAppId: string; name: string }) {
    const { view, error, reload } = useWorldView(installedAppId);

    return (
        <div className="flex flex-col gap-4">
            {/* One line for the whole screen: both cards are read out of the same
                container, so a server that cannot be reached is one fact about the
                page rather than the same sentence printed twice. */}
            <WorldMessage view={view} />
            <PastTrimNotice
                installedAppId={installedAppId}
                serverName={name}
                view={view}
                onChanged={reload}
            />
            <WorldsCard
                installedAppId={installedAppId}
                view={view}
                error={error}
                onChanged={reload}
            />
            <GameServerBackups
                installedAppId={installedAppId}
                serverName={name}
                view={view}
                onChanged={reload}
            />
            <BackupScheduleCard installedAppId={installedAppId} view={view} onChanged={reload} />
            {/* Java only: a Bedrock world is a key-value store rather than the
                region files this reads, so there is nothing here it could do. */}
            {view?.edition !== "bedrock" && (
                <WorldOptimizeCard
                    installedAppId={installedAppId}
                    serverName={name}
                    lastRun={view?.lastTrim ?? null}
                    onChanged={reload}
                />
            )}
        </div>
    );
}

/**
 * A past optimization the operator has not looked at since, with the copies from
 * before it (BUG-0009). Runs before 2026-11-21 may have been automatic, with no
 * backup, and may have removed builds; this is where somebody who never saw that
 * happen finds out, and finds the way back. Gone once they say the world is fine.
 */
function PastTrimNotice({
    installedAppId,
    serverName,
    view,
    onChanged
}: {
    installedAppId: string;
    serverName: string;
    view: WorldView | null;
    onChanged: () => Promise<void>;
}) {
    const t = useGameText("minecraft");
    const format = useDisplayFormat();
    const [busy, setBusy] = useState<string | null>(null);
    const [restoring, setRestoring] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [restored, setRestored] = useState(false);
    const run = view ? pastTrimToReview(view.lastTrim) : null;
    if (!view || !run) return null;
    const before = view.backups.filter(
        (backup) => Date.parse(backup.createdAt) < Date.parse(run.at)
    );

    async function restore(name: string): Promise<void> {
        setBusy(name);
        setError(null);
        const result = await restoreWorldBackupAction(installedAppId, name);
        setBusy(null);
        setRestoring(null);
        if (result.error) setError(result.error);
        else {
            setRestored(true);
            await onChanged();
        }
    }

    async function allThere(): Promise<void> {
        setBusy("ack");
        setError(null);
        const result = await acknowledgeWorldTrimAction(installedAppId);
        setBusy(null);
        if (result.error) setError(result.error);
        else await onChanged();
    }

    return (
        <div className="flex flex-col gap-3 rounded-md border border-warning-edge bg-warning-soft px-3 py-3">
            <div className="flex items-start gap-2">
                <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
                <div className="flex min-w-0 flex-col gap-1">
                    <p className="text-sm font-medium">
                        {t("trimNotice.title", { date: format.dateTime(run.at) })}
                    </p>
                    <p className="text-xs text-muted-foreground">
                        {t("trimNotice.body", { count: run.removed })}
                    </p>
                </div>
            </div>
            {error && <p className="text-xs text-danger">{error}</p>}
            {restored ? (
                <p className="text-xs text-muted-foreground">{t("world.restored")}</p>
            ) : before.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t("trimNotice.noBackupBefore")}</p>
            ) : (
                <div className="flex flex-col gap-1.5">
                    <p className="text-xs font-medium">{t("trimNotice.backupsBefore")}</p>
                    <ul className="flex flex-col gap-1.5">
                        {before.slice(0, 5).map((backup) => (
                            <li
                                key={backup.name}
                                className="flex items-center justify-between gap-2 rounded-md border border-border bg-background px-2.5 py-1.5 text-sm"
                            >
                                <span
                                    className="min-w-0 truncate"
                                    title={format.dateTime(backup.createdAt)}
                                >
                                    {format.dateTime(backup.createdAt)}
                                </span>
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    disabled={busy !== null}
                                    onClick={() => setRestoring(backup.name)}
                                >
                                    {busy === backup.name ? (
                                        <Loader2 className="size-4 animate-spin" />
                                    ) : (
                                        <RotateCcw className="size-4" />
                                    )}
                                    {t("world.restore")}
                                </Button>
                            </li>
                        ))}
                    </ul>
                </div>
            )}
            <div className="flex justify-end">
                <Button
                    size="sm"
                    variant="ghost"
                    disabled={busy !== null}
                    onClick={() => void allThere()}
                >
                    {busy === "ack" && <Loader2 className="size-4 animate-spin" />}
                    {t("trimNotice.allThere")}
                </Button>
            </div>
            {restoring && (
                <RestoreDialog
                    serverName={serverName}
                    pending={busy !== null}
                    onClose={() => setRestoring(null)}
                    onConfirm={() => void restore(restoring)}
                />
            )}
        </div>
    );
}

/** Why the lists are empty, when they are. */
export function WorldMessage({ view }: { view: WorldView | null }) {
    const schemaText = useSchemaText();
    if (!view?.message) return null;
    return (
        <p className="rounded-md border border-warning-edge bg-warning-soft px-3 py-2 text-xs text-muted-foreground">
            {schemaText(view.message)}
        </p>
    );
}

/** The map being played, the seed behind it, and the ones still on disk. */
function WorldsCard({
    installedAppId,
    view,
    error,
    onChanged
}: {
    installedAppId: string;
    view: WorldView | null;
    error: string | null;
    onChanged: () => Promise<void>;
}) {
    const t = useGameText("minecraft");
    const g = useGameText("games");
    const [creating, setCreating] = useState(false);
    const [importing, setImporting] = useState(false);
    const [busy, setBusy] = useState<string | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const [deleting, setDeleting] = useState<string | null>(null);

    // Named `entry` rather than `world`, which is the module namespace in this
    // file: a callback that shadowed it would silently take the wrong `world`.
    const removal = useOptimisticRemove(view?.worlds ?? [], (entry) => entry.level);
    const others = removal.items.filter((entry) => !entry.current);
    const current = (view?.worlds ?? []).find((entry) => entry.current) ?? null;

    async function switchTo(level: string): Promise<void> {
        setBusy(level);
        setFailed(null);
        const result = await switchWorldAction(installedAppId, level);
        setBusy(null);
        if (result.error) setFailed(result.error);
        else await onChanged();
    }

    async function remove(level: string): Promise<void> {
        setFailed(null);
        setDeleting(null);
        await removal.remove(level, () => deleteWorldAction(installedAppId, level), {
            onRefused: setFailed,
            onRemoved: () => void onChanged()
        });
    }

    return (
        <Card>
            <CardHeader>
                <div className="flex items-center justify-between gap-2">
                    <CardTitle className="flex items-center gap-2">
                        <Sprout className="size-4 text-primary" />
                        {t("world.world")}
                    </CardTitle>
                    <div className="flex flex-wrap items-center justify-end gap-2">
                        {view?.edition !== "bedrock" && (
                            <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => setImporting(true)}
                                disabled={view === null}
                            >
                                <Upload className="size-4 shrink-0" />
                                {g("archive.importWorld")}
                            </Button>
                        )}
                        <Button
                            size="sm"
                            variant="secondary"
                            onClick={() => setCreating(true)}
                            disabled={view === null}
                        >
                            {t("world.newWorld")}
                        </Button>
                    </div>
                </div>
            </CardHeader>
            <CardBody className="flex flex-col gap-3">
                {view === null ? (
                    <Skeleton className="h-16 w-full" />
                ) : (
                    <dl className="flex flex-col gap-1 text-sm">
                        <div className="flex items-baseline justify-between gap-3">
                            <dt className="text-muted-foreground">{t("world.playingOn")}</dt>
                            <dd className="truncate font-mono" title={view.level}>
                                {view.level}
                            </dd>
                        </div>
                        <div className="flex items-baseline justify-between gap-3">
                            <dt className="text-muted-foreground">{t("world.seed")}</dt>
                            {/* What the map was actually generated from, asked of
                                the server. The configured value only says what the
                                next world would use, and a world created without
                                one still has a seed - showing "Random" for it
                                answers nothing and cannot be used to make it
                                again. */}
                            <dd className="flex min-w-0 items-center gap-1">
                                {(view.worldSeed ?? view.seed) ? (
                                    <>
                                        <span
                                            className="truncate font-mono"
                                            title={view.worldSeed ?? view.seed}
                                        >
                                            {view.worldSeed ?? view.seed}
                                        </span>
                                        <CopyButton
                                            value={view.worldSeed ?? view.seed}
                                            label={t("world.copyTheWorldSeed")}
                                        />
                                    </>
                                ) : (
                                    <span className="text-muted-foreground">
                                        {view.edition === "bedrock"
                                            ? t("world.random")
                                            : t("world.notReadYet")}
                                    </span>
                                )}
                            </dd>
                        </div>
                        <div className="flex items-baseline justify-between gap-3">
                            <dt className="text-muted-foreground">{t("world.size")}</dt>
                            <dd>
                                {current?.sizeBytes != null ? formatBytes(current.sizeBytes) : "-"}
                            </dd>
                        </div>
                    </dl>
                )}

                {(error ?? failed) && <p className="text-sm text-danger">{failed ?? error}</p>}

                {others.length > 0 && (
                    <div className="flex flex-col gap-1.5">
                        <p className="text-xs text-muted-foreground">
                            {t("world.mapsThisServerHasPlayed")}
                        </p>
                        {others.map((entry) => (
                            <div
                                key={entry.level}
                                className="flex items-center justify-between gap-2 rounded-md border border-border px-2.5 py-2 text-sm"
                            >
                                <div className="min-w-0">
                                    <p className="truncate font-mono" title={entry.level}>
                                        {entry.level}
                                    </p>
                                    <p className="text-xs text-muted-foreground">
                                        {entry.sizeBytes != null
                                            ? formatBytes(entry.sizeBytes)
                                            : t("world.sizeUnknown")}
                                    </p>
                                </div>
                                <div className="flex items-center gap-1">
                                    <Button
                                        size="icon"
                                        variant="ghost"
                                        aria-label={t("world.playOn", { name: entry.level })}
                                        title={t("world.playOnThisMap")}
                                        disabled={busy !== null}
                                        onClick={() => void switchTo(entry.level)}
                                    >
                                        {busy === entry.level ? (
                                            <Loader2 className="size-4 animate-spin" />
                                        ) : (
                                            <Play className="size-4" />
                                        )}
                                    </Button>
                                    <Button
                                        size="icon"
                                        variant="ghost"
                                        aria-label={t("world.deleteNamed", { name: entry.level })}
                                        title={t("world.deleteThisMap")}
                                        disabled={busy !== null}
                                        onClick={() => setDeleting(entry.level)}
                                    >
                                        <Trash2 className="size-4" />
                                    </Button>
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </CardBody>

            {importing && (
                <ImportWorldDialog
                    installedAppId={installedAppId}
                    onClose={() => setImporting(false)}
                    onDone={onChanged}
                />
            )}
            {creating && (
                <NewWorldDialog
                    installedAppId={installedAppId}
                    carriesPlayers={view?.carriesPlayers ?? false}
                    onClose={() => setCreating(false)}
                    onDone={onChanged}
                />
            )}

            <ConfirmDeleteDialog
                open={deleting !== null}
                onOpenChange={(open) => !open && setDeleting(null)}
                name={deleting ?? ""}
                kind="world"
                description={t("world.everythingBuiltOnThisMap")}
                pending={busy !== null}
                onConfirm={() => deleting && void remove(deleting)}
            />
        </Card>
    );
}

/**
 * A world somebody brings - a map from a website, or one of their own saves -
 * played instead of the current one, which stays on the disk and in the list.
 */
function ImportWorldDialog({
    installedAppId,
    onClose,
    onDone
}: {
    installedAppId: string;
    onClose: () => void;
    onDone: () => Promise<void>;
}) {
    const t = useGameText("minecraft");
    const g = useGameText("games");
    const [archive, setArchive] = useState<ArchiveInfo | null>(null);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function submit(): Promise<void> {
        if (!archive) return;
        setPending(true);
        setError(null);
        const result = await importWorldAction({ installedAppId, archiveId: archive.id });
        setPending(false);
        if (result.error) {
            setError(result.error);
            return;
        }
        await onDone();
        onClose();
    }

    return (
        <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <Upload className="size-4 shrink-0" /> {g("archive.importWorld")}
                    </DialogTitle>
                </DialogHeader>
                <div className="flex flex-col gap-4">
                    <ArchiveIntake
                        kind="world"
                        value={archive}
                        onChange={setArchive}
                        disabled={pending}
                    />
                    <p className="flex items-start gap-2 rounded-md border border-warning-edge bg-warning-soft px-3 py-2 text-xs">
                        <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
                        <span className="text-muted-foreground">
                            {g("archive.importWorldNote")}
                        </span>
                    </p>
                    {error && <p className="text-sm text-danger">{error}</p>}
                    <div className="flex flex-wrap justify-end gap-2">
                        <Button variant="ghost" onClick={onClose} disabled={pending}>
                            {t("world.cancel")}
                        </Button>
                        <Button onClick={() => void submit()} disabled={pending || !archive}>
                            {pending && <Loader2 className="size-4 animate-spin" />}
                            {g("archive.playThisWorld")}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}

/** Generating a new map: the seed it comes from, and what carries over. */
function NewWorldDialog({
    installedAppId,
    carriesPlayers,
    onClose,
    onDone
}: {
    installedAppId: string;
    carriesPlayers: boolean;
    onClose: () => void;
    onDone: () => Promise<void>;
}) {
    const t = useGameText("minecraft");
    const [seed, setSeed] = useState("");
    const [levelType, setLevelType] = useState(world.DEFAULT_LEVEL_TYPE);
    const [biome, setBiome] = useState(world.DEFAULT_BIOME);
    const [keepPlayers, setKeepPlayers] = useState(carriesPlayers);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    async function submit(): Promise<void> {
        setPending(true);
        setError(null);
        const result = await newWorldAction({
            installedAppId,
            ...(seed.trim() ? { seed: seed.trim() } : {}),
            // The shapes are Java's own names, so they are only sent for Java -
            // which is the same edition that can carry players across.
            ...(carriesPlayers ? { levelType } : {}),
            ...(carriesPlayers && world.usesBiome(levelType) ? { biome } : {}),
            keepPlayers: keepPlayers && carriesPlayers
        });
        setPending(false);
        if (result.error) {
            setError(result.error);
            return;
        }
        await onDone();
        onClose();
    }

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle className="flex items-center gap-2">
                        <Sprout className="size-4" /> {t("world.newWorld")}
                    </DialogTitle>
                </DialogHeader>

                <div className="flex flex-col gap-4">
                    <label className="flex flex-col gap-1 text-sm">
                        <span className="font-medium">{t("world.seed")}</span>
                        <Input
                            value={seed}
                            onChange={(event) => setSeed(event.target.value)}
                            placeholder={t("world.leaveBlankForARandom")}
                        />
                        <span className="text-xs text-muted-foreground">
                            {t("world.aNumberOrAnyWords")}
                        </span>
                    </label>

                    {carriesPlayers && (
                        <label className="flex flex-col gap-1 text-sm">
                            <span className="font-medium">{t("world.worldType")}</span>
                            <Select
                                value={levelType}
                                onValueChange={setLevelType}
                                options={world.LEVEL_TYPES.map((entry) => ({
                                    value: entry.value,
                                    label: entry.label
                                }))}
                            />
                            <span className="text-xs text-muted-foreground">
                                {
                                    world.LEVEL_TYPES.find((entry) => entry.value === levelType)
                                        ?.detail
                                }
                            </span>
                        </label>
                    )}

                    {carriesPlayers && world.usesBiome(levelType) && (
                        <label className="flex flex-col gap-1 text-sm">
                            <span className="font-medium">{t("world.biome")}</span>
                            <Select
                                value={biome}
                                onValueChange={setBiome}
                                options={world.BIOMES.map((entry) => ({
                                    value: entry.value,
                                    label: entry.label
                                }))}
                            />
                            <span className="text-xs text-muted-foreground">
                                {t("world.theWholeOverworldIsThis")}
                            </span>
                        </label>
                    )}

                    <label
                        className={cn(
                            "flex items-start gap-2 text-sm",
                            carriesPlayers ? "cursor-pointer" : "opacity-60"
                        )}
                    >
                        <Checkbox
                            checked={keepPlayers && carriesPlayers}
                            disabled={!carriesPlayers}
                            onChange={(event) => setKeepPlayers(event.target.checked)}
                            className="mt-0.5"
                        />
                        <span className="flex flex-col gap-0.5">
                            <span className="font-medium">
                                {t("world.keepWhatPlayersAreCarrying")}
                            </span>
                            <span className="text-xs text-muted-foreground">
                                {carriesPlayers
                                    ? t("world.inventoriesEnderChestsStatsAnd")
                                    : t("world.bedrockKeepsPlayerDataInside")}
                            </span>
                        </span>
                    </label>

                    <p className="flex items-start gap-2 rounded-md border border-warning-edge bg-warning-soft px-3 py-2 text-xs">
                        <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" />
                        <span className="text-muted-foreground">
                            {t("world.theServerRestartsToGenerate")}
                        </span>
                    </p>

                    {error && <p className="text-sm text-danger">{error}</p>}

                    <div className="flex flex-wrap justify-end gap-2">
                        <Button variant="ghost" onClick={onClose} disabled={pending}>
                            {t("world.cancel")}
                        </Button>
                        <Button onClick={() => void submit()} disabled={pending}>
                            {pending && <Loader2 className="size-4 animate-spin" />}
                            {t("world.generateWorld")}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    );
}

/**
 * A server's world archives.
 *
 * Shown on the server's own screen and again on the Backups app, which is why it
 * takes its view from the caller: the Backups app loads one per server and would
 * otherwise measure every world twice.
 */
export function GameServerBackups({
    installedAppId,
    serverName,
    view,
    onChanged,
    heading
}: {
    installedAppId: string;
    serverName: string;
    view: WorldView | null;
    onChanged: () => Promise<void>;
    /** What the card is called. The Backups app names the server instead. */
    heading?: string;
}) {
    const t = useGameText("minecraft");
    const format = useDisplayFormat();
    const [busy, setBusy] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [note, setNote] = useState<string | null>(null);
    const [restoring, setRestoring] = useState<string | null>(null);
    const [deleting, setDeleting] = useState<string | null>(null);

    async function backUp(): Promise<void> {
        setBusy("new");
        setError(null);
        setNote(null);
        const result = await backUpWorldAction(installedAppId);
        setBusy(null);
        if (result.error) setError(result.error);
        else {
            setNote(t("world.backedUp"));
            await onChanged();
        }
    }

    const removal = useOptimisticRemove(view?.backups ?? [], (backup) => backup.name);

    async function restore(name: string): Promise<void> {
        setBusy(name);
        setError(null);
        setNote(null);
        const result = await restoreWorldBackupAction(installedAppId, name);
        setBusy(null);
        setRestoring(null);
        if (result.error) setError(result.error);
        else {
            setNote(t("world.restored"));
            await onChanged();
        }
    }

    async function remove(name: string): Promise<void> {
        setError(null);
        setDeleting(null);
        await removal.remove(name, () => deleteWorldBackupAction(installedAppId, name), {
            onRefused: setError,
            onRemoved: () => void onChanged()
        });
    }

    return (
        <Card>
            <CardHeader>
                <div className="flex items-center justify-between gap-2">
                    <CardTitle className="flex min-w-0 items-center gap-2">
                        <Archive className="size-4 text-primary" />
                        <span className="truncate" title={heading ?? t("world.backups")}>
                            {heading ?? t("world.backups")}
                        </span>
                        {view && view.backups.length > 0 && (
                            <Badge variant="neutral">{view.backups.length}</Badge>
                        )}
                    </CardTitle>
                    <Button
                        size="sm"
                        onClick={() => void backUp()}
                        disabled={busy !== null || view === null}
                    >
                        <HardDriveDownload
                            className={cn("size-4", busy === "new" && "animate-pulse")}
                        />
                        {busy === "new" ? t("world.backingUp") : t("world.backUpNow")}
                    </Button>
                </div>
            </CardHeader>
            <CardBody className="flex flex-col gap-3">
                <p className="text-xs text-muted-foreground">{t("world.aCopyOfTheWorld")}</p>

                {error && <p className="text-sm text-danger">{error}</p>}
                {note && <p className="text-xs text-muted-foreground">{note}</p>}

                {view === null ? (
                    <Skeleton className="h-16 w-full" />
                ) : removal.items.length === 0 ? (
                    <p className="rounded-md border border-dashed border-border px-3 py-4 text-center text-xs text-muted-foreground">
                        {t("world.noBackupsYet")}
                    </p>
                ) : (
                    <ul className="flex flex-col gap-1.5">
                        {removal.items.map((backup) => (
                            <li
                                key={backup.name}
                                className="flex items-center justify-between gap-2 rounded-md border border-border px-2.5 py-2 text-sm"
                            >
                                <div className="min-w-0">
                                    <p
                                        className="truncate"
                                        title={format.dateTime(backup.createdAt)}
                                    >
                                        {format.dateTime(backup.createdAt)}
                                    </p>
                                    <p className="text-xs text-muted-foreground">
                                        {formatBytes(backup.sizeBytes)}
                                    </p>
                                </div>
                                <div className="flex items-center gap-1">
                                    <Button
                                        size="icon"
                                        variant="ghost"
                                        asChild
                                        aria-label={t("world.downloadThisBackup")}
                                    >
                                        {/* A plain anchor: a router link prefetches what it
                                            points at, and here that is the whole archive -
                                            every backup on screen downloading at once. */}
                                        <a
                                            href={`/api/apps/installed/${installedAppId}/minecraft/world/${encodeURIComponent(backup.name)}`}
                                            title={t("world.downloadThisBackup")}
                                            download
                                        >
                                            <Download className="size-4" />
                                        </a>
                                    </Button>
                                    <Button
                                        size="icon"
                                        variant="ghost"
                                        aria-label={t("world.restoreThisBackup")}
                                        title={t("world.restoreThisBackup")}
                                        disabled={busy !== null}
                                        onClick={() => setRestoring(backup.name)}
                                    >
                                        {busy === backup.name ? (
                                            <Loader2 className="size-4 animate-spin" />
                                        ) : (
                                            <RotateCcw className="size-4" />
                                        )}
                                    </Button>
                                    <Button
                                        size="icon"
                                        variant="ghost"
                                        aria-label={t("world.deleteThisBackup")}
                                        title={t("world.deleteThisBackup")}
                                        disabled={busy !== null}
                                        onClick={() => setDeleting(backup.name)}
                                    >
                                        <Trash2 className="size-4" />
                                    </Button>
                                </div>
                            </li>
                        ))}
                    </ul>
                )}
            </CardBody>

            {restoring && (
                <RestoreDialog
                    serverName={serverName}
                    pending={busy !== null}
                    onClose={() => setRestoring(null)}
                    onConfirm={() => void restore(restoring)}
                />
            )}

            <ConfirmDeleteDialog
                open={deleting !== null}
                onOpenChange={(open) => !open && setDeleting(null)}
                name={deleting ?? ""}
                requireTyping={false}
                kind="backup"
                description={t("world.theArchiveGoesTheWorld")}
                pending={busy !== null}
                onConfirm={() => deleting && void remove(deleting)}
            />
        </Card>
    );
}

/**
 * How often the world is copied, and how much of it is kept.
 *
 * The two belong on one card because they are one decision. A schedule with no
 * retention rule is a disk that fills, and a full disk on a game server does not
 * fail politely - the world stops being writable, which is the thing the backups
 * were for. So turning the schedule on is also answering "and then what".
 *
 * Save stays disabled until something differs from what was loaded, so a card
 * somebody opened and read cannot be saved back over itself.
 */
function BackupScheduleCard({
    installedAppId,
    view,
    onChanged
}: {
    installedAppId: string;
    view: WorldView | null;
    onChanged: () => Promise<void>;
}) {
    const t = useGameText("minecraft");
    const saved = view?.policy ?? null;
    const [every, setEvery] = useState<BackupEvery>("off");
    const [keepLast, setKeepLast] = useState(0);
    /** Bytes, which is what the policy stores. Nought is no limit. */
    const [budgetBytes, setBudgetBytes] = useState(0);
    const [notify, setNotify] = useState(true);
    const [onShutdown, setOnShutdown] = useState(true);
    const [pending, setPending] = useState(false);
    const [error, setError] = useState<string | null>(null);

    // Taken from the server once its answer arrives, and again whenever it moves
    // underneath - a sweep can change what is stored while this is open.
    useEffect(() => {
        if (!saved) return;
        setEvery(saved.every);
        setKeepLast(saved.keepLast);
        setBudgetBytes(saved.maxBytes);
        setNotify(saved.notifyOnFailure);
        setOnShutdown(saved.onShutdown);
    }, [saved]);

    // Nought means no limit rather than a limit of nothing, so there is no size
    // somebody can put in this field that has to be refused.
    const maxBytes = budgetBytes;
    // Dirty means the values differ from the ones loaded, not that a field was
    // touched: a number typed and put back leaves Save disabled.
    const dirty =
        saved !== null &&
        (every !== saved.every ||
            keepLast !== saved.keepLast ||
            maxBytes !== saved.maxBytes ||
            notify !== saved.notifyOnFailure ||
            onShutdown !== saved.onShutdown);

    async function save(): Promise<void> {
        setPending(true);
        setError(null);
        const result = await saveBackupPolicyAction({
            installedAppId,
            every,
            keepLast,
            maxBytes,
            notifyOnFailure: notify,
            onShutdown
        });
        setPending(false);
        if (result.error) setError(result.error);
        else await onChanged();
    }

    return (
        <Card>
            <CardHeader>
                <CardTitle className="flex items-center gap-2">
                    <CalendarClock className="size-4 text-primary" />
                    {t("world.automaticBackups")}
                </CardTitle>
            </CardHeader>
            <CardBody className="flex flex-col gap-4">
                {view === null ? (
                    <Skeleton className="h-24 w-full" />
                ) : (
                    <>
                        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                            <label className="flex flex-col gap-1 text-sm">
                                <span className="font-medium">{t("world.backUp")}</span>
                                <Select
                                    value={every}
                                    onValueChange={(value) => setEvery(value as BackupEvery)}
                                    options={BACKUP_EVERY_OPTIONS.map((entry) => ({
                                        value: entry.value,
                                        label: t(entry.label)
                                    }))}
                                />
                                <span className="text-xs text-muted-foreground">
                                    {view.nextBackupAt
                                        ? t("world.nextDue", {
                                              date: new Date(view.nextBackupAt).toLocaleString()
                                          })
                                        : t("world.copiesAreTakenOnlyWhen")}
                                </span>
                            </label>

                            <label className="flex flex-col gap-1 text-sm">
                                <span className="font-medium">{t("world.keepTheLast")}</span>
                                <Input
                                    type="number"
                                    min={0}
                                    max={MAX_KEEP_LAST}
                                    value={keepLast}
                                    onChange={(event) =>
                                        setKeepLast(Math.max(0, Number(event.target.value) || 0))
                                    }
                                />
                                <span className="text-xs text-muted-foreground">
                                    {keepLast > 0
                                        ? t("world.olderGo", { count: keepLast })
                                        : t("world.noLimitOnHowMany")}
                                </span>
                            </label>
                        </div>

                        <label className="flex flex-col gap-1 text-sm">
                            <span className="font-medium">{t("world.sizeBudget")}</span>
                            <SizeField
                                value={budgetBytes}
                                stored="B"
                                min={0}
                                aria-label={t("world.sizeBudget")}
                                onChange={setBudgetBytes}
                            />
                            <span className="text-xs text-muted-foreground">
                                {view.backups.length > 0
                                    ? t("world.budgetHintUsed", {
                                          size: formatBytes(view.backupBytes)
                                      })
                                    : t("world.budgetHint")}
                            </span>
                        </label>

                        <label className="flex cursor-pointer items-start gap-2 text-sm">
                            <Checkbox
                                checked={onShutdown}
                                onChange={(event) => setOnShutdown(event.target.checked)}
                                className="mt-0.5"
                            />
                            <span className="flex flex-col gap-0.5">
                                <span className="font-medium">
                                    {t("world.copyTheWorldBeforeStopping")}
                                </span>
                                <span className="text-xs text-muted-foreground">
                                    {t("world.takenAfterTheServerSaves")}
                                </span>
                            </span>
                        </label>

                        <label className="flex cursor-pointer items-start gap-2 text-sm">
                            <Checkbox
                                checked={notify}
                                onChange={(event) => setNotify(event.target.checked)}
                                className="mt-0.5"
                            />
                            <span className="flex flex-col gap-0.5">
                                <span className="font-medium">{t("world.tellMeIfOneFails")}</span>
                                <span className="text-xs text-muted-foreground">
                                    {t("world.aNotificationWhenAScheduled")}
                                </span>
                            </span>
                        </label>

                        {error && <p className="text-sm text-danger">{error}</p>}

                        <div className="flex justify-end">
                            <Button
                                size="sm"
                                onClick={() => void save()}
                                disabled={pending || !dirty}
                            >
                                {pending && <Loader2 className="size-4 animate-spin" />}
                                {t("world.save")}
                            </Button>
                        </div>
                    </>
                )}
            </CardBody>
        </Card>
    );
}
