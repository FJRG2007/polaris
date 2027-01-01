/** An email that arrived for an application, as lists, webhooks and the API say it. */

import type { MailAppReceived } from "@polaris/db";

export interface ReceivedView {
    readonly id: string;
    /** The project's address it arrived at. */
    readonly address: string;
    readonly from: { readonly address: string; readonly name: string };
    readonly subject: string;
    readonly size: number;
    readonly attachments: boolean;
    readonly spam: boolean;
    readonly receivedAt: string;
}

export function receivedView(row: MailAppReceived): ReceivedView {
    return {
        id: row.id,
        address: row.toAddress,
        from: { address: row.fromAddress, name: row.fromName },
        subject: row.subject,
        size: row.size,
        attachments: row.attachments,
        spam: row.spam,
        receivedAt: row.receivedAt.toISOString()
    };
}
