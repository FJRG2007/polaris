/**
 * This browser's MLS device (docs/chat-e2ee-mls.md): the WebAssembly member
 * from public/core-rs/mls (staged by scripts/copy-core-rs-assets.mjs), its
 * state in IndexedDB, small public notes in localStorage and the delivery route
 * as transport. Nothing is fetched until `openBrowserDevice` is called, and no
 * screen calls it while `chatE2eeEnabled()` is off.
 */

import { randomUuid } from "@polaris/core/random-uuid";
import { IndexedDbMlsStore } from "@polaris/core-rs/mls-store";
import {
    fetchTransport,
    MlsDevice,
    type MlsDeviceOptions,
    type MlsMemberClass
} from "./mls-client";
import { IndexedDbHistoryKeyStore } from "./mls-history-keys";
import { deviceAcrossTabs } from "./device-across-tabs";
import * as peerKeys from "./peer-keys";
import * as keyLog from "./key-log-client";
import { SealedSearchIndex } from "./sealed-search-index";

const BASE = "/core-rs/mls/";
const DEVICE_NOTE = "polaris-mls/device/";

/**
 * The name of the error thrown when this build has no MLS binding to load: no
 * retry brings it, so a sealed send is shown as not sent rather than kept
 * waiting (`sealedSendFailure`).
 */
export const MLS_UNAVAILABLE = "MlsUnavailable";

let loading: Promise<MlsMemberClass> | null = null;

/** The WebAssembly `MlsMember`, loaded once per page. */
export function loadMlsMember(): Promise<MlsMemberClass> {
    loading ??= (async () => {
        const response = await fetch(`${BASE}manifest.json`, { cache: "no-cache" });
        if (!response.ok)
            throw Object.assign(new Error("this build ships without the MLS WebAssembly binding"), {
                name: MLS_UNAVAILABLE
            });
        const manifest = (await response.json()) as { glue: string; wasm: string };
        const glue = (await import(
            /* webpackIgnore: true */ /* @vite-ignore */ `${BASE}${manifest.glue}`
        )) as {
            default(input: { module_or_path: string }): Promise<unknown>;
            MlsMember: MlsMemberClass;
        };
        await glue.default({ module_or_path: `${BASE}${manifest.wasm}` });
        return glue.MlsMember;
    })().catch((caught: unknown) => {
        loading = null;
        throw caught;
    });
    return loading;
}

/** This browser's device id for the account: made once, kept beside its store. */
export function browserDeviceId(userId: string): string {
    const key = DEVICE_NOTE + userId;
    const known = localStorage.getItem(key);
    if (known) return known;
    const made = randomUuid().replaceAll("-", "");
    localStorage.setItem(key, made);
    return made;
}

/**
 * This browser's device id for the account when it already has one, without
 * making one: the sessions page marks the row it is open on, and a page that
 * only reads must not add a device. Null when storage is unreadable.
 */
export function existingBrowserDeviceId(userId: string): string | null {
    try {
        return localStorage.getItem(DEVICE_NOTE + userId);
    } catch {
        return null;
    }
}

/**
 * Open (and register) this browser's device for the signed-in account. With
 * `account` (the account key's HPKE pair) it seals and opens history keys for
 * the account too.
 */
export async function openBrowserDevice(
    userId: string,
    account?: MlsDeviceOptions["account"]
): Promise<MlsDevice> {
    const device = browserDeviceId(userId);
    const [MlsMember, store, historyKeys] = await Promise.all([
        loadMlsMember(),
        IndexedDbMlsStore.open(device),
        IndexedDbHistoryKeyStore.open(device)
    ]);
    // Every tab of this browser shares the device: one operation at a time, each on the newest store (`device-across-tabs`).
    return deviceAcrossTabs(
        device,
        store,
        (tracked) =>
            MlsDevice.open({
                userId,
                device,
                MlsMember,
                store: tracked,
                historyKeys,
                ...(account ? { account } : {}),
                vouch: (channelId, served) =>
                    keyLog.vouchedAccounts(
                        userId,
                        channelId,
                        served,
                        peerKeys.refetchServed(channelId)
                    ),
                notes: localStorage,
                transport: fetchTransport()
            }),
        {
            locks: typeof navigator !== "undefined" ? (navigator.locks ?? null) : null,
            notes: localStorage
        },
        (opened) => opened.register()
    );
}

/**
 * Delete this browser's device for the account - its MLS state, the history
 * keys it kept and its index of opened sealed text - when the account signs out of this browser. Its groups see a
 * stale leaf until a member removes it; a later sign-in is a new device.
 */
/**
 * Tell the server this browser's device for the account is leaving, while the
 * session still stands (before the sign-out): it forgets the device and its key
 * packages, and every group drops its leaf at the next member's send. Never
 * holds the sign-out up for long: a request that does not answer in `waitMs`
 * is let go, and the inactivity limit retires the device later instead.
 */
export async function retireBrowserDevice(
    userId: string,
    waitMs = 3_000,
    transport = fetchTransport()
): Promise<void> {
    const device = localStorage.getItem(DEVICE_NOTE + userId);
    if (!device) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((resolve) => (timer = setTimeout(resolve, waitMs)));
    await Promise.race([
        transport({ op: "retire-device", device }).then(
            () => undefined,
            () => undefined
        ),
        late
    ]);
    clearTimeout(timer);
}

export async function forgetBrowserDevice(userId: string): Promise<void> {
    const known = localStorage.getItem(DEVICE_NOTE + userId);
    if (!known) return;
    await Promise.all([
        IndexedDbMlsStore.destroy(known),
        IndexedDbHistoryKeyStore.destroy(known),
        SealedSearchIndex.destroy(known)
    ]);
    localStorage.removeItem(DEVICE_NOTE + userId);
}

/** Every account signed out of this browser: delete every MLS device, its kept history keys and its search index. */
export async function forgetEveryBrowserDevice(
    factory: IDBFactory = globalThis.indexedDB
): Promise<void> {
    const databases = await factory.databases();
    await Promise.all(
        databases.flatMap(({ name }) =>
            name &&
            (name.startsWith("polaris-mls/") ||
                name.startsWith("polaris-mls-history/") ||
                name.startsWith("polaris-mls-search/"))
                ? [
                      new Promise<void>((resolve, reject) => {
                          const request = factory.deleteDatabase(name);
                          request.onsuccess = () => resolve();
                          request.onerror = () => reject(request.error);
                      })
                  ]
                : []
        )
    );
    for (let index = localStorage.length - 1; index >= 0; index -= 1) {
        const key = localStorage.key(index);
        if (key?.startsWith(DEVICE_NOTE)) localStorage.removeItem(key);
    }
}
