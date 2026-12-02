/**
 * One section of Polar's settings page: its heading, a line on what it is,
 * an action beside them (a switch, a button) and what it holds. Shared by the
 * sections drawn in different files so they keep one look.
 */

import type { ReactNode } from "react";

export function Section({
    title,
    description,
    action,
    children
}: {
    title: string;
    description?: string;
    action?: ReactNode;
    children: ReactNode;
}) {
    return (
        <section className="flex flex-col gap-2">
            <div className="flex min-w-0 items-start gap-3">
                <div className="min-w-0 flex-1">
                    <h2 className="text-sm font-medium text-foreground">{title}</h2>
                    {description ? (
                        <p className="text-xs text-muted-foreground">{description}</p>
                    ) : null}
                </div>
                {action}
            </div>
            {children}
        </section>
    );
}
