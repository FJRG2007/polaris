"use client";

import { Skeleton } from "@polaris/ui";
import type { ComponentProps } from "react";
import { SeatChatView } from "./seat-chat-view";
import { ClientMessages } from "@/components/i18n/client-namespaces";

export type { SeatLine } from "./seat-chat-view";

/** The seats' chat: `seat-chat-view.tsx` with its words, which `/play` hands down
 *  for somebody with no account to ask with. */
export function SeatChat(props: ComponentProps<typeof SeatChatView>) {
    return (
        <ClientMessages
            namespaces={["chat"]}
            fallback={<Skeleton aria-busy="true" className="h-full w-full" />}
        >
            <SeatChatView {...props} />
        </ClientMessages>
    );
}
