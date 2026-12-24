"use client";

/**
 * One onboarding step's live check. DNS and the certificate are polled in the
 * background until they hold, so the page moves on by itself the moment the record
 * resolves; the origin is tested on demand. Every verdict is a code the server stored,
 * worded here, so a screen never shows a raw error.
 */

import { Button } from "@polaris/ui";
import { useRouter } from "next/navigation";
import { checkSiteAction } from "./actions";
import { CheckCircle2, CircleDashed } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "@/components/i18n/i18n-provider";
import type { NamespaceTranslator } from "@/lib/i18n/types";
import { decodeDetail, type SiteStep } from "@/lib/firewall/protected-site";

/** Slow enough for a resolver to move, quick enough that "it worked" is seen. */
const POLL_MS = 6000;

export function StepPanel({
    siteId,
    step,
    done,
    detail,
    nextHref,
    poll
}: {
    siteId: string;
    step: Exclude<SiteStep, "method" | "connector" | "live">;
    done: boolean;
    detail: string | null;
    nextHref: string;
    /** Check by itself while not done. The origin is a test the person runs. */
    poll: boolean;
}) {
    const t = useTranslations("firewall");
    const router = useRouter();
    const [state, setState] = useState({ done, detail });
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const alive = useRef(true);
    useEffect(() => {
        alive.current = true;
        return () => {
            alive.current = false;
        };
    }, []);

    const run = useCallback(async (): Promise<void> => {
        setBusy(true);
        const result = await checkSiteAction({ id: siteId, step });
        if (!alive.current) return;
        setBusy(false);
        if (!result.ok) return setError(result.error);
        setError(null);
        setState({ done: result.check.done, detail: result.check.detail });
        // The pages after this one read the new facts.
        if (result.check.done) router.refresh();
    }, [router, siteId, step]);

    useEffect(() => {
        if (!poll || state.done) return;
        const timer = setInterval(() => void run(), POLL_MS);
        return () => clearInterval(timer);
    }, [poll, run, state.done]);

    const found = decodeDetail(state.detail);
    const words = state.done
        ? step === "dns"
          ? t("sites.dns.found")
          : step === "certificate"
            ? t("sites.certificate.ok")
            : t("sites.origin.ok")
        : step === "dns"
          ? dnsWords(t, state.detail)
          : step === "certificate"
            ? t(`sites.certificate.${certKey(found?.reason ?? state.detail)}`)
            : originWords(t, state.detail);

    return (
        <div className="flex flex-col gap-3">
            <p
                role="status"
                aria-live="polite"
                className="flex min-w-0 items-start gap-2 text-sm"
            >
                {state.done ? (
                    <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden="true" />
                ) : (
                    <CircleDashed className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                )}
                <span className="min-w-0 break-words">{words}</span>
            </p>
            {error ? (
                <p role="alert" className="text-sm text-danger">
                    {error}
                </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-2">
                <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    disabled={busy}
                    onClick={() => void run()}
                >
                    {busy
                        ? t(step === "origin" ? "sites.origin.testing" : `sites.${step}.checking`)
                        : t(step === "origin" ? "sites.origin.test" : `sites.${step}.check`)}
                </Button>
                {state.done ? (
                    <Button type="button" size="sm" onClick={() => router.push(nextHref)}>
                        {t(`sites.${step}.next`)}
                    </Button>
                ) : null}
            </div>
        </div>
    );
}

type Words = NamespaceTranslator<"firewall">;

function dnsWords(t: Words, detail: string | null): string {
    const found = decodeDetail(detail);
    if (!found) return t("sites.dns.waiting");
    if (found.reason === "noAddress") return t("sites.dns.noAddress");
    if (found.reason === "elsewhere") return t("sites.dns.elsewhere", { found: found.found.join(", ") });
    if (found.reason === "partial") return t("sites.dns.partial", { found: found.found.join(", ") });
    return t("sites.dns.none");
}

function certKey(reason: string | null): "waiting" | "unreachable" | "default" | "name" | "untrusted" {
    return reason === "unreachable" || reason === "default" || reason === "name" || reason === "untrusted"
        ? reason
        : "waiting";
}

function originWords(t: Words, detail: string | null): string {
    if (detail === null) return t("sites.origin.hint");
    if (detail.startsWith("status:")) return t("sites.origin.status", { code: detail.slice(7) });
    if (detail.startsWith("tunnel:")) return t("sites.origin.tunnel", { code: detail.slice(7) });
    if (detail === "private" || detail === "timeout" || detail === "tls") return t(`sites.origin.${detail}`);
    return t("sites.origin.unreachable");
}
