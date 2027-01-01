/**
 * What a phone last read of Polar, answered again when there is no network.
 * Kept in the account's own store, which signing out deletes.
 */

import { offlineStore } from "@/lib/offline/app-writes";

const BODY_MOST = 500_000;

export const onPhone = (): boolean =>
    typeof window !== "undefined" && window.matchMedia?.("(max-width: 639px)").matches === true;

export async function keptFetch(url: string, init?: RequestInit): Promise<Response> {
    const ask = () => (init ? fetch(url, init) : fetch(url));
    if (!onPhone()) return ask();
    try {
        const response = await ask();
        if (response.ok)
            void response
                .clone()
                .text()
                .then((body) =>
                    body.length <= BODY_MOST ? offlineStore.write("reads", url, body) : false
                )
                .catch(() => undefined);
        return response;
    } catch (error) {
        if (init?.signal?.aborted) throw error;
        const body = await offlineStore.read<string>("reads", url);
        if (body === null) throw error;
        return new Response(body, { headers: { "content-type": "application/json" } });
    }
}
