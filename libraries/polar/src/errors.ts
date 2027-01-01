/** Every failure the client throws. None of them carries the API key. */

export interface PolarErrorDetails {
    status?: number;
    type?: string;
    code?: string;
    /** Seconds to wait before asking again, when the server said. */
    retryAfter?: number;
}

export class PolarError extends Error {
    readonly status: number | undefined;
    readonly type: string | undefined;
    readonly code: string | undefined;
    readonly retryAfter: number | undefined;

    constructor(message: string, details: PolarErrorDetails = {}) {
        super(message);
        this.name = new.target.name;
        this.status = details.status;
        this.type = details.type;
        this.code = details.code;
        this.retryAfter = details.retryAfter;
    }
}

/** The key is missing, invalid, revoked or expired. */
export class PolarAuthenticationError extends PolarError {}
/** The key or its owner may not do this. */
export class PolarPermissionError extends PolarError {}
/** No such model, route or record for this key. */
export class PolarNotFoundError extends PolarError {}
/** The request was refused as written. */
export class PolarInvalidRequestError extends PolarError {}
/** A rate, budget or credit limit was reached; see `retryAfter`. */
export class PolarLimitError extends PolarError {}
/** Polaris or the model provider could not answer. */
export class PolarUnavailableError extends PolarError {}
/** No answer within `timeoutMs`. */
export class PolarTimeoutError extends PolarError {}

/** The model's answer did not fit the schema. */
export class PolarSchemaError extends PolarError {
    constructor(
        message: string,
        /** What the model answered. */
        readonly text: string,
        readonly issues: readonly string[]
    ) {
        super(message, { type: "schema_error" });
    }
}

/** The error for a refusal, by the type the server named and else its status. */
export function errorFor(message: string, details: PolarErrorDetails): PolarError {
    const { status = 0, type } = details;
    if (type === "authentication_error" || status === 401) return new PolarAuthenticationError(message, details);
    if (type === "permission_error" || status === 403) return new PolarPermissionError(message, details);
    if (type === "not_found_error" || status === 404) return new PolarNotFoundError(message, details);
    if (type === "rate_limit_error" || type === "billing_error" || status === 429 || status === 402) {
        return new PolarLimitError(message, details);
    }
    if (type === "timeout_error" || status === 408 || status === 504) return new PolarTimeoutError(message, details);
    if (type === "overloaded_error" || type === "api_error" || status >= 500) {
        return new PolarUnavailableError(message, details);
    }
    return new PolarInvalidRequestError(message, details);
}
