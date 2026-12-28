"use client";

/**
 * Who can reach this server, and the way to let somebody else in.
 *
 * The point of this screen is that it does not need an administrator. Whoever
 * runs the server picks a person and what they may do here, and Polaris writes
 * the grant - so "let them kick players on this one server and nothing else" is
 * something the person who cares about it can actually do.
 *
 * Everything offered is bounded by what the viewer holds themselves, worked out
 * on the server. The dialog is a convenience over that, never the authority: the
 * action behind it resolves the same bounds again.
 */

import { Crown, Loader2, Trash2, UserPlus } from "lucide-react";
import type { GameKey } from "../../../messages";
import { useGameText } from "../game-text";
import { useCallback, useEffect, useState, useTransition } from "react";
import {
    PERMISSION_META,
    RESOURCE_PRESETS,
    expandPermissions,
    presetFor,
    type Permission
} from "@polaris/core";
import {
    Badge,
    Button,
    Card,
    CardBody,
    Checkbox,
    ConfirmDeleteDialog,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Select,
    Skeleton,
    Switch,
    useResetOnOpen,
    cn,
    removingRow
} from "@polaris/ui";
import { hostUi } from "@polaris/app-host/client";
import type { AppHostTypes } from "@polaris/app-host";

const { CopyButton } = hostUi.copyButton;
const { AccountInput } = hostUi.accountInput;
const { useDisplayFormat } = hostUi.displayFormat;
const { installAccessAction, revokeInstallAccessAction, shareInstallAction } =
    hostUi.appAppsInstalledIdAccessActions;
type InstallAccessEntry = AppHostTypes["InstallAccessEntry"];
type InstallAccessView = AppHostTypes["InstallAccessView"];
const { writeSnapshot } = hostUi.snapshotCache;
const { useKeptSnapshot } = hostUi.liveRead;
const { mergeUnchanged } = hostUi.structuralMerge;

/** How old the kept list may be and still paint first on a revisit. */
const KEPT_ACCESS_MS = 24 * 3_600_000;

/** How long access may last, in the shape somebody actually thinks about it. */
const DURATIONS: { value: string; label: GameKey<"minecraft">; days: number | null }[] = [
    { value: "forever", label: "access.durations.forever", days: null },
    { value: "1", label: "access.durations.day", days: 1 },
    { value: "7", label: "access.durations.week", days: 7 },
    { value: "30", label: "access.durations.month", days: 30 }
];

export function MinecraftAccess({ installedAppId }: { installedAppId: string }) {
    const t = useGameText("minecraft");
    // What this tab last read paints first, so the list is there at once on a
    // revisit; the read below replaces what moved.
    const viewKey = `install-access:${installedAppId}`;
    const [view, setView] = useState<InstallAccessView | null>(null);
    useKeptSnapshot<InstallAccessView>(viewKey, KEPT_ACCESS_MS, (kept) =>
        setView((current) => current ?? kept.value)
    );
    // Whether this visit's own read has answered. The kept list only paints: what
    // this viewer may share, and whose access is still there, are read again
    // before anything is given or taken away.
    const [heard, setHeard] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [sharing, setSharing] = useState(false);
    const [removing, setRemoving] = useState<InstallAccessEntry | null>(null);
    const [removeError, setRemoveError] = useState<string | null>(null);
    const [pending, startTransition] = useTransition();

    const load = useCallback(() => {
        void installAccessAction(installedAppId).then((result) => {
            if (result.error) {
                setError(result.error);
                return;
            }
            setError(null);
            const found = result.view ?? null;
            setView((current) => mergeUnchanged(current, found));
            setHeard(true);
            if (found) writeSnapshot(viewKey, found);
        });
    }, [installedAppId, viewKey]);

    useEffect(() => load(), [load]);

    return (
        <Card>
            <CardBody className="flex flex-col gap-4">
                <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="flex flex-col gap-1">
                        <h2 className="text-sm font-medium">{t("access.whoCanReachThisServer")}</h2>
                        <p className="max-w-xl text-sm text-muted-foreground">
                            {t("access.accessGivenHereAppliesTo")}
                        </p>
                    </div>
                    {heard && view?.canShare && (
                        <Button size="sm" onClick={() => setSharing(true)}>
                            <UserPlus className="size-4" /> {t("access.giveAccess")}
                        </Button>
                    )}
                </div>

                {error && <p className="text-sm text-danger">{error}</p>}

                {view === null ? (
                    <div className="flex flex-col gap-2">
                        <Skeleton className="h-10 w-full" />
                        <Skeleton className="h-10 w-full" />
                    </div>
                ) : (
                    <div className="flex flex-col divide-y divide-border/60">
                        {view.entries.map((entry) => (
                            <AccessRow
                                key={entry.grantId ?? "owner"}
                                entry={entry}
                                pending={pending || !heard}
                                leaving={pending && removing?.grantId === entry.grantId}
                                onRemove={() => {
                                    setRemoveError(null);
                                    setRemoving(entry);
                                }}
                            />
                        ))}
                        {view.entries.length === 1 && (
                            <p className="pt-3 text-sm text-muted-foreground">
                                {t("access.nobodyElseHasAccessGive")}
                            </p>
                        )}
                    </div>
                )}

                {view && !view.canShare && view.shareRefusal && (
                    <p className="text-xs text-muted-foreground">{view.shareRefusal}</p>
                )}
            </CardBody>

            {heard && view && (
                <ShareDialog
                    open={sharing}
                    onOpenChange={setSharing}
                    installedAppId={installedAppId}
                    grantable={view.grantable}
                    canInvite={view.canInvite}
                    onDone={load}
                />
            )}

            <ConfirmDeleteDialog
                open={removing !== null}
                onOpenChange={(open) => !pending && !open && setRemoving(null)}
                name={removing?.label ?? ""}
                kind="access"
                confirmLabel={t("access.remove")}
                description={t("access.theyLoseThisServerThe")}
                error={removeError}
                pending={pending}
                onConfirm={() =>
                    startTransition(async () => {
                        if (!removing?.grantId) return;
                        const result = await revokeInstallAccessAction(
                            installedAppId,
                            removing.grantId
                        );
                        if (result.error) {
                            setRemoveError(result.error);
                            return;
                        }
                        setRemoving(null);
                        load();
                    })
                }
            />
        </Card>
    );
}

