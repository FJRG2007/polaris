"use client";

/** The title and the base branch of a session's pull request, changed in place. */

import { Loader2 } from "lucide-react";
import { runAction } from "@/lib/run-action";
import { useEffect, useState, useTransition } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    Button,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    SearchableSelect
} from "@polaris/ui";
import { editSessionPullAction, sessionShipOptionsAction } from "./actions";

export function PullEditDialog({
    sessionId,
    title,
    base,
    onClose,
    onSaved
}: {
    sessionId: string;
    title: string;
    base: string;
    onClose: () => void;
    onSaved: () => void;
}) {
    const t = useTranslations("agents");
    const tcommon = useTranslations("common");
    const [name, setName] = useState(title);
    const [into, setInto] = useState(base);
    const [branches, setBranches] = useState<readonly string[]>([base]);
    const [error, setError] = useState<string | null>(null);
    const [busy, startTransition] = useTransition();

    useEffect(() => {
        let gone = false;
        // Until they are in, the base it has now is the only choice.
        void sessionShipOptionsAction(sessionId)
            .then((result) => {
                if (!gone && result.options)
                    setBranches([...new Set([base, ...result.options.branches])]);
            })
            .catch(() => undefined);
        return () => {
            gone = true;
        };
    }, [base, sessionId]);

    const wanted = name.trim();
    const changed = wanted !== title || into !== base;
    const save = () => {
        if (!wanted || !changed || busy) return;
        setError(null);
        startTransition(async () => {
            const result = await runAction(
                () =>
                    editSessionPullAction({
                        sessionId,
                        ...(wanted !== title ? { title: wanted } : {}),
                        ...(into !== base ? { base: into } : {})
                    }),
                setError
            );
            if (!result) return;
            if (result.error) return setError(result.error);
            onSaved();
        });
    };

    return (
        <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
            <DialogContent aria-describedby={undefined}>
                <DialogHeader>
                    <DialogTitle>{t("session.pr.edit.title")}</DialogTitle>
                </DialogHeader>
                <form
                    className="space-y-3"
                    onSubmit={(event) => {
                        event.preventDefault();
                        save();
                    }}
                >
                    <div className="space-y-1">
                        <label className="text-sm font-medium" htmlFor="pull-edit-title">
                            {t("session.ship.title")} *
                        </label>
                        <Input
                            id="pull-edit-title"
                            value={name}
                            maxLength={256}
                            onChange={(event) => setName(event.target.value)}
                            required
                        />
                    </div>
                    <div className="space-y-1">
                        <label className="text-sm font-medium" htmlFor="pull-edit-base">
                            {t("session.ship.base")}
                        </label>
                        <SearchableSelect
                            id="pull-edit-base"
                            searchPlaceholder={t("session.changes.searchRef")}
                            emptyText={t("session.changes.noRef")}
                            value={into}
                            onValueChange={setInto}
                            options={branches.map((branch) => ({ value: branch, label: branch }))}
                        />
                    </div>
                    {error ? (
                        <p role="alert" className="text-sm text-danger">
                            {error}
                        </p>
                    ) : null}
                    <DialogFooter>
                        <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
                            {tcommon("actions.cancel")}
                        </Button>
                        <Button
                            type="submit"
                            aria-disabled={!wanted || !changed || busy}
                            disabled={busy}
                        >
                            {busy ? <Loader2 className="size-4 shrink-0 animate-spin" /> : null}
                            {tcommon("actions.save")}
                        </Button>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    );
}
