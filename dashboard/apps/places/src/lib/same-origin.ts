/** The same check an action makes before it runs, for a route that does what one would. */
export function sameOrigin(request: Request): boolean {
    const origin = request.headers.get("origin");
    if (!origin) return false;
    const where = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
    try {
        return new URL(origin).host === where;
    } catch {
        return false;
    }
}
