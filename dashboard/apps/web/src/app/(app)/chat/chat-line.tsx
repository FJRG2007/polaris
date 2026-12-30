"use client";

/** One line of a room written by seats rather than by accounts: a call's, a game's. */

import { cn } from "@polaris/ui";
import type { ReactNode } from "react";
import { Avatar } from "@/components/avatar";
import { PersonName } from "@/components/person-name";
import { MessageTime } from "@/components/message-time";
import { RichText } from "@/components/rich-text/rich-text";
import { PersonPressable } from "@/components/person-press";

export function ChatLine({
    person,
    presence,
    mine,
    guest,
    at,
    body,
    origin,
    children
}: {
    /** `id` is null for somebody without an account: no face is asked for. */
    person: { id: string | null; name: string };
    presence?: "online" | "offline";
    mine: boolean;
    guest?: boolean;
    at: string;
    body: string;
    origin: string;
    children?: ReactNode;
}) {
    return (
        <li className="flex gap-2">
            <PersonPressable person={person} className="flex shrink-0 self-start rounded-full">
                <Avatar decorated size={22} presence={presence} person={person} />
            </PersonPressable>
            <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-1.5">
                    <span className={cn("truncate text-xs font-medium", mine && "text-primary")}>
                        <PersonPressable person={person}>
                            <PersonName id={person.id} name={person.name} />
                        </PersonPressable>
                    </span>
                    {/* Said beside the name, because who is from outside decides
                    how somebody answers them. */}
                    {guest && (
                        <span className="shrink-0 text-[0.625rem] text-muted-foreground">
                            guest
                        </span>
                    )}
                    {/* The clock reading the room will refer to afterwards, rather
                    than how long ago it was. */}
                    <MessageTime
                        iso={at}
                        className="shrink-0 text-[0.625rem] text-foreground-subtle"
                    />
                </span>
                {body && (
                    <div className="break-words text-sm">
                        <RichText value={body} origin={origin} />
                    </div>
                )}
                {children}
            </span>
        </li>
    );
}
