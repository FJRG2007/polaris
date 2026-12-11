"use client";

/**
 * A space's moderation rules on a member's device (docs/chat-e2ee-moderation.md).
 *
 * A record is applied only once it checks: the payload is for this space, its
 * signer runs the space, and the signature verifies under the signer's account
 * key as the key log proves it (`key-log-client.ts`), so a server that wrote
 * or swapped a record itself is refused here. A record older than one this
 * device already applied is refused as well - turning rules off is a newer
 * record, never an older one served back.
 *
 * The last record that checked is kept in localStorage and shown at once on
 * the next open, then checked again in the background.
 */

import * as rules from "./space-moderation-rules";
import type { ServedPolicy } from "./space-moderation";
import * as keyLog from "@/lib/chat/e2ee/key-log-client";
import { toText } from "@/lib/chat/e2ee/base64url";
import { signWithAccountKey } from "@/lib/chat/e2ee/account-key-client";
import { setSpaceModerationAction, spaceModerationAction } from "@/app/(app)/chat/space-moderation-actions";
import { createContext, createElement, useContext, useEffect, useMemo, useState, type ReactNode } from "react";

/** `none`: the space has no rules. `unverified`: it has a record this device could not check, so applies nothing. */
export type ModerationState =
    | { readonly kind: "none" }
    | { readonly kind: "unverified" }
    | {
          readonly kind: "verified";
          readonly policy: rules.ModerationPolicy;
          readonly signerName: string | null;
      };

const NONE: ModerationState = { kind: "none" };
const PREFIX = "polaris:chat:space-moderation:";

interface Cached {
    readonly served: ServedPolicy;
    readonly version: number;
}

function readCache(key: string): Cached | null {
    try {
        const raw = window.localStorage.getItem(key);
        if (!raw) return null;
        const value = JSON.parse(raw) as Cached;
        return typeof value?.version === "number" && value.served ? value : null;
    } catch {
        return null;
    }
}

function writeCache(key: string, value: Cached): void {
    try {
        window.localStorage.setItem(key, JSON.stringify(value));
    } catch {
        // Private window or full storage: checked again next time instead.
    }
}

/** The policy a served record holds once it checks against the key log; null when it does not. */
export async function checkServed(
    viewerId: string,
    spaceId: string,
    channelId: string,
    served: ServedPolicy
): Promise<rules.ModerationPolicy | null> {
    const policy = rules.decodePolicy(served.payload);
    if (!policy || policy.spaceId !== spaceId || !served.signerRunsSpace) return null;
    const logged = await keyLog.askLog(viewerId, { op: "proofs", userIds: [served.signerId], channelId });
    if (logged.kind !== "verified") return null;
    const entry = logged.entries.find((e) => e.userId === served.signerId && e.akVersion === served.akVersion);
    if (!entry) return null;
    return (await rules.verifyPolicySignature(entry.signPublicKey, served.payload, served.signature)) ? policy : null;
}

/** The rules of one space as this device applies them. */
export function useSpaceModerationState(viewerId: string, spaceId: string | null, channelId: string): ModerationState {
    const cacheKey = spaceId ? `${PREFIX}${viewerId}:${spaceId}` : null;
    const [state, setState] = useState<ModerationState>(NONE);

    useEffect(() => {
        if (!spaceId || !cacheKey) return setState(NONE);
        let live = true;
        const cached = readCache(cacheKey);
        const cachedPolicy = cached ? rules.decodePolicy(cached.served.payload) : null;
        setState(cachedPolicy ? { kind: "verified", policy: cachedPolicy, signerName: cached!.served.signerName } : NONE);
        void (async () => {
            const answer = await spaceModerationAction(spaceId).catch(() => null);
            if (!live || !answer || answer.error) return;
            const served = answer.policy ?? null;
            if (!served) {
                // Never had rules, or the space was cleared: a device that held some keeps them.
                if (!cached) setState(NONE);
                return;
            }
            const servedVersion = rules.decodePolicy(served.payload)?.version ?? 0;
            if (cached && servedVersion < cached.version) return;
            if (cached && servedVersion === cached.version && served.signature === cached.served.signature && served.signerRunsSpace) return;
            const policy = await checkServed(viewerId, spaceId, channelId, served);
            if (!live) return;
            // A signer who no longer runs the space vouches for nothing, kept copy included;
            // anything else that fails (the log not answering) keeps the copy that checked.
            if (!policy) {
                const keep = cachedPolicy && served.signerRunsSpace;
                return setState(keep ? { kind: "verified", policy: cachedPolicy, signerName: cached!.served.signerName } : { kind: "unverified" });
            }
            writeCache(cacheKey, { served, version: policy.version });
            setState({ kind: "verified", policy, signerName: served.signerName });
        })();
        return () => {
            live = false;
        };
    }, [viewerId, spaceId, channelId, cacheKey]);

    return state;
}

const Context = createContext<ModerationState>(NONE);

/** Hands one conversation's rules to its message list and composer. */
export function SpaceModerationProvider({ value, children }: { value: ModerationState; children: ReactNode }) {
    return createElement(Context.Provider, { value }, children);
}

/** The rules of this conversation's space as this device holds them. */
export function useModerationContext(): ModerationState {
    return useContext(Context);
}

/** The rules in force here, or null. */
export function useSpaceModeration(): rules.ModerationPolicy | null {
    const state = useContext(Context);
    return state.kind === "verified" && state.policy.enabled ? state.policy : null;
}

/** The verdict on one message as this device opened it. */
export function useModerationVerdict(text: string, fileNames: readonly string[]): rules.Verdict | null {
    const policy = useSpaceModeration();
    const names = fileNames.join("\n");
    return useMemo(() => rules.checkMessage(policy, { text, fileNames: names ? names.split("\n") : [] }), [policy, text, names]);
}

/**
 * Sign a new record with this browser's account key and store it. `previous`
 * is the version the editor opened, so the record goes one past it.
 */
export async function publishSpaceModeration(
    spaceId: string,
    previous: number,
    enabled: boolean,
    list: readonly rules.ModerationRule[]
): Promise<{ error?: string; unsigned?: true }> {
    const payload = rules.encodePolicy({
        v: 1,
        spaceId,
        version: Math.max(previous, Date.now()) + 1,
        enabled,
        issuedAt: new Date().toISOString(),
        rules: [...list]
    });
    const signed = await signWithAccountKey(rules.signedBytes(payload));
    if (!signed) return { unsigned: true };
    return setSpaceModerationAction(spaceId, {
        payload,
        signature: toText(signed.signature),
        signerId: signed.userId,
        akVersion: signed.akVersion
    });
}

/** Read the record as served, for the editor; checked the same way as a member's. */
export async function loadSpaceModeration(spaceId: string): Promise<{ served: ServedPolicy | null; policy: rules.ModerationPolicy | null; error?: string }> {
    const answer = await spaceModerationAction(spaceId).catch(() => null);
    if (!answer) return { served: null, policy: null, error: "unavailable" };
    if (answer.error) return { served: null, policy: null, error: answer.error };
    const served = answer.policy ?? null;
    return { served, policy: served ? rules.decodePolicy(served.payload) : null };
}
