"use client";

/** Which components to hear about. None ticked means the whole page. */

import { useStatusT } from "./i18n";

export function ComponentChoice({
    components,
    selected,
    onChange
}: {
    components: readonly { id: string; name: string }[];
    selected: readonly string[];
    onChange: (ids: string[]) => void;
}) {
    const t = useStatusT();
    if (components.length === 0) return null;
    return (
        <fieldset className="space-y-2">
            <legend className="text-xs text-muted-foreground">{t("subscribe.only")}</legend>
            <div className="flex max-h-40 flex-wrap gap-x-4 gap-y-2 overflow-y-auto">
                {components.map((component) => (
                    <label key={component.id} className="flex min-w-0 items-center gap-2 text-sm">
                        <input
                            type="checkbox"
                            className="size-4 shrink-0 accent-primary"
                            checked={selected.includes(component.id)}
                            onChange={(event) =>
                                onChange(
                                    event.target.checked
                                        ? [...selected, component.id]
                                        : selected.filter((id) => id !== component.id)
                                )
                            }
                        />
                        <span className="truncate" title={component.name}>
                            {component.name}
                        </span>
                    </label>
                ))}
            </div>
        </fieldset>
    );
}
