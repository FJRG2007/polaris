"use client";

/**
 * One of the person's own sessions, searched on the server a page at a time
 * through `/api/polar/code/sessions/options` - a route rather than a server
 * action, so the panel that draws this carries no server code at all.
 */

import { PagedPicker, type PageReader } from "@/components/paged-picker";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { readLifecycle } from "@/components/polar/session-lifecycle/lifecycle-client";

type Option = { id: string; name: string; detail: string };

/** The picker's page reader over the route. */
export const readSessionOptions: PageReader<Option> = async (input) => {
    const query: Record<string, string> = {};
    if (typeof input.query === "string" && input.query) query.query = input.query;
    if (typeof input.cursor === "string" && input.cursor) query.cursor = input.cursor;
    if (typeof input.exclude === "string" && input.exclude) query.exclude = input.exclude;
    if (Array.isArray(input.ids)) query.ids = input.ids.join(",");
    return readLifecycle("/api/polar/code/sessions/options", query);
};

export function SessionPicker({
    value,
    onChange,
    exclude,
    disabled,
    id
}: {
    value: string | null;
    onChange: (id: string) => void;
    /** A session not to offer, such as the one sending. */
    exclude?: string | null;
    disabled?: boolean;
    id?: string;
}) {
    const t = useTranslations("polar");
    return (
        <PagedPicker<Option>
            id={id}
            read={readSessionOptions}
            scope={exclude ? { exclude } : {}}
            cache="polar-lifecycle-sessions"
            value={value}
            onValueChange={(picked) => onChange(picked)}
            itemDetail={(item) => item.detail || null}
            placeholder={t("sessionLifecycle.picker.placeholder")}
            searchPlaceholder={t("sessionLifecycle.picker.search")}
            emptyText={t("sessionLifecycle.picker.empty")}
            aria-label={t("sessionLifecycle.picker.label")}
            disabled={disabled}
        />
    );
}
