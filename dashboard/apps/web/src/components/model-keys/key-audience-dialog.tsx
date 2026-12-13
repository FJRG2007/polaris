"use client";

/**
 * "Available to" for one deployment or organization key: everyone, or only the
 * groups, roles and teams picked here. The pickers read their choices from the
 * server as somebody types, so a deployment with thousands of teams still opens
 * at once. What is saved is what key resolution enforces (`key-audience.ts`).
 */

import { useMemo, useState } from "react";
import type { ModelKeyView } from "@/lib/agents/model-keys";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { AudienceKind, AudiencePage } from "@/lib/agents/key-audience-read";
import { EVERYONE, isEveryone, storeAudience, type KeyAudience } from "@/lib/agents/key-audience";
import {
    AsyncMultiSelect,
    Button,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogHeader,
    DialogTitle
} from "@polaris/ui";

/** How the dialog reaches the server for one owner. */
export interface KeyAudienceActions {
    /** The lists this owner's keys may be restricted by, in order. */
    kinds: readonly AudienceKind[];
    /** Whose keys these are (`ownerTag`), so one owner's choices are never
     *  drawn from another's cached page. */
    owner: string;
    search: (input: unknown) => Promise<AudiencePage>;
    /** Names of the ids a key's audience already holds, by id. */
    labels?: Readonly<Record<string, string>>;
}

export function KeyAudienceDialog({
    keyRow,
    actions,
    onClose,
    onSave
}: {
    keyRow: ModelKeyView;
    actions: KeyAudienceActions;
    onClose: () => void;
    /** Resolves to an error to show, or null once saved. */
    onSave: (audience: KeyAudience) => Promise<string | null>;
}) {
    const t = useTranslations("components");
    const tcommon = useTranslations("common");
    const initial = keyRow.audience ?? EVERYONE;
    const [restricted, setRestricted] = useState(!isEveryone(initial));
    const [draft, setDraft] = useState<KeyAudience>(initial);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const chosen: KeyAudience = restricted ? draft : EVERYONE;
    const empty = restricted && isEveryone(draft);
    const unchanged = keyRow.audience !== null && storeAudience(chosen) === storeAudience(initial);

    const submit = async () => {
        if (busy || empty || unchanged) return;
        setBusy(true);
        setError(null);
        const refused = await onSave(chosen);
        setBusy(false);
        if (refused) setError(refused);
    };

    return (
        <Dialog open onOpenChange={(next) => !next && !busy && onClose()}>
            <DialogContent className="max-h-[85vh] max-w-md overflow-y-auto overscroll-contain">
                <DialogHeader>
                    <DialogTitle>
                        {t("modelKeys.audience.title", { name: keyRow.name })}
                    </DialogTitle>
                    <DialogDescription>{t("modelKeys.audience.hint")}</DialogDescription>
                </DialogHeader>
                <form
                    className="flex flex-col gap-4"
                    onSubmit={(event) => {
                        event.preventDefault();
                        void submit();
                    }}
                >
                    {keyRow.audience === null ? (
                        <p className="text-sm text-danger" role="alert">
                            {t("modelKeys.audience.unreadable")}
                        </p>
                    ) : null}
                    <fieldset className="flex flex-col gap-2">
                        <legend className="sr-only">{t("modelKeys.audience.action")}</legend>
                        <label className="flex items-center gap-2 text-sm">
                            <input
                                type="radio"
                                name="audience"
                                checked={!restricted}
                                onChange={() => setRestricted(false)}
                            />
                            {t("modelKeys.audience.everyone")}
                        </label>
                        <label className="flex items-center gap-2 text-sm">
                            <input
                                type="radio"
                                name="audience"
                                checked={restricted}
                                onChange={() => setRestricted(true)}
                            />
                            {t("modelKeys.audience.only")}
                        </label>
                    </fieldset>
                    {restricted
                        ? actions.kinds.map((kind) => (
                              <AudiencePicker
                                  key={kind}
                                  kind={kind}
                                  owner={actions.owner}
                                  values={draft[kind]}
                                  labels={actions.labels}
                                  search={actions.search}
                                  onChange={(values) => setDraft({ ...draft, [kind]: values })}
                              />
                          ))
                        : null}
                    {empty ? (
                        <p className="text-xs text-muted-foreground">
                            {t("modelKeys.audience.pickOne")}
                        </p>
                    ) : null}
                    {error ? (
                        <p className="text-sm text-danger" role="alert">
                            {error}
                        </p>
                    ) : null}
                    <div className="flex flex-wrap items-center justify-end gap-2">
                        <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
                            {tcommon("actions.cancel")}
                        </Button>
                        <Button
                            type="submit"
                            disabled={busy || empty || unchanged}
                            aria-disabled={busy || empty || unchanged}
                        >
                            {t("modelKeys.save")}
                        </Button>
                    </div>
                </form>
            </DialogContent>
        </Dialog>
    );
}

interface Choice {
    id: string;
    name: string;
}

function AudiencePicker({
    kind,
    owner,
    values,
    labels,
    search,
    onChange
}: {
    kind: AudienceKind;
    owner: string;
    values: readonly string[];
    labels?: Readonly<Record<string, string>>;
    search: KeyAudienceActions["search"];
    onChange: (values: string[]) => void;
}) {
    const t = useTranslations("components");
    const load = useMemo(
        () =>
            ({ query, cursor }: { query: string; cursor: string | null }) =>
                search({ kind, query, cursor }),
        [kind, search]
    );
    const id = `key-audience-${kind}`;
    return (
        <div className="flex min-w-0 flex-col gap-1 text-sm">
            <label htmlFor={id}>{t(`modelKeys.audience.kinds.${kind}`)}</label>
            <AsyncMultiSelect<Choice>
                id={id}
                values={values}
                onValuesChange={onChange}
                selectedLabels={labels}
                load={load}
                cacheKey={`key-audience:${owner}:${kind}`}
                itemValue={(item) => item.id}
                itemLabel={(item) => item.name}
                placeholder={t("modelKeys.audience.placeholder")}
                searchPlaceholder={t("modelKeys.audience.search")}
                emptyText={t("modelKeys.audience.empty")}
            />
        </div>
    );
}
