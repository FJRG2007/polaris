"use client";

/**
 * The name somebody has to type to confirm a delete or a transfer, drawn the
 * one way everywhere: bold and between quotes, so where it starts and ends is
 * plain even when it has spaces ("Windows Demos").
 */

import { Fragment, type ReactNode } from "react";

export function ConfirmName({ name }: { name: ReactNode }) {
    return (
        <strong className="break-words font-semibold text-foreground">&quot;{name}&quot;</strong>
    );
}

/** Where the name goes in a translated sentence; a control character no translation holds. */
const SLOT = "\u0001";

/**
 * A translated sentence with its `{name}` drawn as `ConfirmName`: `say` is the
 * screen's own translation call, given a stand-in to put where the name goes.
 */
export function withConfirmName(say: (name: string) => string, name: string): ReactNode {
    const pieces = say(SLOT).split(SLOT);
    if (pieces.length < 2) return say(name);
    return pieces.map((piece, index) => (
        <Fragment key={index}>
            {index > 0 ? <ConfirmName name={name} /> : null}
            {piece}
        </Fragment>
    ));
}