/** What a grant lets somebody do, in a phrase rather than a list of keys. */
function summarize(actions: readonly Permission[]): string {
    const preset = presetFor("install", [...actions]);
    if (preset) return preset.label;
    return actions.map((action) => PERMISSION_META[action]?.label ?? action).join(", ");
}

function AccessRow({
    entry,
    pending,
    leaving,
    onRemove
}: {
    entry: InstallAccessEntry;
    pending: boolean;
    leaving: boolean;
    onRemove: () => void;
}) {
    const t = useGameText("minecraft");
    const display = useDisplayFormat();
    const isOwner = entry.principalType === "owner";
    return (
        <div
            inert={leaving || undefined}
            className={cn("flex items-center justify-between gap-3 py-3", leaving && removingRow)}
        >
            <div className="flex min-w-0 flex-col gap-0.5">
                <div className="flex items-center gap-2">
                    {isOwner && <Crown className="size-4 shrink-0 text-muted-foreground" />}
                    <span className="truncate text-sm" title={entry.label}>
                        {entry.label}
                    </span>
                    {isOwner && <Badge>{t("access.owner")}</Badge>}
                    {entry.canShare && !isOwner && <Badge>{t("access.canInviteOthers")}</Badge>}
                    {entry.expired && (
                        <Badge className="border-danger-edge text-danger">
                            {t("access.ended")}
                        </Badge>
                    )}
                </div>
                <span className="text-xs text-muted-foreground">
                    {isOwner ? t("access.everythingOnThisServer") : summarize(entry.actions)}
                    {entry.expiresAt &&
                        ` - ${t("access.until", { date: display.date(entry.expiresAt) })}`}
                </span>
            </div>
            {entry.grantId && (
                <Button
                    size="icon"
                    variant="ghost"
                    disabled={pending}
                    onClick={onRemove}
                    aria-label={t("access.removeNamed", { name: entry.label })}
                    title={t("access.removeNamed", { name: entry.label })}
                >
                    <Trash2 className="size-4" />
                </Button>
            )}
        </div>
    );
}

