"use client";

import { Button } from "@polaris/ui";
import { useState, useTransition } from "react";
import { rerunFailedAction } from "./actions";
import { Check, Loader2, RotateCcw } from "lucide-react";
import { useTranslations } from "@/components/i18n/i18n-provider";

export function RerunButton({ jobId }: { jobId: string }) {
    const t = useTranslations("runnerBackends");
    const [pending, startTransition] = useTransition();
    const [asked, setAsked] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const label = asked ? t("rerun.asked") : t("rerun.label");

    function rerun() {
        setError(null);
        startTransition(async () => {
            const result = await rerunFailedAction(jobId).catch(() => ({ error: t("rerun.github") }));
            if (result.error) setError(result.error);
            else setAsked(true);
        });
    }

    return (
        <>
            <Button
                size="icon"
                variant="ghost"
                aria-label={label}
                title={label}
                disabled={pending || asked}
                onClick={rerun}
            >
                {pending ? (
                    <Loader2 className="size-4 animate-spin" />
                ) : asked ? (
                    <Check className="size-4" />
                ) : (
                    <RotateCcw className="size-4" />
                )}
            </Button>
            {error ? (
                <span role="alert" className="block text-danger">
                    {error}
                </span>
            ) : null}
        </>
    );
}
