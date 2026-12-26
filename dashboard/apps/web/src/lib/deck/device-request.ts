/** Not a request another site made with the person's cookie. */
export function fromThisApp(request: Request): boolean {
    if (!(request.headers.get("content-type") ?? "").toLowerCase().startsWith("application/json")) return false;
    if (request.headers.get("sec-fetch-site") === "cross-site") return false;
    const origin = request.headers.get("origin");
    if (!origin) return true;
    const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
    try {
        return new URL(origin).host === host;
    } catch {
        return false;
    }
}
