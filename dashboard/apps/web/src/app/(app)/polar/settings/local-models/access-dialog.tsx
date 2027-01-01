"use client";

/** Who may use one server model: whoever may use server models, everyone on Polar, or chosen people and groups. */

import { useEffect, useState } from "react";
import * as actions from "./access-actions";
import { useTranslations } from "@/components/i18n/i18n-provider";
import {
    Button,
    Checkbox,
    Dialog,
    DialogContent,
    DialogDescription,
    DialogFooter,
    DialogHeader,
    DialogTitle,
    Input,
    RadioGroup,
    settingType,
    Skeleton
} from "@polaris/ui";

const AUDIENCES = ["default", "everyone", "chosen"] as const;
type Audience = (typeof AUDIENCES)[number];
const SEARCH_WAIT_MS = 250;
const keyOf = (entry: { type: string; id: string }) => `${entry.type}:${entry.id}`;

export function ModelAccessDialog({
    serverId,
    tag,
    onClose
}: {
    serverId: string;
    tag: string;
    onClose: () => void;
}) {
    const t = useTranslations("polar");
    const [view, setView] = useState<actions.ModelAccessView | null>(null);
    const [audience, setAudience] = useState<Audience | null>(null);
    const [chosen, setChosen] = useState<Map<string, actions.PrincipalChoice>>(new Map());
    const [query, setQuery] = useState("");
    const [error, setError] = useState<string | null>(null);
    const [saving, setSaving] = useState(false);

    useEffect(() => {
        let live = true;
        const timer = setTimeout(
            () => {
                void actions
                    .modelAccessAction({ serverId, tag }, query)
                    .then((found) => {
                        if (!live) return;
                        if (!found) return setError(t("localEngine.access.failed"));
                        setView(found);
                        // The first answer is what the model is set to; later ones only search.
                        setAudience((current) => {
                            if (current) return current;
                            setChosen(new Map(found.chosen.map((entry) => [keyOf(entry), entry])));
                            return found.audience;
                        });
                    })
                    .catch(() => live && setError(t("localEngine.access.failed")));
            },
            query ? SEARCH_WAIT_MS : 0
        );
        return () => {
            live = false;
            clearTimeout(timer);
        };
    }, [serverId, tag, query, t]);

    const listed = [
        ...chosen.values(),
        ...(view?.choices ?? []).filter((entry) => !chosen.has(keyOf(entry)))
    ];
    const ready = audience !== null && (audience !== "chosen" || chosen.size > 0);

    const save = async () => {
        if (!ready || saving) return;
        setSaving(true);
        const result = await actions
            .setModelAccessAction(
                { serverId, tag },
                audience === "chosen"
                    ? {
                          audience,
                          principals: [...chosen.values()].map(({ type, id }) => ({ type, id }))
                      }
                    : { audience }
            )
            .catch(() => ({ error: t("localEngine.access.failed") }));
        setSaving(false);
        if (result.error) setError(result.error);
        else onClose();
    };

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent className="max-w-lg">
                <DialogHeader>
                    <DialogTitle>{t("localEngine.access.title")}</DialogTitle>
                    <DialogDescription className="truncate" title={tag}>
                        {tag}
                    </DialogDescription>
                </DialogHeader>
                {audience === null ? (
                    error ? null : (
                        <Skeleton className="h-28 w-full" aria-hidden />
                    )
                ) : (
                    <div className="flex min-w-0 flex-col gap-3">
                        <RadioGroup
                            aria-label={t("localEngine.access.title")}
                            value={audience}
                            onValueChange={(value) => setAudience(value as Audience)}
                            options={AUDIENCES.map((value) => ({
                                value,
                                label: t(`localEngine.access.${value}`),
                                description: t(`localEngine.access.${value}Hint`)
                            }))}
                        />
                        {audience === "chosen" ? (
                            <div className="flex min-w-0 flex-col gap-2">
                                <Input
                                    value={query}
                                    maxLength={120}
                                    aria-label={t("localEngine.access.search")}
                                    placeholder={t("localEngine.access.search")}
                                    onChange={(event) => setQuery(event.target.value)}
                                />
                                <ul className="flex max-h-56 min-w-0 flex-col overflow-y-auto overscroll-contain rounded-md border border-border">
                                    {listed.length === 0 ? (
                                        <li className={`${settingType.hint} p-3`}>
                                            {t("localEngine.access.nobody")}
                                        </li>
                                    ) : null}
                                    {listed.map((entry) => {
                                        const key = keyOf(entry);
                                        return (
                                            <li key={key}>
                                                <label className="flex min-w-0 cursor-pointer items-center gap-2 px-3 py-2">
                                                    <Checkbox
                                                        checked={chosen.has(key)}
                                                        onChange={(event) => {
                                                            const next = new Map(chosen);
                                                            if (event.target.checked)
                                                                next.set(key, entry);
                                                            else next.delete(key);
                                                            setChosen(next);
                                                        }}
                                                    />
                                                    <span
                                                        className={`min-w-0 flex-1 truncate ${settingType.body}`}
                                                        title={entry.name}
                                                    >
                                                        {entry.name}
                                                    </span>
                                                    <span
                                                        className={`${settingType.hint} min-w-0 max-w-[45%] truncate`}
                                                        title={entry.detail}
                                                    >
                                                        {t(`localEngine.access.kind.${entry.type}`)}
                                                        {entry.detail ? ` - ${entry.detail}` : ""}
                                                    </span>
                                                </label>
                                            </li>
                                        );
                                    })}
                                </ul>
                            </div>
                        ) : null}
                    </div>
                )}
                {error ? (
                    <p role="alert" className={settingType.error}>
                        {error}
                    </p>
                ) : null}
                <DialogFooter>
                    <Button type="button" variant="ghost" onClick={onClose}>
                        {t("localEngine.access.cancel")}
                    </Button>
                    <Button
                        type="button"
                        variant="primary"
                        disabled={!ready || saving}
                        onClick={() => void save()}
                    >
                        {t("localEngine.access.save")}
                    </Button>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    );
}
