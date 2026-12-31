// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { looksLikeTotpSetup, qrCandidates, shownSecret } from "@/lib/totp-page";

const page = (html: string): HTMLElement => {
    document.body.innerHTML = html;
    return document.body;
};

beforeEach(() => {
    document.body.innerHTML = "";
});

describe("a two-factor setup page", () => {
    it("is seen in CircleCI's shape: words, a data: picture and a code box", () => {
        const body = page(`
            <header><img src="/logo.svg" width="24" height="24" alt="CircleCI"></header>
            <h1>Secure Your Account</h1>
            <p>Scan the QR Code below using your preferred authenticator app and then
               enter the provided one-time code.</p>
            <img alt="secondary" src="data:image/png;base64,AAAA" width="200" height="200">
            <input autocomplete="one-time-code" name="code">
            <button>Trouble scanning?</button>`);
        expect(looksLikeTotpSetup(body, true)).toBe(true);
        expect(qrCandidates(body).map((one) => [one.kind, one.src])).toEqual([
            ["img", "data:image/png;base64,AAAA"]
        ]);
        expect(shownSecret(body)).toBeNull();
    });

    it("is seen in GitHub's shape: a drawn svg and a setup key link", () => {
        const body = page(`
            <h2>Setup authenticator app</h2>
            <p>Scan the QR code, or enter the text code instead.</p>
            <svg class="qr" width="180" height="180"><path d="M0 0h10v10z"></path></svg>
            <svg class="octicon" width="16" height="16"><path d="M0 0"></path></svg>
            <span>Can't scan? Use the setup key</span>
            <code>JBSWY3DPEHPK3PXPJBSWY3DP</code>`);
        expect(looksLikeTotpSetup(body, false)).toBe(true);
        expect(qrCandidates(body).map((one) => one.kind)).toEqual(["svg"]);
    });

    it("reads Google's lowercase groups and a canvas, in another language", () => {
        const body = page(`
            <p>Escanea el código QR con tu aplicación de autenticación</p>
            <canvas width="200" height="200"></canvas>
            <p>¿No puedes escanearlo? Introduce esta clave manualmente:</p>
            <strong>abcd efgh ijkl mnop qrst uvwx yz23 4567</strong>`);
        expect(looksLikeTotpSetup(body, false)).toBe(true);
        expect(qrCandidates(body).map((one) => one.kind)).toEqual(["canvas"]);
        expect(shownSecret(body)).toBe("ABCDEFGHIJKLMNOPQRSTUVWXYZ234567");
    });

    it("finds a QR drawn as a CSS background", () => {
        const body = page(
            `<div class="qr-image" style="background-image:url('https://x.example/qr.png')"></div>`
        );
        expect(qrCandidates(body).map((one) => one.src)).toEqual(["https://x.example/qr.png"]);
    });

    it("reads a key written as text only, and a link", () => {
        const body = page(
            `<p>Two-factor: enter this key in your app</p><input readonly value="JBSW Y3DP EHPK 3PXP">`
        );
        expect(shownSecret(body)).toBe("JBSWY3DPEHPK3PXP");
        page(`<a href="otpauth://totp/a?secret=JBSWY3DPEHPK3PXP">Open in app</a>`);
        expect(shownSecret(document.body)).toBe("otpauth://totp/a?secret=JBSWY3DPEHPK3PXP");
    });

    it("leaves ordinary pages alone", () => {
        const menu = page(`<p>Scan the QR code to see our menu</p><img src="a.png">`);
        expect(looksLikeTotpSetup(menu, false)).toBe(false);
        const prose = page(`<p>Our internationalization guide</p><code>abcdefghijklmnopqrst</code>`);
        expect(looksLikeTotpSetup(prose, false)).toBe(false);
        expect(shownSecret(prose)).toBeNull();
    });
});
