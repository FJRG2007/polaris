"use client";

/**
 * The links a document is handed out on, inside the dialog that already says
 * "Share".
 *
 * Here rather than on a screen of its own because there is one question -
 * "who can open this" - and answering half of it in a dialog and half of it
 * somewhere else is how people end up sending a link they did not know was
 * still live.
 *
 * Two things this screen is careful about:
 *
 * - **The address is shown once, when the link is made.** It is offered again
 *   on demand rather than listed, because a list of live URLs is a screenshot
 *   away from being a leak, and the row already says everything somebody needs
 *   to decide whether to revoke it.
 * - **A revoked link stays on the list.** "Did we ever send this out" is a
 *   question people ask months later, and a row that disappears cannot answer
 *   it.
 */

import * as core from "@polaris/core";
import type { NamespaceKey } from "@/lib/i18n/types";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { ROLE_KEYS } from "./office-kinds";
import { useEffect, useState } from "react";
import {
    LinkAdvancedFields,
    EMPTY_LINK_ADVANCED,
    linkAddressRules,
    linkHoursIncomplete,
    linkPeopleLimits,
    type LinkAdvancedValue
} from "@/components/link-advanced-fields";
import { runAction } from "@/lib/run-action";
import { useConfirm } from "@/components/confirm-dialog";
import { refusalOf } from "@/app/(app)/mail/refusal";
import type { OfficeLinkView } from "@/lib/office/links";
import { Copy, Link2, Loader2, Plus, Trash2 } from "lucide-react";
import { Button, Input, Select, useToast, cn, removingRow } from "@polaris/ui";
import { createLinkAction, revealLinkAction, revokeLinkAction } from "./link-actions";
import * as polls from "./office-polls";
import { writeClipboardText } from "@polaris/ui/clipboard";

/** What each standing means, said as the person who made the link would say it. */
const STANDING = {
    live: "links.standing.live",
    revoked: "links.standing.revoked",
    expired: "links.standing.expired",
    exhausted: "links.standing.exhausted",
    scheduled: "links.standing.scheduled"
} as const satisfies Record<OfficeLinkView["standing"], NamespaceKey<"office">>;

