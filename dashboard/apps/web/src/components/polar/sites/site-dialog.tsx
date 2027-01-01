"use client";

/**
 * One site, as its owner works on it: the preview, who may open it, what to
 * change, its earlier versions and its visits.
 */

import Link from "next/link";
import { findPeople } from "./find-people";
import { useAppUrl } from "@/components/app-url";
import { useCallback, useEffect, useState } from "react";
import { SiteVisits, siteRefusalKey } from "./site-parts";
import { RelativeTime } from "@/components/relative-time";
import { SendLinkButton } from "@/components/send-link-button";
import { writeClipboardText } from "@polaris/ui/clipboard";
import type { SiteDetail } from "@/lib/polar/sites/service";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { PeoplePicker, type PickedPerson } from "@/components/people-picker";
import { SITE_AUDIENCES, SITE_REQUEST_MAX, type SiteAudience } from "@/lib/polar/sites/rules";
import {
    Button,
    Checkbox,
    ConfirmDeleteDialog,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle,
    Skeleton,
    Textarea,
    useToast
} from "@polaris/ui";

export function SiteDialog({
    id,
    onClose,
    onChanged
}: {
    id: string;
    onClose: () => void;
    onChanged?: () => void;
}) {
    const t = useTranslations("polar");
    const toast = useToast();
    const appUrl = useAppUrl();
    const [site, setSite] = useState<SiteDetail | null>(null);
    const [failed, setFailed] = useState(false);
    const [shown, setShown] = useState<number | null>(null);
    const [working, setWorking] = useState<"edit" | "publish" | "other" | null>(null);
    const [request, setRequest] = useState("");
    const [audience, setAudience] = useState<SiteAudience>("private");
    const [people, setPeople] = useState<readonly PickedPerson[]>([]);
    const [remixable, setRemixable] = useState(false);
    const [confirmPublic, setConfirmPublic] = useState(false);
    const [deleting, setDeleting] = useState(false);

    const take = useCallback((next: SiteDetail) => {
        setSite(next);
        setShown(next.latestVersion);
        setAudience(next.audience);
        setPeople(next.people);
        setRemixable(next.remixable);
        setConfirmPublic(next.audience === "public" && next.published);
    }, []);

    const load = useCallback(async () => {
        setFailed(false);
        const response = await fetch(`/api/polar/sites/${id}`).catch(() => null);
        if (!response?.ok) return setFailed(true);
        take(((await response.json()) as { site: SiteDetail }).site);
    }, [id, take]);
    useEffect(() => void load(), [load]);

    const send = async (body: object, kind: "edit" | "publish" | "other") => {
        setWorking(kind);
        const response = await fetch(`/api/polar/sites/${id}`, {
            method: "PATCH",
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body)
        }).catch(() => null);
        const answer = (await response?.json().catch(() => null)) as {
            site?: SiteDetail;
            error?: string;
        } | null;
        setWorking(null);
        if (!response?.ok || !answer?.site) {
            toast.show({ title: t(siteRefusalKey(answer?.error)) });
            return false;
        }
        take(answer.site);
        onChanged?.();
        return true;
    };

    const remove = async () => {
        setWorking("other");
        const response = await fetch(`/api/polar/sites/${id}`, { method: "DELETE" }).catch(
            () => null
        );
        setWorking(null);
        if (!response?.ok) return toast.show({ title: t("sites.errors.failed") });
        onChanged?.();
        onClose();
    };

    const copy = async () => {
        if (!site) return;
        const done = await writeClipboardText(`${appUrl}/sites/${site.slug}`)
            .then(() => true)
            .catch(() => false);
        toast.show({ title: t(done ? "sites.copied" : "sites.errors.failed") });
    };

    const beyond = audience !== "private";
    const refusedByPermission = beyond && site !== null && !site.canPublish;

    return (
        <Dialog open onOpenChange={(open) => (open ? undefined : onClose())}>
            <DialogContent className="max-h-[90dvh] max-w-3xl overflow-y-auto overscroll-contain">
                <DialogHeader>
                    <DialogTitle className="truncate" title={site?.title}>
                        {site?.title ?? t("sites.title")}
                    </DialogTitle>
                    <DialogDescription>
                        {site?.published
                            ? t(`sites.live.${site.audience}`)
                            : t("sites.draft")}
                    </DialogDescription>
                </DialogHeader>
                {failed ? (
                    <div className="flex flex-col items-start gap-2">
                        <p className="text-sm text-muted-foreground">{t("sites.errors.load")}</p>
                        <Button type="button" variant="outline" size="sm" onClick={() => void load()}>
                            {t("sites.retry")}
                        </Button>
                    </div>
                ) : !site || shown === null ? (
                    <Skeleton className="h-80 w-full" />
                ) : (
                    <div className="flex min-w-0 flex-col gap-4">
                        <iframe
                            key={shown}
                            title={t("sites.preview")}
                            src={`/sites/${site.slug}?v=${shown}`}
                            sandbox="allow-scripts allow-popups"
                            className="h-80 w-full rounded-md border border-border bg-background"
                        />
                        <div className="flex flex-wrap items-center gap-2">
                            <span className="min-w-0 flex-[1_1_12rem] truncate text-xs text-muted-foreground" title={`/sites/${site.slug}`}>
                                /sites/{site.slug}
                            </span>
                            <Button type="button" variant="outline" size="sm" onClick={() => void copy()}>
                                {t("sites.copy")}
                            </Button>
                            {site.published && site.audience !== "private" ? (
                                <SendLinkButton text={`${appUrl}/sites/${site.slug}`} />
                            ) : null}
                            <Button asChild variant="outline" size="sm">
                                <Link href={`/sites/${site.slug}`} target="_blank" rel="noreferrer" prefetch={false}>
                                    {t("sites.open")}
                                </Link>
                            </Button>
                        </div>

                        <section className="flex flex-col gap-2">
                            <h3 className="text-sm font-medium">{t("sites.change")}</h3>
                            <Textarea
                                rows={2}
                                value={request}
                                maxLength={SITE_REQUEST_MAX}
                                aria-label={t("sites.change")}
                                placeholder={t("sites.changePlaceholder")}
                                onChange={(event) => setRequest(event.target.value)}
                            />
                            <div className="flex justify-end">
                                <Button
                                    type="button"
                                    size="sm"
                                    disabled={working !== null || !request.trim()}
                                    onClick={() =>
                                        void send({ action: "edit", request }, "edit").then(
                                            (done) => done && setRequest("")
                                        )
                                    }
                                >
                                    {t(working === "edit" ? "sites.writing" : "sites.apply")}
                                </Button>
                            </div>
                        </section>

                        <section className="flex flex-col gap-2">
                            <h3 className="text-sm font-medium">{t("sites.who")}</h3>
                            <div className="flex flex-wrap gap-1.5" role="group" aria-label={t("sites.who")}>
                                {SITE_AUDIENCES.map((option) => (
                                    <Button
                                        key={option}
                                        type="button"
                                        size="sm"
                                        variant={audience === option ? "secondary" : "outline"}
                                        aria-pressed={audience === option}
                                        onClick={() => setAudience(option)}
                                    >
                                        {t(`sites.audience.${option}`)}
                                    </Button>
                                ))}
                            </div>
                            {audience === "people" ? (
                                <PeoplePicker
                                    picked={people}
                                    onChange={setPeople}
                                    max={50}
                                    label={t("sites.people")}
                                    search={findPeople}
                                />
                            ) : null}
                            {beyond ? (
                                <label className="flex items-center gap-2 text-sm">
                                    <Checkbox
                                        checked={remixable}
                                        onChange={(event) => setRemixable(event.target.checked)}
                                    />
                                    {t("sites.remixable")}
                                </label>
                            ) : null}
                            {audience === "public" ? (
                                <label className="flex items-start gap-2 text-sm">
                                    <Checkbox
                                        checked={confirmPublic}
                                        onChange={(event) => setConfirmPublic(event.target.checked)}
                                    />
                                    {t("sites.confirmPublic")}
                                </label>
                            ) : null}
                            {refusedByPermission ? (
                                <p role="status" className="text-xs text-muted-foreground">
                                    {t("sites.errors.noDeploy")}
                                </p>
                            ) : null}
                            <div className="flex flex-wrap justify-end gap-2">
                                {site.published ? (
                                    <Button
                                        type="button"
                                        size="sm"
                                        variant="outline"
                                        disabled={working !== null}
                                        onClick={() => void send({ action: "takedown" }, "other")}
                                    >
                                        {t("sites.takeDown")}
                                    </Button>
                                ) : null}
                                <Button
                                    type="button"
                                    size="sm"
                                    disabled={
                                        working !== null ||
                                        refusedByPermission ||
                                        (audience === "public" && !confirmPublic) ||
                                        (audience === "people" && people.length === 0)
                                    }
                                    onClick={() =>
                                        void send(
                                            {
                                                action: "publish",
                                                audience,
                                                people: people.map((person) => person.id),
                                                remixable,
                                                confirmPublic
                                            },
                                            "publish"
                                        )
                                    }
                                >
                                    {t(site.published ? "sites.update" : "sites.publish")}
                                </Button>
                            </div>
                        </section>

                        <section className="flex flex-col gap-1">
                            <h3 className="text-sm font-medium">{t("sites.versions")}</h3>
                            <ul className="max-h-48 overflow-y-auto overscroll-contain">
                                {site.versions.map((row) => (
                                    <li key={row.version} className="flex items-center gap-2 py-1 text-sm">
                                        <button
                                            type="button"
                                            aria-current={shown === row.version ? "true" : undefined}
                                            className="min-w-0 flex-1 truncate rounded text-start hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring aria-[current]:font-medium"
                                            title={row.note || undefined}
                                            onClick={() => setShown(row.version)}
                                        >
                                            {t("sites.version", { number: row.version })}
                                            {row.note ? ` · ${row.note}` : ""}
                                        </button>
                                        {site.publishedVersion === row.version ? (
                                            <span className="shrink-0 text-xs text-muted-foreground">
                                                {t("sites.published")}
                                            </span>
                                        ) : null}
                                        <span className="shrink-0 text-xs text-muted-foreground">
                                            <RelativeTime iso={row.createdAt} />
                                        </span>
                                        {row.version !== site.latestVersion ? (
                                            <Button
                                                type="button"
                                                size="sm"
                                                variant="ghost"
                                                disabled={working !== null}
                                                onClick={() =>
                                                    void send({ action: "restore", version: row.version }, "other")
                                                }
                                            >
                                                {t("sites.restore")}
                                            </Button>
                                        ) : null}
                                    </li>
                                ))}
                            </ul>
                        </section>

                        <SiteVisits total={site.visits} days={site.days} />

                        <div className="flex justify-start">
                            <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                disabled={working !== null}
                                onClick={() => setDeleting(true)}
                            >
                                {t("sites.delete")}
                            </Button>
                        </div>
                        <ConfirmDeleteDialog
                            open={deleting}
                            onOpenChange={setDeleting}
                            name={site.title}
                            requireTyping={false}
                            kind={t("sites.kind")}
                            pending={working !== null}
                            onConfirm={() => void remove()}
                        />
                    </div>
                )}
            </DialogContent>
        </Dialog>
    );
}
