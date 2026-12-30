// @vitest-environment jsdom
import * as qr from "@polaris/ui/qr-input";
import { describe, expect, it, vi } from "vitest";

const LINK = "otpauth://totp/a?secret=JBSWY3DPEHPK3PXP";
const accepts = (value: string): boolean => value.startsWith("otpauth://");
const png = (body: string): Blob => new Blob([body], { type: "image/png" });

/** A picture "decodes" to its own bytes; `plain` holds no code and `text` is no picture. */
const readers: qr.QrReaders = {
    async decode(picture) {
        const body = await new Promise<string>((resolve) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result));
            reader.readAsText(picture);
        });
        if (body === "text") throw new Error("not a picture");
        return body === "plain" ? null : body;
    },
    fetchPicture: async (url) => {
        if (url.includes("blocked")) throw new Error("refused");
        return png(LINK);
    }
};

function transfer(data: Record<string, string>, files: File[] = []): DataTransfer {
    return { files, getData: (type: string) => data[type] ?? "" } as unknown as DataTransfer;
}

const read = (data: DataTransfer) => qr.readQr(qr.readDropData(data), accepts, readers);

describe("the QR reader", () => {
    it("reads a dropped file", async () => {
        const file = new File([LINK], "qr.png", { type: "image/png" });
        expect(await read(transfer({}, [file]))).toEqual({ ok: true, value: LINK });
    });

    it("reads an image dragged off a page, as html or as an address", async () => {
        const data = `data:image/png;base64,${btoa(LINK)}`;
        const html = `<meta charset="utf-8"><img src="${data}">`;
        expect(await read(transfer({ "text/html": html }))).toEqual({ ok: true, value: LINK });
        const list = "# a comment\r\nhttps://x.example/qr.png";
        const fetchPicture = vi.spyOn(readers, "fetchPicture");
        expect(await read(transfer({ "text/uri-list": list }))).toEqual({ ok: true, value: LINK });
        expect(fetchPicture).toHaveBeenCalledWith("https://x.example/qr.png");
        fetchPicture.mockRestore();
    });

    it("takes a pasted link as it is", async () => {
        expect(await read(transfer({ "text/plain": `  ${LINK} ` }))).toEqual({
            ok: true,
            value: LINK
        });
    });

    it("says why nothing was read", async () => {
        const drop = (body: string) => transfer({}, [new File([body], "a.png", { type: "image/png" })]);
        expect(await read(drop("plain"))).toEqual({ ok: false, reason: "noCode" });
        expect(await read(drop("https://example.com"))).toEqual({ ok: false, reason: "wrongCode" });
        expect(await read(drop("text"))).toEqual({ ok: false, reason: "notPicture" });
        expect(await read(transfer({ "text/uri-list": "https://blocked.example/a.png" }))).toEqual({
            ok: false,
            reason: "unreachable"
        });
        expect(await read(transfer({ "text/plain": "hello" }))).toEqual({
            ok: false,
            reason: "empty"
        });
    });

    it("never takes a script or file address from a page", () => {
        const html = `<img src="javascript:alert(1)"><img src="file:///etc/passwd">`;
        const drop = qr.readDropData(transfer({ "text/html": html }));
        expect(drop.urls).toEqual([]);
        expect(qr.holdsQrInput(drop, accepts)).toBe(false);
    });
});
