"use client";

/**
 * The card an error boundary shows while Polaris restarts under the page
 * (`lib/use-restart-recovery.ts`): what is happening, and that the page comes
 * back by itself. Takes its words from the boundary, since the global one has
 * no translation provider around it.
 */

import { Card, CardBody } from "@polaris/ui";
import { Loader2 } from "lucide-react";

export function RestartNotice({
    title,
    body,
    className
}: {
    title: string;
    body: string;
    className?: string;
}) {
    return (
        <Card className={className}>
            <CardBody className="flex items-start gap-3" role="status" aria-live="polite">
                <Loader2
                    className="mt-0.5 size-5 shrink-0 animate-spin text-muted-foreground"
                    aria-hidden
                />
                <div className="flex min-w-0 flex-col gap-1">
                    <h1 className="text-sm font-medium">{title}</h1>
                    <p className="text-sm text-muted-foreground">{body}</p>
                </div>
            </CardBody>
        </Card>
    );
}
