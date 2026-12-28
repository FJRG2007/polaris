"use client";

/** The administrator's choice of who may join by link or code, read once per page. */

import { useEffect, useState } from "react";
import type { GuestPolicy } from "../lib/guest-policy";
import { loadGuestPolicyAction } from "../actions/guest-policy";

let asked: Promise<GuestPolicy> | null = null;

/** Null until known. Only "host" leaves the choice to whoever opens a game. */
export function useGuestPolicy(): GuestPolicy | null {
    const [policy, setPolicy] = useState<GuestPolicy | null>(null);
    useEffect(() => {
        let live = true;
        asked ??= loadGuestPolicyAction()
            .then((answer) => answer.policy)
            .catch(() => {
                asked = null;
                return "host" as const;
            });
        void asked.then((value) => live && setPolicy(value));
        return () => {
            live = false;
        };
    }, []);
    return policy;
}
