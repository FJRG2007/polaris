/**
 * A transfer that cannot go ahead. The `code` is a key under `transfer.errors`,
 * so the sentence is the reader's language; the optional `value` fills it in.
 */

export type TransferErrorCode =
    | "notFound"
    | "notAllowedSource"
    | "notAllowedDestination"
    | "sameOwner"
    | "personNotFound"
    | "nameTaken"
    | "addressTaken"
    | "expired"
    | "notYours"
    | "busy"
    | "unsupported"
    | "tooMany";

export class TransferError extends Error {
    constructor(
        readonly code: TransferErrorCode,
        readonly value: string | null = null
    ) {
        super(code);
        this.name = "TransferError";
    }
}
