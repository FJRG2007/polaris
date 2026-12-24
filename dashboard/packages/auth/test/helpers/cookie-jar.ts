/**
 * A browser's cookie store, reduced to what a flow test needs: Set-Cookie
 * lines applied in order (Max-Age=0 removes), and the Cookie header sent back.
 */

export class CookieJar {
    private readonly cookies = new Map<string, string>();

    apply(response: Response): void {
        for (const line of response.headers.getSetCookie()) {
            const [pair = "", ...attributes] = line.split(";");
            const equals = pair.indexOf("=");
            const name = pair.slice(0, equals).trim();
            const value = pair.slice(equals + 1).trim();
            const maxAge = attributes
                .map((attribute) => attribute.trim())
                .find((attribute) => attribute.toLowerCase().startsWith("max-age="));
            if (maxAge && Number(maxAge.slice(8)) <= 0) this.cookies.delete(name);
            else this.cookies.set(name, value);
        }
    }

    get(name: string): string | undefined {
        return this.cookies.get(name);
    }

    header(): string {
        return [...this.cookies].map(([name, value]) => `${name}=${value}`).join("; ");
    }
}
