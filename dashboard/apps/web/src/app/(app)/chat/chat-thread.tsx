"use client";

import { Skeleton } from "@polaris/ui";
import type { ComponentProps } from "react";
import { ChatThreadView } from "./chat-thread-view";
import { ClientMessages } from "@/components/i18n/client-namespaces";

/** One conversation of Chat on another screen: `chat-thread-view.tsx` with its words. */
export function ChatThread(props: ComponentProps<typeof ChatThreadView>) {
    return (
        <ClientMessages
            namespaces={["chat", "driveViewer", "badges", "accountSecurity"]}
            fallback={<Skeleton aria-busy="true" className="h-full w-full" />}
        >
            <ChatThreadView {...props} />
        </ClientMessages>
    );
}
