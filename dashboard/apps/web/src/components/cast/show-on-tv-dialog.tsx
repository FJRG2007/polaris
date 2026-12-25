"use client";

/**
 * "Show on TV" as a dialog: the same list and remote as "Play on ...", for
 * something no player is drawing, or a remote for a file just sent.
 */

import { Shown, type ShowOnTvProps } from "./show-on-tv-body";
import { ClientMessages } from "@/components/i18n/client-namespaces";

export function ShowOnTvDialog(props: ShowOnTvProps) {
    return (
        <ClientMessages namespaces={["cast"]} fallback={null}>
            <Shown {...props} />
        </ClientMessages>
    );
}
