/** Reading what a Linux machine is doing right now out of /proc. */

export function parseLoad1(text: string): number | null {
    const value = Number.parseFloat(text.trim().replace(/^\{\s*/, ""));
    return Number.isFinite(value) && value >= 0 ? value : null;
}

export function parseMemAvailable(meminfo: string): number | null {
    const match = /^MemAvailable:\s+(\d+) kB$/m.exec(meminfo);
    return match ? Number(match[1]) * 1024 : null;
}
