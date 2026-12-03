/**
 * The Domains screens, which moved from Management into Network. They still
 * read their words from the `admin` namespace, so it is handed down here the way
 * Management's own layout hands it to the screens left under /admin.
 *
 * The permission is not here: every screen under this asks for an administrator
 * itself.
 */

import type { ReactNode } from "react";
import { Messages } from "@/components/i18n/messages";
import { PlainNames } from "@/components/person-name";

export default function DomainsLayout({ children }: { children: ReactNode }) {
    return (
        <Messages namespaces={["admin", "badges", "validation"]}>
            <PlainNames>{children}</PlainNames>
        </Messages>
    );
}
