/**
 * The error an auth endpoint answers with, and the codes the browser and
 * Polaris's own screens already read.
 *
 * An error carries a status (a name such as `BAD_REQUEST`, or a bare number),
 * an optional JSON body - `{ message, code }` for every error Polaris raises -
 * and headers. Its response is that body as JSON, the status, and the status
 * as written (the name, or the number as text) for the status text. A `cause`
 * travels on the body for logging but is never serialized.
 */

export const STATUS_CODES = {
    OK: 200,
    CREATED: 201,
    ACCEPTED: 202,
    NO_CONTENT: 204,
    MULTIPLE_CHOICES: 300,
    MOVED_PERMANENTLY: 301,
    FOUND: 302,
    SEE_OTHER: 303,
    NOT_MODIFIED: 304,
    TEMPORARY_REDIRECT: 307,
    BAD_REQUEST: 400,
    UNAUTHORIZED: 401,
    PAYMENT_REQUIRED: 402,
    FORBIDDEN: 403,
    NOT_FOUND: 404,
    METHOD_NOT_ALLOWED: 405,
    NOT_ACCEPTABLE: 406,
    PROXY_AUTHENTICATION_REQUIRED: 407,
    REQUEST_TIMEOUT: 408,
    CONFLICT: 409,
    GONE: 410,
    LENGTH_REQUIRED: 411,
    PRECONDITION_FAILED: 412,
    PAYLOAD_TOO_LARGE: 413,
    URI_TOO_LONG: 414,
    UNSUPPORTED_MEDIA_TYPE: 415,
    RANGE_NOT_SATISFIABLE: 416,
    EXPECTATION_FAILED: 417,
    "I'M_A_TEAPOT": 418,
    MISDIRECTED_REQUEST: 421,
    UNPROCESSABLE_ENTITY: 422,
    LOCKED: 423,
    FAILED_DEPENDENCY: 424,
    TOO_EARLY: 425,
    UPGRADE_REQUIRED: 426,
    PRECONDITION_REQUIRED: 428,
    TOO_MANY_REQUESTS: 429,
    REQUEST_HEADER_FIELDS_TOO_LARGE: 431,
    UNAVAILABLE_FOR_LEGAL_REASONS: 451,
    INTERNAL_SERVER_ERROR: 500,
    NOT_IMPLEMENTED: 501,
    BAD_GATEWAY: 502,
    SERVICE_UNAVAILABLE: 503,
    GATEWAY_TIMEOUT: 504,
    HTTP_VERSION_NOT_SUPPORTED: 505,
    VARIANT_ALSO_NEGOTIATES: 506,
    INSUFFICIENT_STORAGE: 507,
    LOOP_DETECTED: 508,
    NOT_EXTENDED: 510,
    NETWORK_AUTHENTICATION_REQUIRED: 511
} as const;

export type StatusName = keyof typeof STATUS_CODES;

export interface ErrorCode {
    readonly code: string;
    readonly message: string;
}

export interface ErrorBody {
    message?: string;
    code?: string;
    [key: string]: unknown;
}

export class AuthError extends Error {
    readonly status: StatusName | number;
    readonly statusCode: number;
    readonly body: ErrorBody | undefined;
    readonly headers: Headers;

    constructor(status: StatusName | number, body?: ErrorBody, headers?: HeadersInit) {
        super(body?.message, body && "cause" in body ? { cause: body.cause } : undefined);
        this.name = "AuthError";
        this.status = status;
        this.statusCode = typeof status === "number" ? status : STATUS_CODES[status];
        this.headers = headers instanceof Headers ? headers : new Headers(headers);
        if (body && "cause" in body) {
            const { cause, ...visible } = body;
            this.body = Object.defineProperty(visible, "cause", {
                value: cause,
                writable: true,
                configurable: true
            });
        } else this.body = body;
    }

    /** The error for a known code: body `{ message, code }`, cause kept off the wire. */
    static of(status: StatusName | number, error: ErrorCode, cause?: unknown): AuthError {
        const body: ErrorBody = { message: error.message, code: error.code };
        if (cause !== undefined) body.cause = cause;
        return new AuthError(status, body);
    }
}

export function isAuthError(value: unknown): value is AuthError {
    return value instanceof AuthError;
}

function codes<const T extends Record<string, string>>(table: T): { [K in keyof T]: ErrorCode } {
    return Object.fromEntries(
        Object.entries(table).map(([code, message]) => [code, { code, message }])
    ) as { [K in keyof T]: ErrorCode };
}

/** Codes the runtime raises itself; endpoint codes join in later phases. */
export const ERROR_CODES = codes({
    FAILED_TO_GET_SESSION: "Failed to get session",
    CROSS_SITE_NAVIGATION_LOGIN_BLOCKED:
        "Cross-site navigation login blocked. This request appears to be a CSRF attack.",
    INVALID_ORIGIN: "Invalid origin",
    INVALID_CALLBACK_URL: "Invalid callbackURL",
    INVALID_REDIRECT_URL: "Invalid redirectURL",
    INVALID_ERROR_CALLBACK_URL: "Invalid errorCallbackURL",
    INVALID_NEW_USER_CALLBACK_URL: "Invalid newUserCallbackURL",
    MISSING_OR_NULL_ORIGIN: "Missing or null Origin"
});
