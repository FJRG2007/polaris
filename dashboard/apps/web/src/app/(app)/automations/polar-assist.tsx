"use client";

/**
 * "Build with Polar" where an automation or a node is added (`PolarAssist`):
 * the person says what they want in words, and Polar builds it with the
 * automations tools. "Ask Polar about this automation" on an existing one's
 * editor (`PolarAutomationMenu`) sends a ready-made improve-or-fix request
 * instead of free text.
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
import {
    AppLogo,
    Button,
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuTrigger,
    Textarea
} from "@polaris/ui";
import { usePolarReach } from "@/components/polar/polar-reach";
import { usePolarContext, type ExtraContext } from "@/components/polar/polar-state";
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
function assistContext(target: AssistTarget): ExtraContext | null {
    if (target.kind === "create")
        return target.orgId
            ? { selection: [`create in organization ${target.orgId}`] }
            : { selection: ["create in the personal space"] };
    return {
        record: { kind: "automation", id: target.automationId },
        selection: target.edge
            ? [`insert on connection ${target.edge.from} (${target.edge.port}) -> ${target.edge.to}`]
            : undefined
    };
}

export function PolarAssist({
    target,
    onSent,
    disabled = false
}: {
    target: AssistTarget;
    /** The dialog it sits in closes, so the panel is in view. */
    onSent?: () => void;
    disabled?: boolean;
}) {
    const t = useTranslations("automations");
    const polar = usePolarReach();
    const router = useRouter();
    const prepare = useContext(PrepareContext);
    const [open, setOpen] = useState(false);
    const [words, setWords] = useState("");
    const [sending, setSending] = useState(false);
    const fieldId = useId();
    usePolarContext(open ? assistContext(target) : null);
    if (!polar?.allowed) return null;

    const typed = words.trim();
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
            polar.ask("", draft(), true);
            setWords("");
            setOpen(false);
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
            <label htmlFor={fieldId} className="text-sm font-medium">
                {target.kind === "create"
                    ? t("polarAssist.labelCreate")
                    : t("polarAssist.labelNodes")}
            </label>
            <Textarea
                id={fieldId}
                autoFocus
                rows={3}
                maxLength={ASSIST_WORDS_MAX}
                value={words}
                placeholder={
                    target.kind === "create"
                        ? t("polarAssist.placeholderCreate")
                        : t("polarAssist.placeholderNodes")
                }
                onChange={(event) => setWords(event.target.value)}
                onKeyDown={(event) => {
                    if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
                        event.preventDefault();
                        void send();
                    }
                }}
            />
            <p className="text-xs text-muted-foreground">{t("polarAssist.hint")}</p>
            <div className="flex flex-wrap justify-end gap-2">
                <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>
                    {t("polarAssist.cancel")}
                </Button>
                <Button
                    type="submit"
                    size="sm"
                    disabled={!typed || sending || disabled}
                    aria-busy={sending}
                >
                    {t("polarAssist.send")}
                </Button>
            </div>
        </form>
    );
}

/**
 * Polar on an automation that already exists: improve it, or find and fix what
 * went wrong with it. The editor's pending changes are saved first
 * (`AssistPrepare`), so Polar reads what is on screen. Nothing shows where the
 * person cannot use Polar.
 */
export function PolarAutomationMenu({
    disabled = false
}: {
    /** Which automation travels as the editor's page context (`usePolarContext`). */
    automationId: string;
    disabled?: boolean;
}) {
    const t = useTranslations("automations");
    const polar = usePolarReach();
    const prepare = useContext(PrepareContext);
    const [sending, setSending] = useState(false);
    if (!polar?.allowed) return null;

    const ask = async (draft: string) => {
        if (sending) return;
        setSending(true);
        try {
            if (!(await prepare())) return;
            polar.ask("", draft, true);
        } finally {
            setSending(false);
        }
    };

    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={t("polarAssist.menu")}
                    title={t("polarAssist.menu")}
                    disabled={disabled || sending}
                    data-polar-assist
                >
                    <AppLogo appId="polar" size={18} />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
                <DropdownMenuItem
                    onSelect={() => void ask(t("polarAssist.draftImprove"))}
                >
                    {t("polarAssist.improve")}
                </DropdownMenuItem>
                <DropdownMenuItem
                    onSelect={() => void ask(t("polarAssist.draftFix"))}
                >
                    {t("polarAssist.fix")}
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
