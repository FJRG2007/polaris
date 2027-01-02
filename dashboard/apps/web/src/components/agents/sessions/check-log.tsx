"use client";

/**
 * What a failed check printed, read when somebody asks for it and shown under
 * it, already at its end, where the error is.
 */

import { Button } from "@polaris/ui";
import { useRef, useState } from "react";
import { Loader2 } from "lucide-react";
import { runAction } from "@/lib/run-action";
import { CopyButton } from "@/components/copy-button";
import { TOUCH_TARGET } from "@/components/use-phone";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { sessionCheckLogAction } from "./actions";

export function CheckLog({
    sessionId,
    job,
    name
}: {
    sessionId: string;
    job: number;
    name: string;
}) {
    const t = useTranslations("agents");
    const [open, setOpen] = useState(false);
    const [busy, setBusy] = useState(false);
    const [log, setLog] = useState<string | null>(null);
    const [error, setError] = useState<string | null>(null);
    const placed = useRef(false);

    const toggle = async () => {
        if (open) return setOpen(false);
        placed.current = false;
        setOpen(true);
        if (log !== null || busy) return;
        setBusy(true);
        setError(null);
        const result = await runAction(() => sessionCheckLogAction({ sessionId, job }), setError);
        setBusy(false);
        if (result?.error) setError(result.error);
        else if (result?.log !== undefined) setLog(result.log);
    };

    return (
        <>
            <Button
                size="sm"
                variant="ghost"
                className={`shrink-0 ${TOUCH_TARGET}`}
                aria-expanded={open}
                aria-label={`${t(open ? "session.pr.log.hide" : "session.pr.log.show")}: ${name}`}
                onClick={() => void toggle()}
            >
                {busy ? <Loader2 className="size-4 shrink-0 animate-spin" /> : null}
                {t(open ? "session.pr.log.hide" : "session.pr.log.show")}
            </Button>
            {open && error ? (
                <p role="alert" className="w-full text-xs text-danger">
                    {error}
                </p>
            ) : null}
            {open && log !== null ? (
                <div className="relative w-full min-w-0">
                    <pre
                        ref={(node) => {
                            if (!node || placed.current) return;
                            placed.current = true;
                            node.scrollTop = node.scrollHeight;
                        }}
                        tabIndex={0}
                        aria-label={name}
                        className="max-h-60 overflow-auto overscroll-contain rounded-md bg-background p-2 pe-10 font-mono text-xs"
                    >
                        {log}
                    </pre>
                    <CopyButton value={log} label={name} className="absolute end-1 top-1" />
                </div>
            ) : null}
        </>
    );
}
