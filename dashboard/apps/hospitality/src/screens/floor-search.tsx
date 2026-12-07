"use client";

import { useRef } from "react";
import { X } from "lucide-react";
import { useHospitalityT } from "./i18n";
import { Button, SearchField } from "@polaris/ui";

/**
 * The floor's search: a table by its number, a check by its number or name.
 * The keyboard opens on digits, since a number is what a waiter types most.
 * Enter takes the one match there is (`onSubmit` answers true) or puts the
 * keyboard away; Escape empties the field, then leaves it.
 */
export function FloorSearch(props: { value: string; onChange: (value: string) => void; onSubmit: () => boolean }) {
    const t = useHospitalityT();
    const field = useRef<HTMLInputElement>(null);
    return (
        <div className="relative min-w-0 flex-1 basis-40">
            <SearchField
                ref={field}
                value={props.value}
                onChange={(e) => props.onChange(e.target.value)}
                onKeyDown={(e) => {
                    if (e.key === "Enter") {
                        e.preventDefault();
                        if (props.onSubmit()) props.onChange("");
                        field.current?.blur();
                        return;
                    }
                    if (e.key !== "Escape") return;
                    e.preventDefault();
                    if (props.value) props.onChange("");
                    else field.current?.blur();
                }}
                placeholder={t("floor.searchHint")}
                aria-label={t("floor.search")}
                inputMode="numeric"
                enterKeyHint="search"
                autoCapitalize="none"
                autoCorrect="off"
                maxLength={80}
                data-hosp-tap
                className="pe-9"
            />
            {props.value ? (
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="absolute end-0.5 top-1/2 size-7 -translate-y-1/2"
                    aria-label={t("search.clear")}
                    title={t("search.clear")}
                    onClick={() => {
                        props.onChange("");
                        field.current?.focus();
                    }}
                >
                    <X aria-hidden />
                </Button>
            ) : null}
        </div>
    );
}
