"use client";

/**
 * "Build with Polar" where an automation or a node is added (`PolarAssist`):
 * the person says what they want in words, and Polar builds it with the
 * automations tools. An existing automation has `PolarHere` in its header.
 *
 * Nothing is built here. The words go to Polar's side panel with what it needs
 * to know - the automation, the connection a step goes on, the shelf - and are
 * sent at once, so the person watches Polar work and approves each change on
 * its card. The canvas refetches when a change lands (`tool-changes.ts`).
 *
 * Not drawn at all for an account Polar is not for, the way every other way
 * into Polar is, nor where there is no Polar (an app's own routes).
 */

import { useRouter } from "next/navigation";
import { AppLogo, Button } from "@polaris/ui";
import { usePolarReach, type PolarAbout } from "@/components/polar/polar-reach";
import { PolarPrompt } from "@/components/polar/polar-prompt";
import { openNextCreated } from "@/lib/polar/tool-changes";
import { useTranslations } from "@/components/i18n/i18n-provider";
import { createContext, useContext, useId, useState } from "react";

/** The most a request may say: the composer takes 2000 characters with the context. */
export const ASSIST_WORDS_MAX = 1500;

/** Where new steps go: on a connection of the canvas, or anywhere when none. */
export interface AssistEdge {
    readonly from: string;
    readonly port: string;
    readonly to: string;
}

export type AssistTarget =
    | { readonly kind: "create"; readonly orgId: string | null; readonly orgName?: string }
    | { readonly kind: "nodes"; readonly automationId: string; readonly edge: AssistEdge | null };

/**
 * Run before the words are sent: the editor saves unsaved changes, so Polar
 * reads and changes the draft the person sees. False stops the request.
 */
const PrepareContext = createContext<() => Promise<boolean>>(async () => true);
export const AssistPrepare = PrepareContext.Provider;

/** An edge key as the canvas writes it (`from:port>to`), as an assist edge. */
export function assistEdgeOf(key: string | null): AssistEdge | null {
    const match = key ? /^([\w-]+):([^>]+)>([\w-]+)$/.exec(key) : null;
    return match ? { from: match[1]!, port: match[2]!, to: match[3]! } : null;
}

/** What Polar is told, out of sight, about where the new steps go. */
function assistContext(target: AssistTarget): PolarAbout {
    if (target.kind === "create")
        return target.orgId
            ? { selection: [`create in organization ${target.orgId}`] }
            : { selection: ["create in the personal space"] };
    return {
        record: { kind: "automation", id: target.automationId },
        selection: target.edge
            ? [
                  `insert on connection ${target.edge.from} (${target.edge.port}) -> ${target.edge.to}`
              ]
            : undefined
    };
}

export function PolarAssist({
    target,
    onSent,
    expanded = false,
    disabled = false
}: {
    target: AssistTarget;
    /** The dialog it sits in closes, so the panel is in view. */
    onSent?: () => void;
    /** The field from the start, where building with Polar is the first choice. */
    expanded?: boolean;
    disabled?: boolean;
}) {
    const t = useTranslations("automations");
    const polar = usePolarReach();
    const router = useRouter();
    const prepare = useContext(PrepareContext);
    const [open, setOpen] = useState(expanded);
    const [words, setWords] = useState("");
    const [sending, setSending] = useState(false);
    const fieldId = useId();
    if (!polar?.allowed) return null;

    const typed = words.trim();
    const question = t(
        target.kind === "create" ? "polarAssist.labelCreate" : "polarAssist.labelNodes"
    );
    // The person's words are what the chat shows. Which automation, which
    // connection, which organization travel as the page's context, which the
    // model reads and the person never sees.
    const draft = (): string => {
        if (target.kind === "create") {
            const shelf = target.orgId
                ? t("polarAssist.shelfOrg", { name: target.orgName ?? "" })
                : t("polarAssist.shelfPersonal");
            // A request copied from an earlier one already opens with the line.
            const lead = t("polarAssist.draftCreate", { words: "", shelf }).trim();
            let asked = typed;
            while (asked.startsWith(lead)) asked = asked.slice(lead.length).trim();
            return t("polarAssist.draftCreate", { words: asked, shelf });
        }
        return t(target.edge ? "polarAssist.draftNodesAt" : "polarAssist.draftNodes", {
            words: typed
        });
    };

    const send = async () => {
        if (!typed || sending) return;
        setSending(true);
        try {
            if (!(await prepare())) return;
            if (target.kind === "create") openNextCreated((href) => router.push(href));
            polar.askAbout(assistContext(target), draft(), true);
            setWords("");
            setOpen(expanded);
            onSent?.();
        } finally {
            setSending(false);
        }
    };

    if (!open)
        return (
            <Button
                type="button"
                variant="outline"
                size="sm"
                className="w-full justify-start sm:w-auto"
                disabled={disabled}
                data-polar-assist
                onClick={() => setOpen(true)}
            >
                <AppLogo appId="polar" size={16} />
                {t("polarAssist.open")}
            </Button>
        );

    return (
        <form
            className="flex min-w-0 flex-col gap-2"
            data-polar-assist
            onSubmit={(event) => {
                event.preventDefault();
                void send();
            }}
        >
            <label htmlFor={fieldId} className="flex items-center gap-2 text-sm font-medium">
                <AppLogo appId="polar" size={16} />
                {question}
            </label>
            <PolarPrompt
                id={fieldId}
                autoFocus
                rows={2}
                value={words}
                label={question}
                sendLabel={t("polarAssist.send")}
                sending={sending}
                disabled={disabled}
                maxLength={ASSIST_WORDS_MAX}
                placeholder={
                    target.kind === "create"
                        ? t("polarAssist.placeholderCreate")
                        : t("polarAssist.placeholderNodes")
                }
                onChange={setWords}
            />
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-muted-foreground">{t("polarAssist.hint")}</p>
                {expanded ? null : (
                    <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>
                        {t("polarAssist.cancel")}
                    </Button>
                )}
            </div>
        </form>
    );
}
