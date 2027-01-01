"use client";

/**
 * A project's grouping and ownership rules. Each change is saved as it is made:
 * a rule is added from its list's button and removed from its own row.
 */

import * as actions from "./actions";
import { Plus, Trash2 } from "lucide-react";
import { runAction } from "@/lib/run-action";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { useCallback, useEffect, useState, type FormEvent } from "react";
import { PeoplePicker, type PickedPerson } from "@/components/people-picker";
import { RULE_FIELDS, type RuleField } from "@/lib/telemetry/grouping-rules";
import {
    Button,
    Dialog,
    DialogContent,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    Select,
    Skeleton,
    useResetOnOpen
} from "@polaris/ui";

function RuleList({
    title,
    hint,
    empty,
    rows,
    onRemove,
    onAdd
}: {
    title: string;
    hint: string;
    empty: string;
    rows: readonly { id: string; lead: string; pattern: string }[];
    onRemove: (id: string) => void;
    onAdd: () => void;
}) {
    const t = useTranslations("telemetry");
    return (
        <section className="flex flex-col gap-2">
            <div className="flex flex-wrap items-start justify-between gap-2">
                <div className="min-w-0 flex-[1_1_16rem]">
                    <h3 className="text-sm font-medium">{title}</h3>
                    <p className="text-xs text-muted-foreground">{hint}</p>
                </div>
                <Button type="button" size="sm" variant="outline" onClick={onAdd}>
                    <Plus className="size-4" /> {t("grouping.add")}
                </Button>
            </div>
            <div className="overflow-hidden rounded-lg border border-border">
                {rows.length === 0 ? (
                    <p className="px-3 py-3 text-xs text-muted-foreground">{empty}</p>
                ) : (
                    <ul className="divide-y divide-border">
                        {rows.map((row) => (
                            <li key={row.id} className="flex min-w-0 items-center gap-3 px-3 py-1.5 text-xs">
                                <span className="w-24 shrink-0 truncate text-muted-foreground" title={row.lead}>
                                    {row.lead}
                                </span>
                                <span className="min-w-0 flex-1 truncate font-mono" title={row.pattern}>
                                    {row.pattern}
                                </span>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="icon-sm"
                                    aria-label={t("grouping.remove")}
                                    title={t("grouping.remove")}
                                    onClick={() => onRemove(row.id)}
                                >
                                    <Trash2 className="size-3.5" />
                                </Button>
                            </li>
                        ))}
                    </ul>
                )}
            </div>
        </section>
    );
}

