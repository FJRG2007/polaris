/**
 * One titled block of a credential's page - an API key's, a connected
 * assistant's. The sections are what a page buys over a dialog: each decision
 * gets a heading and a sentence saying what it is for.
 */

import type { ReactNode } from "react";
import { Card, CardBody, settingType } from "@polaris/ui";

export function FormSection({
    title,
    hint,
    children
}: {
    title: string;
    hint: string;
    children: ReactNode;
}) {
    return (
        <Card>
            <CardBody className="flex flex-col gap-3">
                <div>
                    <h2 className="text-sm font-medium">{title}</h2>
                    <p className={settingType.hint}>{hint}</p>
                </div>
                {children}
            </CardBody>
        </Card>
    );
}
