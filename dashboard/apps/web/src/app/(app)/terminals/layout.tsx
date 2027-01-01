/**
 * Terminals (/terminals): the app's gate, and the `account` words its screens
 * are written in.
 */

import type { ReactNode } from "react";
import { requirePermission } from "@/lib/session";
import { Messages } from "@/components/i18n/messages";

export default async function TerminalsLayout({ children }: { children: ReactNode }) {
    await requirePermission("terminal.control");
    return <Messages namespaces={["account"]}>{children}</Messages>;
}
