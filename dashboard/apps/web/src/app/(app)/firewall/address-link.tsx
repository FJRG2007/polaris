"use client";

import { useTranslations } from "@/components/i18n/i18n-provider";

/**
 * An address, wherever one is shown. It opens what that address did rather than
 * sitting there as text to be copied into a search somewhere else - the next question
 * after seeing an address on this page is always "what did it do", and this is the
 * only screen that can answer it.
 */
export function AddressLink({
    ip,
    callerIp,
    onInspect
}: {
    ip: string;
    /** The address the page is being read over. Marked, because a home connection
     *  puts everyone behind one address and a finding about it is usually the
     *  operator looking at their own traffic. */
    callerIp?: string | null;
    onInspect: (ip: string) => void;
}) {
    const t = useTranslations("firewall");
    const mine = callerIp !== null && callerIp !== undefined && callerIp === ip;
    return (
        <span className="inline-flex items-baseline gap-1.5">
            <button
                type="button"
                onClick={() => onInspect(ip)}
                title={t("panels.whatDoing", { ip })}
                className="rounded font-mono underline-offset-2 hover:text-foreground hover:underline "
            >
                {ip}
            </button>
            {mine ? (
                <span
                    className="shrink-0 rounded bg-muted px-1 py-0.5 text-[0.625rem] font-medium uppercase tracking-wide text-muted-foreground"
                    title={t("panels.youHint")}
                >
                    {t("panels.you")}
                </span>
            ) : null}
        </span>
    );
}
