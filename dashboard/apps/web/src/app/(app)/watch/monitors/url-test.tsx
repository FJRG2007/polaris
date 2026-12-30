"use client";

/**
 * Whether what is being typed answers, asked of the server a moment after the
 * typing stops. It never holds the Save button: an address that is down today
 * is a perfectly good thing to watch.
 */

import { Loader2 } from "lucide-react";
import { testMonitorAction } from "./actions";
import { useEffect, useState } from "react";
import { checkInput } from "@/lib/monitors/schemas";
import type { ProbeAnswer } from "@/lib/monitors/views";
import { useTranslations } from "@/components/i18n/i18n-provider";

export const TEST_DEBOUNCE_MS = 600;

type State =
    | { readonly kind: "idle" }
    | { readonly kind: "testing" }
    | { readonly kind: "done"; readonly test: ProbeAnswer }
    | { readonly kind: "failed"; readonly message: string };

/** The fields that change what is dialed; a new name or tag tests nothing again. */
function dialed(payload: Record<string, unknown>): string {
    const {
        name: _name,
        tags: _tags,
        enabled: _enabled,
        intervalSec: _interval,
        failAfter: _failAfter,
        certWarnDays: _cert,
        maintenanceStartsAt: _from,
        maintenanceEndsAt: _to,
        componentId: _component,
        ...rest
    } = payload;
    return JSON.stringify(rest);
}

export function UrlTest({ payload }: { payload: Record<string, unknown> }) {
    const t = useTranslations("watch");
    const [state, setState] = useState<State>({ kind: "idle" });
    const key = checkInput.safeParse(payload).success ? dialed(payload) : null;

    useEffect(() => {
        if (key === null) {
            setState({ kind: "idle" });
            return;
        }
        // An answer for what was typed before is dropped.
        let current = true;
        setState({ kind: "testing" });
        const timer = setTimeout(() => {
            testMonitorAction(JSON.parse(key))
                .then((answer) => {
                    if (!current) return;
                    setState(
                        "error" in answer
                            ? { kind: "failed", message: answer.error }
                            : { kind: "done", test: answer.test }
                    );
                })
                .catch(() => {
                    if (current) {
                        setState({ kind: "failed", message: t("monitors.errors.generic") });
                    }
                });
        }, TEST_DEBOUNCE_MS);
        return () => {
            current = false;
            clearTimeout(timer);
        };
    }, [key, t]);

    if (state.kind === "idle") return null;
    return (
        <div
            role="status"
            className="min-w-0 rounded-md border border-border bg-card px-3 py-2 text-xs"
        >
            {state.kind === "testing" ? (
                <p className="flex items-center gap-2 text-muted-foreground">
                    <Loader2 className="size-3.5 animate-spin" aria-hidden />
                    {t("monitors.test.testing")}
                </p>
            ) : state.kind === "failed" ? (
                <p className="text-muted-foreground">{state.message}</p>
            ) : (
                <>
                    <p className={state.test.ok ? "text-success" : "text-danger"}>
                        {[
                            state.test.ok
                                ? t("monitors.test.answers")
                                : t(
                                      `monitors.checkError.${(state.test.error ?? "network") as "network"}`
                                  ),
                            state.test.status === null
                                ? null
                                : t("monitors.test.status", {
                                      status: state.test.status.toString()
                                  }),
                            state.test.latencyMs === null ? null : `${state.test.latencyMs} ms`
                        ]
                            .filter(Boolean)
                            .join(" - ")}
                    </p>
                    {state.test.redirectedTo ? (
                        <p className="break-all text-muted-foreground">
                            {t("monitors.test.redirects", { url: state.test.redirectedTo })}
                        </p>
                    ) : null}
                    {state.test.ok ? null : (
                        <p className="text-muted-foreground">{t("monitors.test.saveAnyway")}</p>
                    )}
                </>
            )}
        </div>
    );
}