export function GroupingRulesView({ projectId }: { projectId: string }) {
    const t = useTranslations("telemetry");
    const tcommon = useTranslations("common");
    const [rules, setRules] = useState<actions.GroupingRules | null>(null);
    const [error, setError] = useState("");
    const [saving, setSaving] = useState(false);
    const [field, setField] = useState<RuleField>("type");
    const [pattern, setPattern] = useState("");
    const [path, setPath] = useState("");
    const [owner, setOwner] = useState<readonly PickedPerson[]>([]);
    /** The list a rule is being added to. */
    const [adding, setAdding] = useState<"fingerprint" | "ownership" | null>(null);
    useResetOnOpen(adding !== null, () => {
        setError("");
        setField("type");
        setPattern("");
        setPath("");
        setOwner([]);
    });

    const load = useCallback(async () => {
        const result = await runAction(() => actions.groupingRulesAction({ projectId }), setError);
        if (result?.error) setError(result.error);
        setRules(result?.rules ?? { fingerprint: [], ownership: [] });
    }, [projectId]);

    useEffect(() => {
        setRules(null);
        void load();
    }, [load]);

    if (!rules) {
        return (
            <div className="flex flex-col gap-3" aria-busy="true">
                <Skeleton className="h-8 w-72 max-w-full" />
                <Skeleton className="h-32 w-full" />
            </div>
        );
    }

    const save = async (next: actions.GroupingRules): Promise<boolean> => {
        setSaving(true);
        const result = await runAction(
            () =>
                actions.saveGroupingRulesAction({
                    projectId,
                    fingerprint: next.fingerprint,
                    ownership: next.ownership.map(({ id, pattern, userId }) => ({ id, pattern, userId }))
                }),
            setError
        );
        setSaving(false);
        if (!result || result.error) {
            if (result?.error) setError(result.error);
            return false;
        }
        setError("");
        setRules(next);
        return true;
    };

    const ready =
        !saving &&
        (adding === "fingerprint" ? pattern.trim() !== "" : path.trim() !== "" && Boolean(owner[0]));

    const add = async (event: FormEvent) => {
        event.preventDefault();
        if (!ready) return;
        const id = crypto.randomUUID();
        const person = owner[0];
        const saved =
            adding === "fingerprint"
                ? await save({
                      ...rules,
                      fingerprint: [...rules.fingerprint, { id, field, pattern: pattern.trim() }]
                  })
                : person
                  ? await save({
                        ...rules,
                        ownership: [
                            ...rules.ownership,
                            { id, pattern: path.trim(), userId: person.id, name: person.name }
                        ]
                    })
                  : false;
        if (saved) setAdding(null);
    };

    const problem = error ? (
        <p role="alert" className="rounded-md bg-danger-soft px-3 py-2 text-sm text-danger-ink">
            {error}
        </p>
    ) : null;

    return (
        <div className="flex max-w-2xl flex-col gap-6">
            {adding === null ? problem : null}
            <RuleList
                title={t("grouping.fingerprintTitle")}
                hint={t("grouping.fingerprintHint")}
                empty={t("grouping.fingerprintEmpty")}
                rows={rules.fingerprint.map((rule) => ({
                    id: rule.id,
                    lead: t(`grouping.fields.${rule.field}`),
                    pattern: rule.pattern
                }))}
                onAdd={() => setAdding("fingerprint")}
                onRemove={(id) =>
                    void save({ ...rules, fingerprint: rules.fingerprint.filter((rule) => rule.id !== id) })
                }
            />
            <RuleList
                title={t("grouping.ownershipTitle")}
                hint={t("grouping.ownershipHint")}
                empty={t("grouping.ownershipEmpty")}
                rows={rules.ownership.map((rule) => ({ id: rule.id, lead: rule.name || t("grouping.gone"), pattern: rule.pattern }))}
                onAdd={() => setAdding("ownership")}
                onRemove={(id) => void save({ ...rules, ownership: rules.ownership.filter((rule) => rule.id !== id) })}
            />
            <Dialog open={adding !== null} onOpenChange={(next) => !next && !saving && setAdding(null)}>
                <DialogContent className="max-w-md" aria-describedby={undefined}>
                    <DialogHeader>
                        <DialogTitle>
                            {t(adding === "ownership" ? "grouping.ownershipNew" : "grouping.fingerprintNew")}
                        </DialogTitle>
                    </DialogHeader>
                    <form className="flex flex-col gap-3" onSubmit={add}>
                        {adding === "ownership" ? (
                            <>
                                <Input
                                    autoFocus
                                    value={path}
                                    maxLength={300}
                                    onChange={(change) => setPath(change.target.value)}
                                    placeholder={t("grouping.path")}
                                    aria-label={t("grouping.path")}
                                />
                                <PeoplePicker
                                    picked={owner}
                                    onChange={setOwner}
                                    max={1}
                                    label={t("assign.find")}
                                    search={(query) => actions.searchAssigneesAction(projectId, query)}
                                />
                            </>
                        ) : (
                            <div className="flex flex-wrap gap-2">
                                <Select
                                    value={field}
                                    onValueChange={(value) => setField(value as RuleField)}
                                    options={RULE_FIELDS.map((one) => ({ value: one, label: t(`grouping.fields.${one}`) }))}
                                    className="w-32"
                                    aria-label={t("grouping.field")}
                                />
                                <Input
                                    autoFocus
                                    className="min-w-0 flex-[1_1_12rem]"
                                    value={pattern}
                                    maxLength={300}
                                    onChange={(change) => setPattern(change.target.value)}
                                    placeholder={t("grouping.pattern")}
                                    aria-label={t("grouping.pattern")}
                                />
                            </div>
                        )}
                        {problem}
                        <DialogFooter>
                            <Button type="button" variant="ghost" disabled={saving} onClick={() => setAdding(null)}>
                                {tcommon("actions.cancel")}
                            </Button>
                            <Button type="submit" disabled={!ready}>
                                {t("grouping.add")}
                            </Button>
                        </DialogFooter>
                    </form>
                </DialogContent>
            </Dialog>
        </div>
    );
}
