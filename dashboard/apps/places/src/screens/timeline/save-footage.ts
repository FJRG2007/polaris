/** Saving recordings to the machine the browser is on. */

export function saveUrl(href: string): void {
    const link = document.createElement("a");
    link.href = href;
    // The server names the file: camera, date and time.
    link.download = "";
    document.body.appendChild(link);
    link.click();
    link.remove();
}

/** One after another: browsers drop a burst of downloads. */
export async function saveClips(ids: readonly string[]): Promise<void> {
    for (const [index, id] of ids.entries()) {
        if (index > 0) await new Promise((done) => setTimeout(done, 600));
        saveUrl(`/api/home/clips/${encodeURIComponent(id)}/video?download=1`);
    }
}
