"use client";

/** The browser's side of `/api/polar/media`: the calls, and the two reads the
 *  cards, the editor and the library share. */

import * as shared from "@/lib/polar/media/shared";
import { useCallback, useEffect, useState } from "react";
import type { MediaModel } from "@/lib/polar/media/catalog";
import { useLocale } from "@/components/i18n/i18n-provider";

export type Answer<T> = { ok: true; data: T } | { ok: false; code: shared.MediaErrorCode };

export async function mediaCall<T>(url: string, init?: RequestInit): Promise<Answer<T>> {
    try {
        const response = await fetch(url, {
            ...init,
            headers: init?.body ? { "content-type": "application/json" } : undefined
        });
        const data = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
        if (!response.ok || !data) return { ok: false, code: shared.mediaErrorCode(data?.error) };
        return { ok: true, data };
    } catch {
        return { ok: false, code: "failed" };
    }
}

export const post = <T,>(url: string, body: unknown) =>
    mediaCall<T>(url, { method: "POST", body: JSON.stringify(body) });

export interface MediaModels {
    models: MediaModel[];
    settings: { imageModel: string | null; editModel: string | null; videoModel: string | null };
}

/** The models this person can use; read once `wanted` is true. */
export function useMediaModels(wanted = true) {
    const [state, setState] = useState<{ data: MediaModels | null; failed: boolean }>({
        data: null,
        failed: false
    });
    useEffect(() => {
        if (!wanted) return;
        let gone = false;
        void mediaCall<MediaModels>("/api/polar/media/models").then((answer) => {
            if (gone) return;
            setState(
                answer.ok ? { data: answer.data, failed: false } : { data: null, failed: true }
            );
        });
        return () => {
            gone = true;
        };
    }, [wanted]);
    const save = useCallback((patch: Partial<MediaModels["settings"]>) => {
        setState((now) =>
            now.data
                ? { ...now, data: { ...now.data, settings: { ...now.data.settings, ...patch } } }
                : now
        );
        void mediaCall("/api/polar/media/models", { method: "PUT", body: JSON.stringify(patch) });
    }, []);
    return { ...state, save };
}

export interface MediaDetail {
    item: shared.MediaItem;
    versions: shared.MediaItem[];
}

const POLL_MS = 3000;

/** One item and its versions, asked again while something in it is running. */
export function useMediaDetail(id: string) {
    const [detail, setDetail] = useState<MediaDetail | null>(null);
    const [error, setError] = useState<shared.MediaErrorCode | null>(null);
    const [round, setRound] = useState(0);
    const reload = useCallback(() => setRound((now) => now + 1), []);
    useEffect(() => {
        let gone = false;
        let timer: number | undefined;
        const read = async () => {
            // A hidden tab does not ask; it asks when it is looked at again.
            if (document.visibilityState === "hidden") {
                timer = window.setTimeout(read, POLL_MS);
                return;
            }
            const answer = await mediaCall<MediaDetail>(`/api/polar/media/${id}`);
            if (gone) return;
            if (answer.ok) {
                setDetail(answer.data);
                setError(null);
            } else setError(answer.code);
            const waiting = answer.ok
                ? answer.data.versions.some((version) => version.status === "running")
                : answer.code === "failed";
            if (waiting) timer = window.setTimeout(read, POLL_MS);
        };
        void read();
        return () => {
            gone = true;
            window.clearTimeout(timer);
        };
    }, [id, round]);
    return { detail, error, reload };
}

/** A price in US dollars, as the providers list it. */
export function usePrice() {
    const locale = useLocale();
    return useCallback(
        (value: number) =>
            new Intl.NumberFormat(locale, {
                style: "currency",
                currency: "USD",
                maximumFractionDigits: 3
            }).format(value),
        [locale]
    );
}

export async function copyImage(url: string): Promise<boolean> {
    try {
        // The promise goes into the item itself: Safari only allows a copy
        // that starts inside the click.
        const png = (async () => {
            const bitmap = await createImageBitmap(await (await fetch(url)).blob());
            const canvas = document.createElement("canvas");
            canvas.width = bitmap.width;
            canvas.height = bitmap.height;
            canvas.getContext("2d")!.drawImage(bitmap, 0, 0);
            return new Promise<Blob>((resolve, reject) =>
                canvas.toBlob((blob) => (blob ? resolve(blob) : reject()), "image/png")
            );
        })();
        await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
        return true;
    } catch {
        return false;
    }
}
