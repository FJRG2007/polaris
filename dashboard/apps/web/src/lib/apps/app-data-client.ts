/**
 * The browser half of an app's data file (`app/api/apps/installed/[id]/data`):
 * downloading it, and sending one back. Each answers the server's sentence when
 * it refused, or null when it worked.
 *
 * Client-only.
 */

const address = (installId: string) => `/api/apps/installed/${encodeURIComponent(installId)}/data`;

async function refusal(response: Response, fallback: string): Promise<string> {
    const body = (await response.json().catch(() => null)) as { error?: unknown } | null;
    return typeof body?.error === "string" ? body.error : fallback;
}

/** Download an install's data as the file the server names. */
export async function downloadAppData(installId: string, fallback: string): Promise<string | null> {
    const response = await fetch(address(installId), { cache: "no-store" }).catch(() => null);
    if (!response) return fallback;
    if (!response.ok) return refusal(response, fallback);
    const name = /filename="([^"]+)"/.exec(response.headers.get("content-disposition") ?? "")?.[1] ?? "app-data.json";
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    return null;
}

/** Send a file downloaded before back into the install. */
export async function uploadAppData(
    installId: string,
    file: File,
    fallback: string
): Promise<{ error: string } | { rows: number }> {
    const response = await fetch(address(installId), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: await file.text()
    }).catch(() => null);
    if (!response) return { error: fallback };
    if (!response.ok) return { error: await refusal(response, fallback) };
    const body = (await response.json().catch(() => null)) as { rows?: Record<string, number> } | null;
    return { rows: Object.values(body?.rows ?? {}).reduce((sum, count) => sum + count, 0) };
}
