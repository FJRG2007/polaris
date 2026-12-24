# BUG-0222: A failed payment from Stripe was not filed under Purchases and bills

- Area: Mail; categories
- Status: Fixed, watching
- Reported: 2026-12-01 (owner)

## Seen

A payment notice sent by Stripe on a merchant's behalf
(`failed-payments+acct_...@stripe.com`, the merchant as the display name,
subject "€180.00 payment to <merchant> was unsuccessful", body "We were unable to
charge your Visa ending in NNNN for your <merchant> subscription. Please update
your billing information...") sat in Primary instead of Purchases and bills. The
owner reported it as a class: payment and billing mail in general.

## Cause

`categoriseMail` (`dashboard/packages/core/src/mailbox-category.ts`) reads only
the subject, the 200-character preview, the sender and the headers, and matched
money mail by fixed phrases. None of them is in that subject: the only failure
phrases it knew were "payment failed" and "card declined", an amount with a
currency meant nothing, and the sender was never consulted for money (only for
Social). The words that do match ("subscription", "billing") are in the body,
so the message was filed correctly only when the preview reached them; an
HTML-only message with an empty preview, or a long merchant name pushing them
past 200 characters, fell through to Primary. The same applied to refused
payments in every other language ("pago rechazado", "paiement refusé",
"Zahlung fehlgeschlagen"), to "You sent a payment of €25.00" and to a processor's
one-to-one mail that names nothing but the merchant.

## Changed

`dashboard/packages/core/src/mailbox-category.ts`, the approach Gmail's
Purchases and Apple Mail's Transactions take - transactional signals plus
knowledge of who sends money mail:

- `PAYMENT_FAILED`: a refused, failed or overdue payment as a noun/outcome pair
  with a bounded gap (the merchant's name sits between them), "unable to charge",
  "update your payment method", payment reminders; English, Spanish,
  Portuguese, French, German, Italian. Asked with the billing words, ahead of
  any offer.
- `AMOUNT_CHARGED`: an exact amount (cents required, currency symbol or ISO
  code) within 40 characters of payment/charge/paid/refund/receipt and their
  translations. `CARD_ENDING`: "Visa ending in 4242", "tarjeta terminada en
  4242". Both asked with the purchase words, below the offer.
- `PAYMENT_SENDER_DOMAINS` (Stripe, PayPal, Paddle, Lemon Squeezy, Braintree,
  Adyen, Square, Chargebee, Recurly, FastSpring, Gumroad, 2Checkout, Xsolla,
  Mollie, Klarna, Afterpay, SumUp) and `PAYMENT_SENDER_LOCAL` (`receipts+`,
  `failed-payments+`, `invoice+statements+`, `billing@`, `facturacion@`, ...):
  billing only for mail that is neither bulk (no List-Unsubscribe, List-Id,
  bulk Precedence or campaign header) nor promotional, so a processor's
  newsletter stays under Updates and a sale under Promotions.
- `MAIL_CATEGORY_VERSION` 7 -> 8, so the existing pass in
  `dashboard/apps/web/src/lib/mailbox/categories.ts` re-decides every stored
  message in batches; mail already received moves without a resync.

## Verified

- `dashboard/packages/core/src/mailbox-category.test.ts`, "a charge, a refund
  or a failed payment, from a processor or a merchant": the reported message
  with fixture values (empty and full preview), refused payments in six
  languages, amounts charged/refunded/paid, a processor's terse one-to-one mail;
  and negatives - a processor's newsletter, "$600M in payments" news, a sale
  quoting an amount, Stripe's sign-in mail, people mentioning money. The whole
  file (59 tests) passes. The same fixtures fail on the previous rules (7 of 20
  probe cases landed in Primary).

## Not verified

- Against the owner's real mailbox: the stored preview of the reported message
  was not available, so whether it was empty or cut short is inferred.
- The re-categorization pass on a live database (no database on the
  development machine); it is the existing mechanism, triggered by the version
  bump.

## If it comes back

Collect the message's subject, stored preview, sender and headers (List-*,
Precedence) and run them through `categoriseMail`; if a new rule is added, bump
`MAIL_CATEGORY_VERSION` in the same change.
