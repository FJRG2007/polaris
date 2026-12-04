"use client";

/**
 * Two ways to hand a booking page out besides its address: single-use links,
 * each of which books once and then stops working, and the snippets that put
 * the page on another website - inline, or in a frame over it from a button.
 */

import { useCalendarT } from "../i18n";
import { StatusNote } from "../public/kit";
import { useEffect, useState } from "react";
import { Link2, Trash2 } from "lucide-react";
import { FieldRow, GroupHeading } from "../ui";
import { hostUi } from "@polaris/app-host/client";
import { embedSnippets } from "../../lib/booking-links";
import type { BookingLinkView } from "../../lib/scheduling-wire";
import { Badge, Button, CopyButton, Input, Skeleton, Textarea } from "@polaris/ui";
import {
    createBookingLinkAction,
    deleteBookingLinkAction,
    listBookingLinksAction
} from "../../actions/booking";

export function BookingLinksPanel({
    pageId,
    slug,
    title,
    base
}: {
    pageId: string;
    slug: string;
    title: string;
    /** The address every link is built on; null while it is read. */
    base: string | null;
}) {
    const t = useCalendarT();
    const locale = hostUi.i18nProvider.useLocale();
    const [links, setLinks] = useState<readonly BookingLinkView[] | null>(null);
    const [label, setLabel] = useState("");
    const [busy, setBusy] = useState(false);
    const [problem, setProblem] = useState<string | null>(null);

    useEffect(() => {
        let live = true;
        void listBookingLinksAction(pageId)
            .then((answer) => {
                if (!live) return;
                if (answer.ok) setLinks(answer.links);
                else setProblem(answer.error);
            })
            .catch(() => live && setProblem(t("bookingPage.linksFailed")));
        return () => {
            live = false;
        };
        // `t` is stable for a page.
    }, [pageId]);

    async function create() {
        if (busy) return;
        setBusy(true);
        setProblem(null);
        const answer = await hostUi.runAction.runAction(
            () => createBookingLinkAction({ pageId, label }),
            setProblem
        );
        setBusy(false);
        if (!answer) return;
        if (!answer.ok) return setProblem(answer.error);
        setLinks((current) => [answer.link, ...(current ?? [])]);
        setLabel("");
    }

    async function remove(link: BookingLinkView) {
        const before = links;
        // Gone at once; back if the server says no.
        setLinks((current) => (current ?? []).filter((entry) => entry.id !== link.id));
        const answer = await hostUi.runAction.runAction(
            () => deleteBookingLinkAction(link.id),
            setProblem
        );
        if (!answer || !answer.ok) {
            setLinks(before);
            if (answer && !answer.ok) setProblem(answer.error);
        }
    }

    const snippets = base ? embedSnippets(base, slug, title, t("bookingPage.embedButton")) : null;
    const when = (iso: string) =>
        new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(
            new Date(iso)
        );

    return (
        <>
            <section className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4">
                <GroupHeading>{t("bookingPage.sectionOnce")}</GroupHeading>
                <p className="text-xs text-foreground-subtle">{t("bookingPage.onceHint")}</p>
                {problem ? <StatusNote tone="danger">{problem}</StatusNote> : null}
                <form
                    className="flex flex-wrap items-end gap-2"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void create();
                    }}
                >
                    <FieldRow label={t("bookingPage.onceLabel")} htmlFor="bp-once-label">
                        <Input
                            id="bp-once-label"
                            value={label}
                            onChange={(event) => setLabel(event.target.value)}
                            placeholder={t("bookingPage.onceLabelHint")}
                            maxLength={120}
                            className="w-64 max-w-full"
                        />
                    </FieldRow>
                    <Button type="submit" size="sm" disabled={busy}>
                        <Link2 />
                        {t("bookingPage.onceCreate")}
                    </Button>
                </form>
                {links === null && !problem ? (
                    <div className="flex flex-col gap-1.5" aria-busy>
                        <Skeleton className="h-8 w-full" />
                        <Skeleton className="h-8 w-full" />
                    </div>
                ) : links && links.length === 0 ? (
                    <p className="text-muted-foreground">{t("bookingPage.onceNone")}</p>
                ) : (
                    <ul className="flex flex-col gap-1.5">
                        {(links ?? []).map((link) => (
                            <li
                                key={link.id}
                                className="flex min-w-0 flex-wrap items-center justify-between gap-2"
                            >
                                <span className="flex min-w-0 flex-1 flex-col">
                                    <span className="min-w-0 truncate" title={link.label || link.url}>
                                        {link.label || t("bookingPage.onceUnnamed")}
                                    </span>
                                    <span className="text-xs text-foreground-subtle">
                                        {link.usedAt
                                            ? t("bookingPage.onceUsedAt", { when: when(link.usedAt) })
                                            : t("bookingPage.onceMadeAt", { when: when(link.createdAt) })}
                                    </span>
                                </span>
                                <span className="flex shrink-0 items-center gap-1">
                                    {link.usedAt ? (
                                        <Badge variant="neutral">{t("bookingPage.onceUsed")}</Badge>
                                    ) : (
                                        <CopyButton value={link.url} label={t("bookingPage.copyLink")} />
                                    )}
                                    <Button
                                        size="icon-sm"
                                        variant="ghost"
                                        onClick={() => void remove(link)}
                                        aria-label={t("bookingPage.onceDelete")}
                                        title={t("bookingPage.onceDelete")}
                                    >
                                        <Trash2 />
                                    </Button>
                                </span>
                            </li>
                        ))}
                    </ul>
                )}
            </section>

            <section className="flex flex-col gap-3 rounded-lg border border-border bg-card p-4">
                <GroupHeading>{t("bookingPage.sectionEmbed")}</GroupHeading>
                <p className="text-xs text-foreground-subtle">{t("bookingPage.embedHint")}</p>
                {snippets ? (
                    <>
                        <FieldRow label={t("bookingPage.embedInline")} htmlFor="bp-embed-inline">
                            <div className="flex min-w-0 flex-col gap-2">
                                <Textarea
                                    id="bp-embed-inline"
                                    value={snippets.inline}
                                    readOnly
                                    rows={3}
                                    className="font-mono text-xs"
                                />
                                <CopyButton value={snippets.inline} label={t("bookingPage.embedCopy")} />
                            </div>
                        </FieldRow>
                        <FieldRow label={t("bookingPage.embedPopup")} htmlFor="bp-embed-popup">
                            <div className="flex min-w-0 flex-col gap-2">
                                <Textarea
                                    id="bp-embed-popup"
                                    value={snippets.popup}
                                    readOnly
                                    rows={4}
                                    className="font-mono text-xs"
                                />
                                <CopyButton value={snippets.popup} label={t("bookingPage.embedCopy")} />
                            </div>
                        </FieldRow>
                    </>
                ) : (
                    <Skeleton className="h-20 w-full" />
                )}
            </section>
        </>
    );
}
