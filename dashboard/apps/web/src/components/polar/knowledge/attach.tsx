"use client";

/**
 * The collections attached to an agent or a project, as checkboxes. Each tick
 * is saved at once; only collections this account reads are offered.
 */

import { useEffect, useState } from "react";
import { Checkbox, Skeleton } from "@polaris/ui";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { attachedKnowledgeAction } from "@/app/(app)/polar/settings/knowledge-actions";

export function KnowledgeAttach({ target }: { target: { agentId: string } | { projectId: string } }) {
    const t = useTranslations("polar");
    const [state, setState] = useState<{ attached: string[]; choices: { id: string; name: string }[] } | null>(null);
    const [failed, setFailed] = useState(false);
    const key = JSON.stringify(target);

    useEffect(() => {
        void attachedKnowledgeAction({ target: JSON.parse(key) }).then((answer) => {
            if (answer.ok) setState(answer.value);
            else setFailed(true);
        });
    }, [key]);

    const toggle = async (id: string, on: boolean) => {
        if (!state) return;
        const ids = on ? [...state.attached, id] : state.attached.filter((one) => one !== id);
        setState({ ...state, attached: ids });
        const answer = await attachedKnowledgeAction({ target, ids }).catch(() => null);
        setFailed(!answer?.ok);
        setState(answer?.ok ? answer.value : state);
    };

    return (
        <fieldset className="flex min-w-0 flex-col gap-1.5">
            <legend className="mb-1.5 text-sm font-medium">{t("knowledge.title")}</legend>
            {failed ? <p className="text-xs text-danger">{t("knowledge.refusals.failed")}</p> : null}
            {!state ? (
                failed ? null : (
                    <Skeleton className="h-6 w-40" />
                )
            ) : state.choices.length === 0 ? (
                <p className="text-xs text-muted-foreground">{t("knowledge.emptyHint")}</p>
            ) : (
                <div className="flex max-h-40 flex-col gap-1.5 overflow-y-auto overscroll-contain">
                    {state.choices.map((choice) => (
                        <label key={choice.id} className="flex min-w-0 items-center gap-2 text-sm">
                            <Checkbox
                                checked={state.attached.includes(choice.id)}
                                onChange={(event) => void toggle(choice.id, event.target.checked)}
                            />
                            <span className="truncate" title={choice.name}>
                                {choice.name}
                            </span>
                        </label>
                    ))}
                </div>
            )}
        </fieldset>
    );
}
