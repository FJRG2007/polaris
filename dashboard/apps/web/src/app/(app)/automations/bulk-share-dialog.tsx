"use client";

/**
 * Share several automations with the same people at once. Each is shared by the
 * call one share uses, so each is checked on its own.
 */

import { X } from "lucide-react";
import * as ui from "@polaris/ui";
import * as core from "@polaris/core";
import { useEffect, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { findShareTargetsAction, shareManyAction } from "@/app/(app)/access-actions";

const SUBJECT = "automation.automation";

type Target = NonNullable<Awaited<ReturnType<typeof findShareTargetsAction>>["targets"]>[number];

export function BulkShareDialog({ ids, onClose }: { ids: readonly string[]; onClose: () => void }) {
    const t = useTranslations("automations");
    const toast = ui.useToast();
    const [query, setQuery] = useState("");
    const [found, setFound] = useState<readonly Target[]>([]);
    const [picked, setPicked] = useState<readonly Target[]>([]);
    const [busy, setBusy] = useState(false);
    const first = ids[0]!;

    useEffect(() => {
        const term = query.trim();
        if (term.length < 2) return setFound([]);
        let stale = false;
        const timer = setTimeout(async () => {
            const answer = await findShareTargetsAction(SUBJECT, first, term).catch(() => null);
            if (!stale) setFound(answer?.targets ?? []);
        }, 250);
        return () => {
            stale = true;
            clearTimeout(timer);
        };
    }, [query, first]);

    const add = (target: Target) => {
        if (picked.length >= core.MAX_SHARE_TARGETS) return;
        setPicked((held) => [...held, target]);
        setQuery("");
    };

    const share = async () => {
        setBusy(true);
        const [capability] = core.grantCapabilities(SUBJECT);
        let failed = 0;
        let reason = "";
        for (const id of ids) {
            const answer = await shareManyAction(SUBJECT, id, {
                targets: picked.map((one) => ({ principalType: one.type, principalId: one.id })),
                grant: { capability },
                notify: true
            }).catch(() => ({ error: t("errors.generic") }));
            if (!answer.error) continue;
            failed += 1;
            reason = answer.error;
        }
        setBusy(false);
        toast.show({
            title: failed
                ? t("bulk.partly", { done: ids.length - failed, failed, reason })
                : t("bulk.shared", { count: ids.length })
        });
        onClose();
    };

    const offered = found.filter(
        (one) => !picked.some((held) => held.type === one.type && held.id === one.id)
    );

    return (
        <ui.Dialog open onOpenChange={(open) => (!open && !busy ? onClose() : undefined)}>
            <ui.DialogContent className="max-h-[90dvh] max-w-md space-y-4 overflow-y-auto overscroll-contain">
                <ui.DialogHeader>
                    <ui.DialogTitle>{t("bulk.shareTitle", { count: ids.length })}</ui.DialogTitle>
                    <ui.DialogDescription>{t("bulk.shareHint")}</ui.DialogDescription>
                </ui.DialogHeader>
                <ui.Input
                    type="search"
                    value={query}
                    maxLength={100}
                    aria-label={t("bulk.findPeople")}
                    placeholder={t("bulk.findPeople")}
                    onChange={(event) => setQuery(event.target.value)}
                />
                {offered.length > 0 ? (
                    <ul className="max-h-48 overflow-y-auto overscroll-contain rounded-md border border-border">
                        {offered.map((one) => (
                            <li key={`${one.type}:${one.id}`}>
                                <button
                                    type="button"
                                    className="block w-full truncate px-3 py-2 text-start text-sm hover:bg-muted"
                                    title={one.name}
                                    onClick={() => add(one)}
                                >
                                    {one.name}
                                </button>
                            </li>
                        ))}
                    </ul>
                ) : null}
                {picked.length > 0 ? (
                    <ul className="flex flex-wrap gap-1">
                        {picked.map((one) => (
                            <li key={`${one.type}:${one.id}`} className="min-w-0 max-w-full">
                                <ui.Button
                                    size="sm"
                                    variant="secondary"
                                    className="max-w-full"
                                    aria-label={t("bulk.removePerson", { name: one.name })}
                                    onClick={() =>
                                        setPicked((held) => held.filter((other) => other !== one))
                                    }
                                >
                                    <span className="truncate" title={one.name}>
                                        {one.name}
                                    </span>
                                    <X aria-hidden="true" />
                                </ui.Button>
                            </li>
                        ))}
                    </ul>
                ) : null}
                <ui.DialogFooter>
                    <ui.Button variant="ghost" disabled={busy} onClick={onClose}>
                        {t("create.cancel")}
                    </ui.Button>
                    <ui.Button disabled={busy || picked.length === 0} onClick={() => void share()}>
                        {t("list.share")}
                    </ui.Button>
                </ui.DialogFooter>
            </ui.DialogContent>
        </ui.Dialog>
    );
}
