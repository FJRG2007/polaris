/**
 * Where the gateway answers: `https://api.<domain>/polar/v1`, or
 * `https://<domain>/api/polar/v1` on an instance with no API hostname. A server
 * from before those addresses answers under `/api/v1` only, which is the
 * `legacy` address tried once on a 404.
 */

export interface PolarAddress {
    base: string;
    legacy: string | null;
}

/** Any of the forms a person types, as the base every path is added to. */
export function resolveAddress(input: string): PolarAddress {
    let url: URL;
    try {
        url = new URL(input.trim());
    } catch {
        throw new TypeError("baseUrl must be a full http or https address.");
    }
    if (url.protocol !== "https:" && url.protocol !== "http:") {
        throw new TypeError("baseUrl must be an http or https address.");
    }
    if (url.username || url.password) throw new TypeError("baseUrl must not carry a user name or password.");
    let path = url.pathname.replace(/\/+$/, "");
    // An address that already names a version (or a URL token under one) is used as given.
    if (!/\/v1(\/t\/[^/]+)?$/.test(path)) {
        if (/\/polar$/.test(path)) path += "/v1";
        else if (/\/api$/.test(path)) path += "/polar/v1";
        else path += url.hostname.startsWith("api.") ? "/polar/v1" : "/api/polar/v1";
    }
    const modern = /^(.*?)(?:\/api)?\/polar\/v1(\/t\/[^/]+)?$/.exec(path);
    return {
        base: url.origin + path,
        legacy: modern ? `${url.origin}${modern[1] ?? ""}/api/v1${modern[2] ?? ""}` : null
    };
}

/** The address with any URL token hidden, for messages and logs. */
export function redactAddress(address: string): string {
    return address.replace(/\/t\/[^/?#]+/, "/t/***");
}
