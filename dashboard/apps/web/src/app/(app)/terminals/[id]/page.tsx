/**
 * One terminal (/terminals/<id>): its panes, live, filling the page. An
 * offline terminal still opens - the viewer waits for it to connect.
 */

import { z } from "zod";
import { notFound } from "next/navigation";
import { TerminalViewer } from "../terminal-viewer";
import { requirePermission } from "@/lib/session";
import { terminalFor } from "@/lib/terminal/instances";
import { getTranslations } from "@/lib/i18n/request";

export const dynamic = "force-dynamic";

export default async function TerminalPage({ params }: { params: Promise<{ id: string }> }) {
    const user = await requirePermission("terminal.control");
    const id = z.string().uuid().safeParse((await params).id);
    const terminal = id.success ? await terminalFor(user.id, id.data) : null;
    if (!terminal) notFound();
    const t = await getTranslations("account");
    return (
        <TerminalViewer
            key={terminal.id}
            terminalId={terminal.id}
            name={terminal.name ?? t("terminals.list.unnamed")}
            access={terminal.access}
        />
    );
}