export function OfficeLinkPanel({ documentId }: { documentId: string }) {
    const [leavingId, setLeavingId] = useState<string | null>(null);
    const t = useTranslations("office");
    const toast = useToast();
    const [confirm, confirmDialog] = useConfirm();
    const [links, setLinks] = useState<OfficeLinkView[] | null>(null);
    const [busy, setBusy] = useState(false);
    const [making, setMaking] = useState(false);
    const [role, setRole] = useState<core.OfficeRole>("viewer");
    const [advanced, setAdvanced] = useState<LinkAdvancedValue>(EMPTY_LINK_ADVANCED);
    const [note, setNote] = useState("");
    /** The address just made, shown once. Cleared as soon as it is copied or the
     *  form is opened again. */
    const [fresh, setFresh] = useState("");

    useEffect(() => {
        let current = true;
        void runAction(
            () => polls.links(documentId),
            (message) => toast.show({ title: message })
        ).then((answer) => {
            if (!current || !answer) return;
            if ("links" in answer) setLinks(answer.links);
            else setLinks([]);
        });
        return () => {
            current = false;
        };
    }, [documentId, toast]);

    async function copy(url: string): Promise<void> {
        try {
            await writeClipboardText(url);
            toast.show({ title: t("links.theLinkIsOnYour") });
        } catch {
            // A browser that refuses the clipboard is not a failure worth an
            // error: the address is on screen and can be selected.
            toast.show({ title: t("links.copyItFromTheBox") });
        }
    }

    async function make(): Promise<void> {
        setBusy(true);
        const answer = await runAction(
            () =>
                createLinkAction(documentId, {
                    role,
                    password: advanced.password,
                    expiresAt: advanced.expiresAt,
                    maxUses: advanced.maxUses ? Number(advanced.maxUses) : null,
                    ...linkAddressRules(advanced),
                    ...linkPeopleLimits(advanced),
                    note
                }),
            (message) => toast.show({ title: message })
        );
        setBusy(false);
        if (!answer) return;
        const said = refusalOf(answer);
        if (said || !("url" in answer)) {
            toast.show({ title: said || t("links.thatLinkCouldNotBe") });
            return;
        }
        setLinks(answer.links ?? []);
        setFresh(answer.url ?? "");
        setMaking(false);
        setAdvanced(EMPTY_LINK_ADVANCED);
        setNote("");
    }

    async function reveal(linkId: string): Promise<void> {
        const answer = await runAction(
            () => revealLinkAction(documentId, linkId),
            (message) => toast.show({ title: message })
        );
        if (!answer) return;
        const said = refusalOf(answer);
        if (said || !("url" in answer)) {
            toast.show({ title: said || t("links.thatLinkCouldNotBe2") });
            return;
        }
        await copy(answer.url ?? "");
    }

    async function revoke(link: OfficeLinkView): Promise<void> {
        await confirm({
            title: t("links.stopThisLink"),
            description: t("links.anybodyWhoHasItStops"),
            confirmLabel: t("links.stopIt"),
            pendingLabel: t("links.stopIt"),
            danger: true,
            run: () => revokeNow(link)
        });
    }

    async function revokeNow(link: OfficeLinkView): Promise<void> {
        setLeavingId(link.id);
        const answer = await runAction(
            () => revokeLinkAction(documentId, link.id),
            (message) => toast.show({ title: message })
        );
        setLeavingId(null);
        if (!answer) return;
        const said = refusalOf(answer);
        if (said || !("links" in answer)) {
            toast.show({ title: said || t("links.thatLinkCouldNotBe3") });
            return;
        }
        setLinks(answer.links ?? []);
    }

    return (
        <section className="border-t border-border pt-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0">
                    <h3 className="text-[13px] font-medium">{t("links.anybodyWithTheLink")}</h3>
                    <p className="mt-0.5 text-[12px] text-muted-foreground">
                        {t("links.forSomebodyWhoHasNo")}
                    </p>
                </div>
                <Button
                    size="sm"
                    variant="secondary"
                    disabled={busy}
                    onClick={() => {
                        setFresh("");
                        setMaking((held) => !held);
                    }}
                >
                    <Plus className="size-4 shrink-0" aria-hidden />
                    {t("links.newLink")}
                </Button>
            </div>

            {fresh ? (
                <div className="mt-3 rounded-md border border-primary/40 bg-primary/5 p-2">
                    <p className="mb-1 text-[12px] text-muted-foreground">
                        {t("links.copyItNowItIs")}
                    </p>
                    <div className="flex items-center gap-2">
                        <Input readOnly value={fresh} onFocus={(event) => event.target.select()} />
                        <Button size="sm" onClick={() => void copy(fresh)}>
                            <Copy className="size-4 shrink-0" aria-hidden />
                            {t("links.copy")}
                        </Button>
                    </div>
                </div>
            ) : null}

            {making ? (
                <div className="mt-3 space-y-3 rounded-md border border-border p-3">
                    <label className="block">
                        <span className="mb-1 block text-[12px] text-muted-foreground">
                            {t("links.whatItLetsThemDo")}
                        </span>
                        <Select
                            value={role}
                            onValueChange={(next) => setRole(next as core.OfficeRole)}
                            options={core.OFFICE_ROLES.map((one) => ({
                                value: one,
                                label: t(ROLE_KEYS[one])
                            }))}
                        />
                        <span className="mt-1 block text-[12px] text-foreground-subtle">
                            {core.OFFICE_ROLE_HINTS[role]}
                        </span>
                    </label>

                    <LinkAdvancedFields
                        value={advanced}
                        onChange={setAdvanced}
                        usesLabel={t("links.openings")}
                        idPrefix="office-link"
                    />

                    <label className="block">
                        <span className="mb-1 block text-[12px] text-muted-foreground">
                            {t("links.whatItIsForOnly")}
                        </span>
                        <Input
                            value={note}
                            placeholder={t("links.theDesignReviewWithAcme")}
                            onChange={(event) => setNote(event.target.value)}
                        />
                    </label>

                    <div className="flex flex-wrap justify-end gap-2">
                        <Button size="sm" variant="secondary" onClick={() => setMaking(false)}>
                            {t("links.cancel")}
                        </Button>
                        <Button
                            size="sm"
                            disabled={busy || linkHoursIncomplete(advanced)}
                            onClick={() => void make()}
                        >
                            {busy ? (
                                <Loader2 className="size-4 shrink-0 animate-spin" aria-hidden />
                            ) : null}
                            {t("links.makeTheLink")}
                        </Button>
                    </div>
                </div>
            ) : null}

            {links === null ? (
                <p className="mt-3 text-[12px] text-muted-foreground">
                    {t("links.readingTheLinks")}
                </p>
            ) : links.length === 0 ? (
                <p className="mt-3 text-[12px] text-muted-foreground">
                    {t("links.noneYetEverybodyWhoOpens")}
                </p>
            ) : (
                <ul className="mt-3 flex flex-col gap-1">
                    {links.map((link) => (
                        <li
                            key={link.id}
                            inert={leavingId === link.id || undefined}
                            className={cn(
                                "flex items-center gap-2 rounded-md border border-border px-2.5 py-2",
                                leavingId === link.id && removingRow
                            )}
                        >
                            <Link2 className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                            <div className="min-w-0 flex-1">
                                <p className="truncate text-[13px]">
                                    {t(ROLE_KEYS[link.role])}
                                    {link.note ? ` - ${link.note}` : ""}
                                </p>
                                <p className="truncate text-[12px] text-foreground-subtle">
                                    {t(STANDING[link.standing])}
                                    {link.hasPassword ? t("links.password") : ""}
                                    {link.useCount > 0
                                        ? t("links.opened", { count: link.useCount })
                                        : t("links.neverOpened")}
                                </p>
                            </div>
                            {link.standing === "live" ? (
                                <Button
                                    size="icon-sm"
                                    variant="ghost"
                                    title={t("links.copyTheLink")}
                                    onClick={() => void reveal(link.id)}
                                >
                                    <Copy className="size-4 shrink-0" aria-hidden />
                                </Button>
                            ) : null}
                            {link.revokedAt ? null : (
                                <Button
                                    size="icon-sm"
                                    variant="ghost"
                                    title={t("links.stopThisLink2")}
                                    onClick={() => void revoke(link)}
                                >
                                    <Trash2 className="size-4 shrink-0" aria-hidden />
                                </Button>
                            )}
                        </li>
                    ))}
                </ul>
            )}
            {confirmDialog}
        </section>
    );
}