function ShareDialog({
    open,
    onOpenChange,
    installedAppId,
    grantable,
    canInvite,
    onDone
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    installedAppId: string;
    grantable: readonly Permission[];
    canInvite: boolean;
    onDone: () => void;
}) {
    const t = useGameText("minecraft");
    const presets = RESOURCE_PRESETS.install.filter((preset) =>
        preset.actions.every((action) => grantable.includes(action))
    );
    const [identifier, setIdentifier] = useState("");
    const [actions, setActions] = useState<Permission[]>([]);
    const [duration, setDuration] = useState("forever");
    const [canShare, setCanShare] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [issued, setIssued] = useState<string | null>(null);
    useResetOnOpen(open, () => {
        setIdentifier("");
        setActions([]);
        setDuration("forever");
        setCanShare(false);
        setError(null);
        setIssued(null);
    });
    const [pending, startTransition] = useTransition();

    function reset() {
        setIdentifier("");
        setActions([]);
        setDuration("forever");
        setCanShare(false);
        setError(null);
        setIssued(null);
    }

    function toggle(action: Permission) {
        setActions((current) =>
            current.includes(action)
                ? current.filter((held) => held !== action)
                : expandPermissions([...current, action])
        );
    }

    function submit() {
        setError(null);
        startTransition(async () => {
            const days = DURATIONS.find((entry) => entry.value === duration)?.days ?? null;
            const result = await shareInstallAction({
                installedAppId,
                identifier,
                actions,
                canShare,
                expiresInDays: days
            });
            if (result.error) {
                setError(result.error);
                return;
            }
            if (result.invite?.url) {
                setIssued(result.invite.url);
                onDone();
                return;
            }
            if (result.invite?.sendError) {
                setError(result.invite.sendError);
                return;
            }
            onDone();
            onOpenChange(false);
            reset();
        });
    }

    return (
        <Dialog
            open={open}
            onOpenChange={(next) => {
                if (pending) return;
                onOpenChange(next);
                if (!next) reset();
            }}
        >
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{t("access.giveAccess")}</DialogTitle>
                    <DialogDescription>{t("access.theyGetWhatYouTick")}</DialogDescription>
                </DialogHeader>

                {issued ? (
                    <div className="flex flex-col gap-2">
                        <p className="text-sm">{t("access.sendThemThisLinkIt")}</p>
                        <div className="flex items-center gap-2 rounded-md border border-border/60 bg-surface px-3 py-2">
                            <code
                                className="min-w-0 flex-1 truncate font-mono text-xs"
                                title={issued}
                            >
                                {issued}
                            </code>
                            <CopyButton value={issued} label={t("access.copyTheInviteLink")} />
                        </div>
                        <Button
                            className="self-end"
                            onClick={() => {
                                onOpenChange(false);
                                reset();
                            }}
                        >
                            {t("access.done")}
                        </Button>
                    </div>
                ) : (
                    <div className="flex flex-col gap-4">
                        <label className="flex flex-col gap-1 text-sm">
                            <span className="font-medium">{t("access.emailOrUsername")}</span>
                            <AccountInput
                                value={identifier}
                                onValueChange={setIdentifier}
                                placeholder="ana@example.com"
                                aria-label={t("access.emailOrUsername")}
                            />
                            <span className="text-xs text-muted-foreground">
                                {canInvite
                                    ? t("access.ifTheyHaveNoAccount")
                                    : t("access.theyNeedAPolarisAccount")}
                            </span>
                        </label>

                        <div className="flex flex-col gap-2">
                            <span className="text-sm font-medium">{t("access.whatTheyMayDo")}</span>
                            <div className="flex flex-wrap gap-2">
                                {presets.map((preset) => (
                                    <Button
                                        key={preset.slug}
                                        size="sm"
                                        variant={
                                            presetFor("install", actions)?.slug === preset.slug
                                                ? "primary"
                                                : "secondary"
                                        }
                                        onClick={() =>
                                            setActions(expandPermissions([...preset.actions]))
                                        }
                                        title={preset.hint}
                                    >
                                        {preset.label}
                                    </Button>
                                ))}
                            </div>
                            <div className="flex flex-col gap-1 pt-1">
                                {grantable.map((action) => (
                                    <label key={action} className="flex items-center gap-2 text-sm">
                                        <Checkbox
                                            checked={actions.includes(action)}
                                            onChange={() => toggle(action)}
                                        />
                                        <span>{PERMISSION_META[action]?.label ?? action}</span>
                                    </label>
                                ))}
                            </div>
                        </div>

                        <label className="flex flex-col gap-1 text-sm">
                            <span className="font-medium">{t("access.accessEnds")}</span>
                            <Select
                                value={duration}
                                onValueChange={setDuration}
                                options={DURATIONS.map((entry) => ({
                                    value: entry.value,
                                    label: t(entry.label)
                                }))}
                                aria-label={t("access.whenTheirAccessEnds")}
                            />
                        </label>

                        <label className="flex items-center justify-between gap-3 text-sm">
                            <span className="flex flex-col">
                                <span className="font-medium">
                                    {t("access.letThemGiveAccessTo")}
                                </span>
                                <span className="text-xs text-muted-foreground">
                                    {t("access.theyCanPassOnThe")}
                                </span>
                            </span>
                            <Switch checked={canShare} onChange={setCanShare} />
                        </label>

                        {error && <p className="text-sm text-danger">{error}</p>}

                        <div className="flex flex-wrap justify-end gap-2">
                            <Button
                                variant="secondary"
                                disabled={pending}
                                onClick={() => {
                                    onOpenChange(false);
                                    reset();
                                }}
                            >
                                {t("access.cancel")}
                            </Button>
                            <Button
                                disabled={
                                    pending || identifier.trim() === "" || actions.length === 0
                                }
                                onClick={submit}
                            >
                                {pending && <Loader2 className="size-4 animate-spin" />}
                                {t("access.giveAccess")}
                            </Button>
                        </div>
                    </div>
                )}
            </DialogContent>
        </Dialog>
    );
}
