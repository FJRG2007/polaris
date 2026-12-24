"use client";

/**
 * How this person reaches one computer: the computer's own way, or one of the
 * networks they may travel (their own, their organizations', everyone's).
 * Only for them; saving checks the new way at once and says what it found.
 */

import Link from "next/link";
import { useEffect, useState } from "react";
import { unwrap, useRemoteT } from "./i18n";
import * as actions from "../actions/computers";
import type { ReachState } from "../model/reach";
import type { PathView } from "../model/networks";
import {
    Button,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Select,
    Skeleton
} from "@polaris/ui";

/** The ways one person may choose to reach a computer: its own, or a network they may travel. */
export function ownPathOptions(paths: readonly PathView[], t: ReturnType<typeof useRemoteT>) {
    return [
        { value: "", label: t("route.computerWay") },
        ...paths.map((path) => ({
            value: path.id,
            label: `${path.name} · ${t(`networks.kind.${path.kind}`)}`
        }))
    ];
}

export function RouteDialog({
    computerId,
    name,
    current,
    onOpenChange,
    onSaved
}: {
    computerId: string;
    name: string;
    /** The person's own path for it now, or null for the computer's own way. */
    current: string | null;
    onOpenChange: (open: boolean) => void;
    onSaved: (answer: { reach: ReachState | null; checkedAt: string }) => void;
}) {
    const t = useRemoteT();
    const [paths, setPaths] = useState<PathView[] | null>(null);
    const [choice, setChoice] = useState(current ?? "");
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);

    useEffect(() => {
        let live = true;
        unwrap(() => actions.listPathsAction(), t("errors.generic")).then(
            (answer) => live && setPaths(answer.paths),
            (caught: unknown) =>
                live && setError(caught instanceof Error ? caught.message : t("errors.generic"))
        );
        return () => {
            live = false;
        };
    }, [t]);

    const dirty = choice !== (current ?? "");
    const save = async () => {
        if (!dirty || saving) return;
        setSaving(true);
        setError(null);
        try {
            onSaved(
                await unwrap(
                    () => actions.setRouteAction({ computerId, pathId: choice || null }),
                    t("errors.generic")
                )
            );
        } catch (caught) {
            setError(caught instanceof Error ? caught.message : t("errors.generic"));
        } finally {
            setSaving(false);
        }
    };

    return (
        <Dialog open onOpenChange={onOpenChange}>
            <DialogContent className="max-w-md">
                <DialogHeader>
                    <DialogTitle className="truncate">{t("route.title", { name })}</DialogTitle>
                </DialogHeader>
                <div className="flex min-w-0 flex-col gap-3">
                    <p className="text-sm text-muted-foreground">{t("route.body")}</p>
                    {paths === null && !error ? (
                        <Skeleton className="h-9" />
                    ) : paths && paths.length > 0 ? (
                        <Select
                            value={choice}
                            onValueChange={setChoice}
                            aria-label={t("form.path")}
                            options={ownPathOptions(paths, t)}
                        />
                    ) : paths ? (
                        <p className="text-sm">{t("networks.emptyBody")}</p>
                    ) : null}
                    <Link
                        href="/remote-desktops/networks"
                        className="w-fit text-sm text-primary hover:underline"
                    >
                        {t("route.manage")}
                    </Link>
                    {error ? <p className="text-sm text-danger">{error}</p> : null}
                </div>
                <DialogFooter>
                    <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>
                        {t("form.cancel")}
                    </Button>
                    <Button
                        onClick={() => void save()}
                        aria-disabled={!dirty || saving}
                        className={!dirty ? "opacity-60" : undefined}
                    >
                        {saving ? t("reach.checking") : t("route.save")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
