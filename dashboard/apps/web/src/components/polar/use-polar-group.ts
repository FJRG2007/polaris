"use client";

/**
 * Who else is in a chat started with a custom agent. Before the first message
 * the chat is not stored, so what is picked is held here and sent with it; after
 * that each change is written to the chat.
 */

import { useEffect, useState } from "react";
import type { GroupAgent } from "@/lib/polar/agents/group";

interface Held {
    url: string;
    members: GroupAgent[];
    choices: GroupAgent[];
}

const NONE: GroupAgent[] = [];

export interface PolarGroup {
    members: GroupAgent[];
    /** The agents that could join. */
    choices: GroupAgent[];
    toggle: (choice: GroupAgent) => Promise<void>;
}

export function usePolarGroup(
    leadId: string | null,
    threadId: string,
    /** The chat has messages, so it exists to be written to. */
    stored: boolean
): PolarGroup {
    const url = leadId
        ? `/api/polar/threads/${encodeURIComponent(threadId)}/members?lead=${encodeURIComponent(leadId)}`
        : "";
    const [held, setHeld] = useState<Held>({ url: "", members: [], choices: [] });
    const [turn, setTurn] = useState(0);
    useEffect(() => {
        if (!url) return;
        let current = true;
        void fetch(url)
            .then((response) => (response.ok ? response.json() : null))
            .then((data) => current && data && setHeld({ url, ...data }))
            .catch(() => undefined);
        return () => {
            current = false;
        };
    }, [url, turn]);
    // Another chat's agents are never shown on, or sent with, this one.
    const here = url !== "" && held.url === url;
    const members = here ? held.members : NONE;

    const toggle = async (choice: GroupAgent) => {
        if (!here) return;
        const next = members.some((member) => member.id === choice.id)
            ? members.filter((member) => member.id !== choice.id)
            : [...members, choice];
        setHeld({ ...held, members: next });
        if (!stored) return;
        const ok = await fetch(url, {
            method: "PUT",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ members: next.map((member) => member.id) })
        }).then(
            (response) => response.ok,
            () => false
        );
        // What was not kept is read again, so the menu says what is true.
        if (!ok) setTurn((value) => value + 1);
    };

    return { members, choices: here ? held.choices : NONE, toggle };
}
