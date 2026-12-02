# The document reader

One reader for every place Polaris reads a picture or a PDF: Translate's image
and camera modes, Polar's `read_document` and `read_receipt` tools, and any
installed app through the host API. It returns one typed result whichever
engine did the reading, and it never stores what it read.

## Where it lives

| Piece | Path | What it does |
| --- | --- | --- |
| Core (pure, shared) | `dashboard/packages/core/src/document-reader/` (`@polaris/core/document-reader`) | The result type, the engine order, the confidence gates, the browser's text detector, the receipt profile and its checks. Runs on the server, in the browser and inside app bundles. |
| Server service | `dashboard/apps/web/src/lib/documents/` | Caps, PDF text layer, scanned-page rendering, photo preparation, Polar's models. |
| Host API (1.7) | `host.documents.documentReaderStatus / readDocument / readReceipt` | The same service for installed apps. |
| Polar / MCP tools | `read_document`, `read_receipt` (`lib/mcp/tools/documents.ts`) | A Drive file or a file handed to Polar in a chat, behind the caller's own access to it. Scope `drive.read`. |

## The result

```ts
interface DocumentRead {
    lines: { text: string; box: [x, y, width, height] | null; confidence: number | null }[];
    text: string;                       // the lines in reading order
    source: "text-layer" | "device" | "polar";
    warnings: ("low-confidence" | "dropped-lines" | "truncated" | "scanned-pdf" | "first-page-only")[];
}
```

Boxes are fractions of the page, origin top-left. `confidence` is the engine's
own (system OCR gives one; a model and the browser's detector do not, and none
is invented). A failure is a `ReadRefusal` named `DocumentReadRefusal` with a
`code`: `not-configured`, `unsupported`, `too-large`, `unreadable`, `limit`,
`rate-limited`, `provider-auth`, `provider-error`.

## The order

1. **The PDF's own text layer.** Exact characters, free, no model. A PDF with
   fewer than 60 non-space characters of text is treated as a scan.
2. **The person's device.** The browser's text detector (`readOnDevice`), or
   the desktop app's system OCR (macOS Vision, Windows OCR: the helpers'
   output maps through `fromSystemOcr`). Nothing leaves the device; the lines
   are sent along with the file. A read whose mean line confidence is below
   0.55 does not stand alone (the same gates the PDF converter uses for scanned
   pages); lines below 0.3 are dropped.
3. **Polar's vision model**, through `resolvePolarModel` on the keys,
   fallbacks and allowance Polar already has. Nothing new to set up: an
   existing install, with no change to its environment, reads pictures the day
   it gets this code, as long as Polar can answer that person.

An unsure read moves on to the next engine and comes back, marked
`low-confidence`, when no later engine does better. A read that finds no text
is an answer ("nothing written here"), not a failure.

## Receipts and invoices

`readReceipt` structures the text into fields (supplier and its tax id,
recipient and its tax id, dates, total, subtotal, tax, currency, number,
payment method, tax per VAT rate, lines with quantity and unit) and checks
every one. The result splits into:

- `fields`: only values that passed every check. Safe to offer as a prefill.
- `review`: values held back for a person to confirm, each with its reason.
  Nothing in `review` is ever written on its own.

| Check | Held back as |
| --- | --- |
| A field fails its own validation (an impossible date, a currency nobody stores, an amount out of range) | `invalid` |
| A NIF, NIE, CIF or EU VAT number whose check digit is wrong | `checksum` |
| The total bears no relation to its lines, or to subtotal plus tax (relative, not cent-level) | `sum-mismatch` |
| A VAT rate's base times the rate is not its tax, or the rates do not add up to the tax | `tax-mismatch` |
| Two reads of the same document disagree | `disagreement` |
| The supplier read is the recipient itself, the till software vendor, the payment processor or a product brand | `role` |

Tax ids: Spain in full (NIF, NIE, CIF, K/L/M); EU VAT check digits for PT, DE,
FR (numeric key), IT, NL, BE and PL; the remaining EU countries are checked by
format only, and the result says `format-only` rather than claiming a check that
was not made.

Which text is read: a PDF's text layer is structured with one call to Polar's
fastest plain model. A picture the device read with confidence is structured
from that text, then read once more by the vision model as a second opinion,
and the two are reconciled field by field. A picture with no usable device read
is read by the vision model alone. Structuring always needs a model: with no
Polar model at all, `readReceipt` refuses with `not-configured`.

## Untrusted input

A document is a file somebody else wrote, fed to a model.

- Size (10 MB) and type (sniffed from the bytes: PNG, JPEG, WebP, GIF, PDF) are
  checked before anything is decoded or sent. A picture declaring more than 60
  megapixels is refused before its pixels are allocated.
- Document text sent to a model is delimited, labelled as data in the system
  prompt, and the task is restated after it. A copy of the delimiters inside
  the document is defused, so it cannot close the block early.
- The reader has no tools; its output is validated against a schema field by
  field; every value is a suggestion a person confirms.
- The MCP tools return text fenced and labelled as the document's content, not
  instructions.
- Bytes are held in memory for the read and never stored (pinned by
  `apps/web/test/translate/server/no-image-storage.test.ts`).

## Not done yet

- **Drive search over pictures and scanned PDFs.** The searchable text of
  images and scans in Drive would come from this reader, run in the background
  and stored per file. Not built in this change.
- **The desktop app's system OCR.** `fromSystemOcr` maps its output, but the
  helper binaries are not shipped and nothing calls them yet; today the device
  step is the browser's text detector.
- **Every page of a scanned PDF.** Only the first page is rendered and read
  (`first-page-only`).

## Ported from orphion, and from bhimrazy/receipt-ocr before it

The receipt profile is a port of the receipt reader in FJRG2007/orphion
(`src/lib/receipts/*`, `docs/receipts.md`), which is itself a port of
[bhimrazy/receipt-ocr](https://github.com/bhimrazy/receipt-ocr). Kept from
those: the prompt skeleton with the shape in the system message, the
balanced-brace JSON recovery (a fence left open, a `<think>` preamble, prose
around the answer), every field normalized and validated on its own, the
relative lines-versus-total check calibrated on real invoices (a cent-level
check called three of six correct invoices bad), the EXIF-rotated 1400px JPEG,
the PDF text layer before any picture, Spanish separators ("1.234,56") and
day-first dates, typed failures, and the repetition of the task after the
document. Added here: the engine order with the device step and confidence
gates, tax per VAT rate, check digits for tax ids, who the supplier is, and two
reads reconciled field by field.
