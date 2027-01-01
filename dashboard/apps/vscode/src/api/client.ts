/** One signed-in instance's API. The key goes in a header and nowhere else. */

import type { z } from "zod";
import * as vscode from "vscode";
import { offlineError, PolarisError, responseError } from "./errors";

export interface RequestOptions {
    readonly body?: unknown;
    readonly headers?: Record<string, string>;
    readonly signal?: AbortSignal;
}

export class PolarisClient {
    constructor(
        readonly origin: string,
        private readonly token: string,
        private readonly onSignedOut: () => void = () => {}
    ) {}

    /** The response of a call that was accepted; anything else is thrown. */
    async request(method: string, path: string, options: RequestOptions = {}): Promise<Response> {
        const { body, headers, signal } = options;
        let response: Response;
        try {
            response = await fetch(`${this.origin}${path}`, {
                method,
                // A redirect could send the key somewhere else.
                redirect: "error",
                ...(signal ? { signal } : {}),
                headers: {
                    ...(this.token ? { authorization: `Bearer ${this.token}` } : {}),
                    ...(body === undefined ? {} : { "content-type": "application/json" }),
                    ...headers
                },
                ...(body === undefined ? {} : { body: JSON.stringify(body) })
            });
        } catch (caught) {
            if (signal?.aborted) throw caught;
            throw offlineError(this.origin);
        }
        if (response.ok) return response;
        const error = responseError(response.status, await response.text().catch(() => ""), response.headers);
        if (error.kind === "signedOut") this.onSignedOut();
        throw error;
    }

    /** A call answered with JSON of a known shape. */
    async json<S extends z.ZodTypeAny>(schema: S, method: string, path: string, options?: RequestOptions): Promise<z.infer<S>> {
        const response = await this.request(method, path, options);
        const parsed = schema.safeParse(await response.json().catch(() => null));
        if (!parsed.success)
            throw new PolarisError("server", vscode.l10n.t("Polaris answered in a way this version does not read. Update Polaris and the extension."));
        return parsed.data as z.infer<S>;
    }
}
