"use client";

/**
 * A picker over any list a server action answers a page at a time: the search
 * and the cursor go to the action, so the browser never holds more than the
 * pages somebody scrolled through. A screen supplies the action and what is
 * fixed about the list (`scope`); the picker supplies the paging.
 */

import * as ui from "@polaris/ui";
import { useCallback } from "react";
import { pickedServer, useAddServerEntry } from "@/components/add-server";

/** A server action that answers a page, or an error sentence. */
export type PageReader<T> = (
    input: Record<string, unknown>
) => Promise<{ items: T[]; next: string | null } | { error: string }>;

/** A page loader and an id resolver over one action, keyed by what is asked. */
export function usePaged<T>(read: PageReader<T>, scope: Record<string, unknown>) {
    const key = JSON.stringify(scope);
    const load = useCallback<ui.AsyncLoad<T>>(
        async ({ query, cursor }) => {
            const result = await read({ ...JSON.parse(key), query, cursor });
            if ("error" in result) throw new Error(result.error);
            return result;
        },
        [key, read]
    );
    const resolve = useCallback(
        async (id: string) => {
            const result = await read({ ...JSON.parse(key), ids: [id] });
            return "error" in result ? null : (result.items[0] ?? null);
        },
        [key, read]
    );
    return { load, resolve, key };
}

interface PagedProps<T> {
    read: PageReader<T>;
    /** What is fixed about the list - sent with every page. */
    scope: Record<string, unknown>;
    /** The cache the pages live under; the scope is added to it. */
    cache: string;
    itemLabel?: (item: T) => string;
    itemDetail?: (item: T) => string | null | undefined;
    fixed?: readonly ui.AsyncFixedOption[];
    placeholder: string;
    searchPlaceholder: string;
    emptyText: string;
    disabled?: boolean;
    className?: string;
    id?: string;
    "aria-label"?: string;
}

const idOf = (item: { id: string }) => item.id;
const nameOf = (item: { name: string }) => item.name;

export function PagedPicker<T extends { id: string; name: string }>({
    read,
    scope,
    cache,
    itemLabel,
    addServer = false,
    create,
    onValueChange,
    ...rest
}: PagedProps<T> & {
    value: string | null;
    onValueChange: (id: string, item: T | null) => void;
    selectedLabel?: string;
    /** The "New ..." entry, last with the shared + (host API 1.7). */
    create?: ui.NewOption;
    /** The list is the reader's own servers: end it with "Add a server" for
     *  whoever may add one (host API 1.25). */
    addServer?: boolean;
}) {
    const { load, resolve, key } = usePaged<T>(read, scope);
    const addServerEntry = useAddServerEntry(addServer);
    return (
        <ui.AsyncSelect<T>
            {...rest}
            onValueChange={addServer ? pickedServer(onValueChange) : onValueChange}
            create={create ?? addServerEntry}
            load={load}
            resolve={resolve}
            cacheKey={`${cache}:${key}`}
            itemValue={idOf}
            itemLabel={itemLabel ?? nameOf}
        />
    );
}
