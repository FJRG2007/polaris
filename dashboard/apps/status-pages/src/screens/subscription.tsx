"use client";

/** What the link in a message opens: confirm, choose components, or stop. */

import { useState } from "react";
import { Button } from "@polaris/ui";
import { unwrap, useStatusT } from "./i18n";
import { ComponentChoice } from "./component-choice";
import type { SubscriptionView } from "../lib/subscriptions";
import { confirmSubscriptionAction, unsubscribeAction } from "../actions/public";

export function Subscription({
    token,
    view,
    back
}: {
    token: string;
    view: SubscriptionView;
    /** The status page's own path. */
    back: string;
}) {
    const t = useStatusT();
    const [selected, setSelected] = useState([...view.componentIds]);
    const [confirmed, setConfirmed] = useState(view.confirmed);
    const [gone, setGone] = useState(false);
    const [busy, setBusy] = useState(false);
    const [note, setNote] = useState<{ ok: boolean; text: string } | null>(null);

    async function run(call: () => Promise<{ ok: boolean }>, then: () => void) {
        setBusy(true);
        setNote(null);
        try {
            await unwrap(call, t("errors.generic"));
            then();
        } catch (caught) {
            setNote({ ok: false, text: (caught as Error).message });
        }
        setBusy(false);
    }

    return (
        <div className="mx-auto flex w-full max-w-xl flex-col gap-4 px-4 py-8 sm:px-6">
            <h1 className="break-words text-xl font-semibold">{view.page}</h1>
            <p className="break-all text-sm text-muted-foreground">{view.destination}</p>
            {gone ? (
                <p role="status" className="text-sm">
                    {t("subscribe.stopped")}
                </p>
            ) : (
                <>
                    <ComponentChoice
                        components={view.components}
                        selected={selected}
                        onChange={setSelected}
                    />
                    <div className="flex flex-wrap gap-2">
                        <Button
                            disabled={busy}
                            onClick={() =>
                                run(
                                    () =>
                                        confirmSubscriptionAction({
                                            token,
                                            componentIds: selected
                                        }),
                                    () => {
                                        setConfirmed(true);
                                        setNote({ ok: true, text: t("subscribe.saved") });
                                    }
                                )
                            }
                        >
                            {confirmed ? t("actions.save") : t("subscribe.confirm")}
                        </Button>
                        <Button
                            variant="outline"
                            disabled={busy}
                            onClick={() =>
                                run(
                                    () => unsubscribeAction({ token }),
                                    () => setGone(true)
                                )
                            }
                        >
                            {t("subscribe.unsubscribe")}
                        </Button>
                    </div>
                </>
            )}
            {note ? (
                <p
                    role="status"
                    className={note.ok ? "text-xs text-success" : "text-xs text-danger"}
                >
                    {note.text}
                </p>
            ) : null}
            <a href={back} className="text-xs text-muted-foreground hover:text-foreground">
                {t("subscribe.back")}
            </a>
        </div>
    );
}
