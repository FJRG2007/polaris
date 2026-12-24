"use client";

/**
 * Picks several of a list drawn from data. A short list is a row of
 * checkboxes; from `SEARCH_FROM` it is a searched `Select` to add from and the
 * chosen ones listed with a button to take each one out.
 */

import { X } from "lucide-react";
import { useHospitalityT } from "./i18n";
import { TOUCH, TOUCH_ROW } from "./touch";
import { Button, Checkbox, Select, cn } from "@polaris/ui";

const SEARCH_FROM = 12;

export interface PickListProps {
    readonly title: string;
    readonly items: ReadonlyArray<{ readonly id: string; readonly name: string }>;
    readonly chosen: readonly string[];
    readonly onChange: (next: string[]) => void;
    /** Shown when the list has nothing to pick from. */
    readonly noneText: string;
    /** Shown when nothing is chosen, for a list where that means something (every area). */
    readonly emptyText?: string;
}

export function PickList(props: PickListProps) {
    const t = useHospitalityT();
    const chosen = new Set(props.chosen);
    const remove = (id: string) => props.onChange(props.chosen.filter((x) => x !== id));
    if (props.items.length < SEARCH_FROM) {
        return (
            <fieldset className="flex min-w-0 flex-col gap-1 text-sm">
                <legend className="mb-1 font-medium">{props.title}</legend>
                {props.items.length === 0 ? (
                    <span className="text-muted-foreground">{props.noneText}</span>
                ) : null}
                {props.items.map((x) => (
                    <label key={x.id} className={cn("flex min-w-0 items-center gap-3", TOUCH_ROW)}>
                        <Checkbox
                            checked={chosen.has(x.id)}
                            onChange={(e) =>
                                e.target.checked
                                    ? props.onChange([...props.chosen, x.id])
                                    : remove(x.id)
                            }
                        />
                        <span className="min-w-0 truncate" title={x.name}>
                            {x.name}
                        </span>
                    </label>
                ))}
                {props.emptyText && props.items.length > 0 && chosen.size === 0 ? (
                    <span className="text-muted-foreground">{props.emptyText}</span>
                ) : null}
            </fieldset>
        );
    }
    const picked = props.items.filter((x) => chosen.has(x.id));
    const options = props.items
        .filter((x) => !chosen.has(x.id))
        .map((x) => ({ value: x.id, label: x.name }));
    return (
        <fieldset className="flex min-w-0 flex-col gap-2 text-sm">
            <legend className="mb-1 font-medium">{props.title}</legend>
            <Select
                value=""
                onValueChange={(id) => id && props.onChange([...props.chosen, id])}
                options={options}
                placeholder={t("pick.add")}
                aria-label={props.title}
            />
            {picked.length === 0 && props.emptyText ? (
                <span className="text-muted-foreground">{props.emptyText}</span>
            ) : null}
            {picked.length > 0 ? (
                <ul className="flex max-h-60 min-w-0 flex-col gap-1 overflow-y-auto">
                    {picked.map((x) => (
                        <li
                            key={x.id}
                            className={cn(
                                "flex min-w-0 items-center justify-between gap-3",
                                TOUCH_ROW
                            )}
                        >
                            <span className="min-w-0 truncate" title={x.name}>
                                {x.name}
                            </span>
                            <Button
                                type="button"
                                variant="ghost"
                                size="icon"
                                className={cn("shrink-0", TOUCH)}
                                aria-label={t("pick.remove", { name: x.name })}
                                onClick={() => remove(x.id)}
                            >
                                <X className="size-4" />
                            </Button>
                        </li>
                    ))}
                </ul>
            ) : null}
        </fieldset>
    );
}
