/**
 * What kind of thing a message is.
 *
 * The tabs above a mail list are worth having for one reason: almost nothing in
 * a modern inbox is a person writing to you, and the handful of messages that
 * are get buried under the ones that are not. Sorting them is not filing - the
 * message stays exactly where it is, in the same folder, with the same flags -
 * it is only a way of looking at the same inbox.
 *
 * Six kinds, and two of them are ones no other client has:
 *
 * - **security** is a code, a link, or a notice about signing in. It is the most
 *   time-sensitive mail anybody gets and the least worth keeping: the code in it
 *   stops working in ten minutes and the message sits in the mailbox for years,
 *   which is why this is the only category Polaris offers to clear up on its
 *   own.
 * - **social** is somebody's account on a service telling them about people.
 * - **promotions** is somebody selling something.
 * - **billing** is money about to move: a subscription renewing, a card being
 *   charged, an invoice falling due, a trial ending. It is separated from the
 *   rest of the transactional pile because it is the only mail that is worth
 *   reading BEFORE it happens - a receipt tells you what you spent, and one of
 *   these tells you what you are about to spend, which is the one somebody would
 *   have wanted to see. It also holds the mail that follows a purchase rather
 *   than announcing one: a bulk message about credit the reader already has, or
 *   a survey asking what they thought of something they bought - see
 *   `FINANCING_MENTION`, `FINANCING_NOUNS` and `SURVEY_WORDS` below.
 * - **updates** is a receipt, an order, a statement, a delivery - transactional
 *   mail nobody replies to but everybody needs to find later.
 * - **primary** is what is left, which is what somebody actually wants to read.
 *
 * Multi-language throughout and compared with the accents taken off, because
 * "código de verificación" and "codigo de verificacion" are the same message and
 * a mailbox does not get to be sorted only when it is in English.
 *
 * Deliberately conservative in one direction: anything this is not sure about
 * lands in `primary`. A promotion that shows up in the main list is a minor
 * annoyance; a colleague's message hidden behind a tab nobody opens is the
 * feature doing harm.
 */

/**
 * Which set of rules decided a message's category.
 *
 * Stored beside the answer, and the reason is the whole difference between a
 * categorizer that improves and one that only improves for mail that has not
 * arrived yet. A category is decided once, as a message lands, and written to
 * the row - so every rule added afterwards was invisible on every message
 * already in the mailbox, for ever. A Stripe notice that a trial was ending sat
 * under the wrong tab because it was filed before "trial ends" was a phrase
 * Polaris knew, and nothing was ever going to look at it again.
 *
 * **Bump this in the same change that changes a rule.** A row behind the current
 * number is re-decided by the pass in `mailbox/categories`, in batches, with
 * nothing fetched and nobody asked to resync. Leaving it alone is what makes a
 * new rule apply to tomorrow's mail and no further.
 */
export const MAIL_CATEGORY_VERSION = 8;

export const MAIL_CATEGORIES = [
    "primary",
    "social",
    "promotions",
    "billing",
    "updates",
    "security"
] as const;

export type MailCategory = (typeof MAIL_CATEGORIES)[number];

export const MAIL_CATEGORY_LABELS: Readonly<Record<MailCategory, string>> = {
    primary: "Primary",
    social: "Social",
    promotions: "Promotions",
    billing: "Purchases and bills",
    updates: "Updates",
    security: "Security"
};

export const MAIL_CATEGORY_NOTES: Readonly<Record<MailCategory, string>> = {
    primary: "People writing to you, and anything Polaris could not place.",
    social: "What the services you use say about other people.",
    promotions: "Offers, newsletters, and anything else selling something.",
    billing:
        "What you spent and what is about to be taken - receipts, renewals, charges and invoices.",
    updates: "Deliveries, bookings and statements.",
    security:
        "Codes, sign-in links, password notices - and anything else about the safety of an account you have. The codes stop working long before they stop taking up room; the alerts are the ones worth reading first."
};

/** What the categorizer reads. Everything is already on the row: no message body
 *  is fetched to decide this. */
export interface CategorisableMessage {
    readonly subject: string;
    readonly snippet: string;
    readonly fromAddress: string;
    readonly fromName: string;
    readonly headers: Readonly<Record<string, string>> | null;
}

/** Services whose mail is about other people. Matched on the domain and on any
 *  parent of it, so `mail.notifications.facebook.com` is Facebook. */
const SOCIAL_DOMAINS: readonly string[] = [
    "facebook.com",
    "facebookmail.com",
    "instagram.com",
    "twitter.com",
    "x.com",
    "linkedin.com",
    "tiktok.com",
    "snapchat.com",
    "pinterest.com",
    "reddit.com",
    "redditmail.com",
    "discord.com",
    "discordapp.com",
    "slack.com",
    "whatsapp.com",
    "telegram.org",
    "youtube.com",
    "twitch.tv",
    "mastodon.social",
    "bsky.app",
    "meetup.com",
    "strava.com",
    "goodreads.com"
];

/**
 * Words that mean "here is a code, or a link, and it expires".
 *
 * Held apart from the rest because this is the category with a consequence: a
 * message put here can be cleared up automatically if its owner asks for that,
 * so a false positive costs somebody a real message. Every phrase here is one
 * that only ever appears in this kind of mail.
 */
const SECURITY_WORDS: readonly string[] = [
    // English
    "verification code",
    "verify your email",
    "verify your account",
    "confirm your email",
    "confirmation code",
    "security code",
    "one-time",
    "one time code",
    "single-use code",
    "access code",
    "login code",
    "sign-in code",
    "sign in code",
    "two-factor",
    "two factor",
    "2fa code",
    "authentication code",
    "magic link",
    "sign-in link",
    "sign in link",
    "login link",
    "log in link",
    "secure sign-in",
    "secure link to log in",
    "secure link to sign in",
    "sign in to",
    "new sign-in",
    "new device",
    "reset your password",
    "password reset",
    "change your password",
    "password change request",
    "change password request",
    "password reset request",
    "reset password",
    "forgot your password",
    "forgot password",
    "forgotten password",
    "password recovery",
    "recover your password",
    "set a new password",
    "create a new password",
    "your otp",
    "otp code",
    // Spanish
    "codigo de verificacion",
    "codigo de confirmacion",
    "codigo de seguridad",
    "codigo de acceso",
    "codigo de un solo uso",
    "verifica tu correo",
    "verifica tu cuenta",
    "confirma tu correo",
    "confirma tu cuenta",
    "verificacion en dos pasos",
    "doble factor",
    "enlace magico",
    "enlace de acceso",
    "enlace seguro para iniciar sesion",
    "enlace de inicio de sesion",
    "enlace para iniciar sesion",
    "inicio de sesion",
    "inicia sesion",
    "nuevo inicio de sesion",
    "restablecer tu contrasena",
    "restablecer contrasena",
    "cambiar tu contrasena",
    "nueva contrasena",
    "solicitud de cambio de contrasena",
    "restablece tu contrasena",
    "restablecimiento de contrasena",
    "recuperar tu contrasena",
    "recuperar contrasena",
    "recuperacion de contrasena",
    "olvidaste tu contrasena",
    // Portuguese
    "codigo de verificacao",
    "codigo de seguranca",
    "redefinir sua senha",
    "alterar sua senha",
    "redefinicao de senha",
    "recuperar senha",
    "esqueceu sua senha",
    "link de acesso",
    "link magico",
    // French
    "code de verification",
    "code de securite",
    "code a usage unique",
    "reinitialiser votre mot de passe",
    "reinitialiser le mot de passe",
    "reinitialisation du mot de passe",
    "mot de passe oublie",
    "nouvelle connexion",
    "lien de connexion",
    "lien magique",
    // German
    "bestatigungscode",
    "sicherheitscode",
    "einmalcode",
    "passwort zurucksetzen",
    "passwort vergessen",
    "neue anmeldung",
    "anmeldelink",
    // Italian
    "codice di verifica",
    "codice di sicurezza",
    "reimposta la password",
    "reimpostazione della password",
    "password dimenticata",
    "recupero password",
    "link di accesso"
];

/**
 * "Secure link" with nothing to say what it opens.
 *
 * A sign-in link is often written this way ("Tu enlace seguro a Claude.ai"), and
 * so is a bank statement or a document to sign. Both go under Security, but only
 * a link that says it signs somebody in is ever swept: a statement mistaken for a
 * sign-in would be deleted by the clear-up.
 */
const SECURE_LINK_WORDS: readonly string[] = [
    "secure link",
    "enlace seguro",
    "link seguro",
    "lien securise",
    "sicherer link",
    "link sicuro"
];

/**
 * Words that mean something about the safety of an account, rather than a code
 * to type into one.
 *
 * Held apart from the codes above on purpose. A verification code stops working
 * in ten minutes and can be swept up automatically; "secrets detected in your
 * repository" is the opposite kind of message - it does not expire, it is the
 * most important mail somebody gets that week, and nothing may ever clear it up
 * on its own. Both belong under Security, because both are about an account
 * being safe; only one of them is disposable.
 *
 * That difference is what `MAIL_SECURITY_DISPOSABLE` answers, and it is why the
 * sweep reads that rather than the category.
 */
const SECURITY_ALERT_WORDS: readonly string[] = [
    // English
    "secret detected",
    "secrets detected",
    "secret scanning",
    "exposed secret",
    "leaked credential",
    "security alert",
    "security advisory",
    "security warning",
    "suspicious activity",
    "unusual activity",
    "unauthorized access",
    "unauthorised access",
    "data breach",
    "vulnerability",
    "vulnerable dependency",
    "action needed",
    "action required",
    "compromised",
    "two-factor",
    "two factor",
    "2fa",
    "recovery code",
    "account locked",
    "account suspended",
    // The same three things said as sentences, which is how they are actually
    // written: "Your account has been locked" is the common form and "account
    // locked" is the rare one.
    "has been locked",
    "has been suspended",
    "has been disabled",
    "was locked",
    "password expired",
    // Something about an account CHANGED, which is the most common security mail
    // there is and the one nobody thinks to look for: it arrives worded as news
    // rather than as a warning, so none of the words above appear in it. "Your
    // password has been updated" is the whole message, and if it was not you who
    // updated it, it is the most urgent mail of the year.
    //
    // Every ordering, because senders write them all: a subject is "Password
    // Changed", "Your password was updated" or "We have changed your password"
    // depending on the house style, and matching one of the three is matching
    // none of the mail from the other two.
    "password changed",
    "password updated",
    "password has been",
    "password was changed",
    "password was updated",
    "changed your password",
    "updated your password",
    "email address changed",
    "email address was changed",
    "phone number changed",
    "recovery email",
    "recovery phone",
    "backup codes",
    "passkey added",
    "new passkey",
    "signed in from",
    "new sign-in",
    "new sign in",
    "new login",
    "account recovery",
    "recover your account",
    // Spanish
    "alerta de seguridad",
    "actividad sospechosa",
    "acceso no autorizado",
    "brecha de seguridad",
    "vulnerabilidad",
    "accion necesaria",
    "accion requerida",
    "cuenta bloqueada",
    "cuenta suspendida",
    "doble factor",
    "verificacion en dos pasos",
    "contrasena actualizada",
    "contrasena cambiada",
    "contrasena modificada",
    "tu contrasena ha sido",
    "cambio de contrasena",
    "hemos cambiado tu contrasena",
    "correo de recuperacion",
    "nuevo inicio de sesion",
    "recuperar tu cuenta",
    "recuperacion de cuenta",
    // Portuguese
    "alerta de seguranca",
    "atividade suspeita",
    "acesso nao autorizado",
    "senha alterada",
    "senha atualizada",
    "sua senha foi",
    "alteracao de senha",
    // French
    "alerte de securite",
    "activite suspecte",
    "acces non autorise",
    "mot de passe modifie",
    "mot de passe a ete",
    "mot de passe mis a jour",
    "changement de mot de passe",
    // German
    "sicherheitswarnung",
    "sicherheitshinweis",
    "verdachtige aktivitat",
    "unbefugter zugriff",
    "passwort geandert",
    "passwort wurde",
    "passwort andern",
    "passwortanderung",
    // Italian
    "avviso di sicurezza",
    "attivita sospetta",
    "password modificata",
    "password aggiornata",
    "cambio password",
    "la tua password e stata"
];

/**
 * Whether a message in Security is one that stops mattering.
 *
 * A code or a sign-in link is worthless within the hour and is what the
 * clear-up offers to sweep. An alert about an account is the opposite: it does
 * not expire, and deleting one automatically would be deleting the most
 * important mail somebody got that week.
 *
 * So the sweep asks this rather than asking the category, and the two kinds
 * share a tab without sharing a fate.
 */
export function isDisposableSecurityMail(message: CategorisableMessage): boolean {
    const subject = flatten(message.subject);
    const words = `${subject} ${flatten(message.snippet)}`;
    if (SECURITY_ALERT_WORDS.some((word) => words.includes(word))) return false;
    return (
        SECURITY_WORDS.some((word) => subject.includes(word)) ||
        (bareCode(message.subject) && SECURITY_WORDS.some((word) => words.includes(word)))
    );
}

/** Words that mean somebody is selling something. */
const PROMOTION_WORDS: readonly string[] = [
    "sale",
    "% off",
    "discount",
    "offer",
    "deal",
    "coupon",
    "voucher",
    "free trial",
    "black friday",
    "cyber monday",
    "newsletter",
    "subscribe",
    "webinar",
    "last chance",
    "limited time",
    "descuento",
    "oferta",
    "ofertas",
    "rebajas",
    "promocion",
    "cupon",
    "gratis",
    "ahorra",
    "ultimas plazas",
    "boletin",
    "novedades",
    "desconto",
    "promocao",
    "soldes",
    "reduction",
    "angebot",
    "rabatt",
    "sconto",
    "offerta"
];

/**
 * Words that mean money is about to move, or has moved on a schedule.
 *
 * The distinction from an update is tense and repetition rather than subject:
 * "your order has shipped" is something that happened once and is over, and
 * "your plan renews on the 3rd" is something that will happen again next month
 * whether or not anybody reads it. That second kind is the only mail in an inbox
 * with a deadline attached, which is the whole reason it gets a tab.
 *
 * An invoice is here rather than under updates for the same reason: it is a
 * demand, not a record.
 */
const BILLING_WORDS: readonly string[] = [
    // English
    "subscription",
    "subscriptions",
    "renew",
    "renews",
    "renewal",
    "auto-renew",
    "automatically renew",
    "will be charged",
    "we will charge",
    "upcoming payment",
    "next payment",
    "payment due",
    "amount due",
    "due on",
    "past due",
    "payment failed",
    "card declined",
    "card expiring",
    "card is expiring",
    "card expires",
    "card will expire",
    "billing",
    "invoice",
    "your plan",
    "plan renews",
    "membership",
    "trial ends",
    "trial is ending",
    "free trial ends",
    "direct debit",
    "instalment",
    "installment",
    // Spanish
    "suscripcion",
    "suscripciones",
    "renovacion",
    "se renueva",
    "se renovara",
    "renovacion automatica",
    "proximo pago",
    "proximos pagos",
    "proximo cobro",
    "se te cobrara",
    "cargo en tu",
    "cuota",
    "cuotas",
    "factura",
    "facturacion",
    "importe pendiente",
    "pago pendiente",
    "pago fallido",
    "domiciliacion",
    "tarjeta caduca",
    "tu plan",
    "prueba gratuita termina",
    "periodo de prueba",
    // Portuguese
    "assinatura",
    "renovacao",
    "proxima cobranca",
    "fatura",
    "mensalidade",
    // French
    "abonnement",
    "renouvellement",
    "prochain paiement",
    "prelevement",
    "facture",
    // German
    "abonnement",
    "verlangerung",
    "nachste zahlung",
    "rechnung faellig",
    "lastschrift",
    // Italian
    "abbonamento",
    "rinnovo",
    "prossimo pagamento",
    "fattura"
];

/**
 * Words that mean money already changed hands.
 *
 * Split out of the transactional pile because of what a person is doing when
 * they come looking: "what did I spend" and "what am I about to spend" are one
 * question asked twice, and answering it used to mean opening two tabs and
 * knowing which of them a receipt had been filed under. A delivery is not that
 * question, so it stayed behind.
 *
 * These are matched against the subject and the snippet, which is everything the
 * categorizer gets - it never opens the body. That is why "invoice" and "total"
 * are not enough on their own and this list exists: a Steam receipt says
 * `Invoice`, `VAT` and `Total` in its body and, in the line anybody sees, only
 * "Thank you for your recent transaction". Written against what a receipt says
 * where it can be read, rather than against who sent it.
 */
const PURCHASE_WORDS: readonly string[] = [
    // English
    "receipt",
    "your receipt",
    "receipt for",
    "your order",
    "order confirmation",
    "order #",
    "your purchase",
    "recent purchase",
    "recent transaction",
    "your transaction",
    "thank you for your order",
    "thank you for your purchase",
    "payment received",
    "payment confirmation",
    "we received your payment",
    "you paid",
    "purchase confirmation",
    "refund",
    // Spanish
    "recibo",
    "tu pedido",
    "pedido",
    "tu compra",
    "gracias por tu compra",
    "gracias por su compra",
    "confirmacion de pedido",
    "confirmacion de compra",
    "pago recibido",
    "hemos recibido tu pago",
    "reembolso",
    // Portuguese
    "encomenda",
    "pagamento",
    "sua compra",
    "obrigado pela sua compra",
    // French
    "commande",
    "votre achat",
    "merci pour votre commande",
    // German
    "bestellung",
    "ihr einkauf",
    // Italian
    "ordine",
    "il tuo acquisto"
];

/**
 * A payment that went through, said with the sender's own words in the middle.
 *
 * The phrases above are contiguous, and a payment confirmation usually is not:
 *
 *     Tu pago con Paga en 4 en TIENDA ha sido aceptado
 *
 * "pago" and "ha sido aceptado" are eleven words apart, and no list of phrases
 * was ever going to hold that one - the middle is the shop, the card and the
 * plan, and it differs per message. What does not differ is the pair, so the
 * pair is what is matched, with a bounded gap so it cannot reach across a whole
 * paragraph and pick up two unrelated sentences.
 *
 * A refusal - "tu pago NO ha sido aceptado" - matches these too, and that is
 * right: it is still money news, it still belongs in this tab, and the billing
 * words above it catch it first anyway.
 *
 * Four languages rather than six. Portuguese and Italian both say "pagamento",
 * which is already a purchase word on its own, so a pair for either of them is
 * a pattern nothing can reach: the bare word has answered before it is asked.
 * The phrases these DO subsume came out of the list above - "paiement recu" and
 * "zahlung erhalten" are the zero-gap case of the two below them.
 */
const PAYMENT_SETTLED: readonly RegExp[] = [
    /\bpayment\b.{0,60}?\b(?:accepted|approved|confirmed|successful|complete|completed|processed)\b/,
    /\bpago\b.{0,60}?\b(?:aceptado|aprobado|confirmado|realizado|completado|procesado)\b/,
    /\bpaiement\b.{0,60}?\b(?:accepte|approuve|confirme|recu)\b/,
    /\bzahlung\b.{0,60}?\b(?:bestatigt|erfolgreich|erhalten)\b/
];

/**
 * A charge that did not go through, said the way processors actually say it.
 *
 * "Payment failed" and "card declined" were the only two forms this knew, and
 * neither is how the commonest one is written. Stripe sends it on the
 * merchant's behalf as
 *
 *     €180.00 payment to Example Merchant, Limited was unsuccessful
 *
 * with the amount, the payee and the outcome in one line and a preview that is
 * often empty or cut before "subscription" is reached - so it landed in
 * Primary. The noun and the outcome are matched as a pair with a bounded gap,
 * like `PAYMENT_SETTLED`, because the middle is the merchant's name. This is a
 * demand rather than a record (the money is still owed), so it is asked with
 * the billing words, ahead of any offer the message is wrapped in.
 */
const PAYMENT_FAILED: readonly RegExp[] = [
    // English
    /\b(?:payment|charge|transaction|renewal)\b.{0,60}?\b(?:unsuccessful|failed|declined|rejected|was not successful|did not go through|didn't go through|could not be (?:processed|completed))\b/,
    /\b(?:unsuccessful|failed|declined|rejected) (?:payment|charge|transaction|renewal)\b/,
    /\b(?:unable|could not|couldn't|cannot|can't|were not able) (?:to )?(?:charge|bill|collect (?:the |your )?payment|process (?:the |your )?payment)\b/,
    /\bupdate (?:your )?(?:payment|billing|card) (?:method|details|information|info)\b/,
    /\bpayment (?:reminder|overdue|is overdue|is due)\b/,
    /\boverdue (?:invoice|payment|balance)\b/,
    // Spanish
    /\b(?:pago|cobro|cargo|renovacion)\b.{0,60}?\b(?:rechazad[oa]|fallid[oa]|denegad[oa]|ha fallado|no se ha (?:podido|completado|realizado)|no ha sido (?:aceptad[oa]|procesad[oa]|posible)|sin exito)\b/,
    /\bno (?:hemos podido|pudimos|se ha podido|se pudo) (?:cobrar|cargar|procesar (?:tu|el|su) pago|realizar el (?:cargo|cobro|pago))\b/,
    /\btarjeta\b.{0,30}?\b(?:rechazada|denegada)\b/,
    /\bactualiza(?:r)? (?:tu|su|el) (?:metodo|medio|forma) de pago\b/,
    /\brecordatorio de pago\b/,
    // Portuguese
    /\bpagamento\b.{0,60}?\b(?:recusado|falhou|nao (?:foi|pode ser) (?:processado|aprovado|concluido))\b/,
    /\bfalha no pagamento\b/,
    // French
    /\b(?:paiement|prelevement)\b.{0,60}?\b(?:refuse|echoue|rejete|n'a pas pu)\b/,
    /\bechec (?:du|de) (?:paiement|prelevement)\b/,
    // German
    /\b(?:zahlung|abbuchung|lastschrift)\b.{0,60}?\b(?:fehlgeschlagen|abgelehnt|zuruckgewiesen|nicht moglich)\b/,
    // Italian
    /\bpagamento\b.{0,60}?\b(?:non riuscito|rifiutato|fallito|non andato a buon fine)\b/
];

/**
 * An exact amount of money beside the word for what happened to it.
 *
 * "€180.00 payment to", "Refund of $12.50", "Cargo de 9,99 €" - the one shape a
 * receipt or a charge notice has whatever the merchant calls it. Cents are
 * required on purpose: a newsletter writes "$600M in payments" and "€5 billion
 * in refunds", and a bill writes the exact amount. Asked with the purchase
 * words, below the offer, so "Save $10.00 on your next payment" stays an advert.
 */
const AMOUNT = /(?:[€$£¥₹]\s?\d{1,3}(?:[.,\s]?\d{3})*[.,]\d{2}(?!\d)|\b\d{1,3}(?:[.,\s]?\d{3})*[.,]\d{2}\s?(?:[€$£¥₹]|(?:eur|usd|gbp|chf|mxn|brl)\b)|\b(?:eur|usd|gbp|chf|mxn|brl)\s?\d{1,3}(?:[.,\s]?\d{3})*[.,]\d{2}(?!\d))/.source;
const MONEY_EVENT = /\b(?:payment|charge|charged|paid|refund|refunded|receipt|pago|pagado|cargo|cobro|cobrado|reembolso|reembolsado|paiement|remboursement|zahlung|erstattung|pagamento|rimborso|addebito)\b/.source;
const AMOUNT_CHARGED = new RegExp(`${AMOUNT}.{0,40}?${MONEY_EVENT}|${MONEY_EVENT}.{0,40}?${AMOUNT}`);

/**
 * The last four digits of the card something was charged to.
 *
 * "Your Visa ending in 4242", "tarjeta terminada en 4242": nothing but a charge,
 * a refund or a failed attempt names the card it was made on.
 */
const CARD_ENDING =
    /\b(?:card|visa|mastercard|amex|american express|discover|maestro|tarjeta|carte|karte|kreditkarte|cartao|carta)\b.{0,30}?\b(?:ending|ends|terminad[ao]|acabad[ao]|termina|terminant|endet|terminante|final)\b.{0,12}?\b\d{4}\b/;

/**
 * Who sends mail about money and nothing else.
 *
 * Gmail's Purchases and Apple Mail's Transactions both lean on knowing the
 * sender: a payment processor writes on behalf of thousands of merchants, so the
 * merchant's name is in the display name and tells nothing, and the domain is
 * the one constant. Matched on the domain and any parent of it. Only ever used
 * for mail that is not bulk and not selling anything - every one of these also
 * runs a newsletter, and that arrives with a List-Unsubscribe header.
 */
const PAYMENT_SENDER_DOMAINS: readonly string[] = [
    "stripe.com",
    "paypal.com",
    "paddle.com",
    "paddle.net",
    "lemonsqueezy.com",
    "braintreepayments.com",
    "braintreegateway.com",
    "adyen.com",
    "squareup.com",
    "chargebee.com",
    "recurly.com",
    "fastspring.com",
    "gumroad.com",
    "2checkout.com",
    "xsolla.com",
    "mollie.com",
    "klarna.com",
    "afterpay.com",
    "sumup.com"
];

/**
 * The mailbox names a sender reserves for money, with or without a tag after a
 * plus: `receipts+acct_...@`, `failed-payments+acct_...@`, `billing@`,
 * `facturacion@`. Under the same guard as the domains above.
 */
const PAYMENT_SENDER_LOCAL =
    /^(?:receipts?|invoices?|invoice\+statements|billing|payments?|failed-payments|payment-failed|refunds?|facturas?|facturacion|recibos?|pagos?|cobros?|rechnung(?:en)?|fatturazione|faturamento)(?:[+._-]|$)/;
/**
 * Credit being arranged: a loan, a mortgage, a purchase paid in installments.
 *
 * This is money about to move in the plainest sense - an approved application
 * is a schedule of payments that starts next month - and none of it says so in
 * the words the lists above know. "Enhorabuena AURORA, tu solicitud de
 * financiacion ha sido aprobada" has no renewal, no invoice and no receipt in
 * it, arrives with no List-Unsubscribe and an HTML body whose preview is empty,
 * so it fell through every question and landed in Primary.
 *
 * Patterns rather than words, because the nouns on their own are what lenders
 * advertise with: "financiacion al 0%" is an offer, "tu financiacion" and "tu
 * solicitud de financiacion" are the reader's own. So the noun is matched only
 * where it belongs to the reader, was applied for, or was decided on - and a
 * refusal counts, for the same reason a refused payment does.
 *
 * Pre-contractual information is here too: it is the document a lender is
 * obliged to send before credit is signed, and the word appears in nothing
 * else anybody receives.
 */
const FINANCING: readonly RegExp[] = [
    // Spanish
    /\b(?:tu|su)\s+(?:financiacion|financiamiento|prestamo|credito|hipoteca)\b/,
    /\b(?:solicitud|contrato)\s+de\s+(?:tu\s+)?(?:financiacion|financiamiento|prestamo|credito|hipoteca)\b/,
    /\b(?:financiacion|financiamiento|prestamo|credito|hipoteca)\b.{0,60}?\b(?:aprobad[oa]|concedid[oa]|denegad[oa]|rechazad[oa]|formalizad[oa])\b/,
    // English
    /\byour\s+(?:loan|mortgage|financing|finance agreement|credit agreement)\b/,
    /\b(?:loan|mortgage|financing|credit)\s+(?:application|agreement|approval|decision)\b/,
    /\b(?:loan|mortgage|financing)\b.{0,60}?\b(?:approved|declined|denied|disbursed|funded)\b/,
    // Portuguese
    /\b(?:seu|sua)\s+(?:emprestimo|financiamento|credito)\b/,
    /\bpedido\s+de\s+(?:emprestimo|financiamento|credito)\b/,
    /\b(?:emprestimo|financiamento)\b.{0,60}?\b(?:aprovad[oa]|concedid[oa]|recusad[oa])\b/,
    // French
    /\bvotre\s+(?:pret|financement)\b/,
    /\bdemande\s+de\s+(?:pret|financement|credit)\b/,
    /\b(?:pret|financement|credit)\b.{0,60}?\b(?:accorde|approuve|refuse)e?\b/,
    // German
    /\b(?:kredit|darlehens?|finanzierungs?)(?:antrag|vertrag|zusage)\b/,
    /\bihre?\s+(?:kredit|darlehen|finanzierung)\b/,
    /\b(?:kredit|darlehen|finanzierung)\b.{0,60}?\b(?:genehmigt|bewilligt|abgelehnt)\b/,
    // Italian
    /\b(?:il tuo|la tua)\s+(?:prestito|finanziamento|mutuo)\b/,
    /\brichiesta\s+di\s+(?:prestito|finanziamento|mutuo)\b/,
    /\b(?:prestito|finanziamento|mutuo)\b.{0,60}?\b(?:approvat[oa]|concess[oa]|rifiutat[oa])\b/,
    // The disclosure a lender sends before anything is signed, in every language
    // above: pre-contractual, precontractuel, precontrattuale, pre-contratual.
    /\bpre-?(?:contractual|contractuel(?:le)?|contrattuale|contratual)\b/
];

/**
 * Credit as a thing the reader already has, said without any of the words above.
 *
 * The strong patterns above answer "was credit applied for, approved or
 * refused". They say nothing about the mail that comes AFTER that - the survey
 * about the purchase it paid for, the note about the installment plan, the
 * lender writing about the arrangement itself:
 *
 *     Financiación Ejemplobank en BAZAR. Tu opinión es muy importante para nosotros
 *
 * There is no possessive, no decision and no receipt in that, so every question
 * missed it and a mailing-list survey about somebody's own financed purchase
 * landed under Updates with the parcels. Three things make these safe to use:
 * they are asked below the offer, so a lender selling credit is still an advert;
 * they are guarded by `FINANCING_OFFER` below, so an advert that mentions no
 * offer word is not read as somebody's own credit; and they are asked of bulk
 * mail only, so the word in a person's own message is left exactly where it is.
 *
 * Each of these only ever describes paying for something in parts, so one of
 * them is enough on its own. The bare nouns for credit are not: see
 * `FINANCING_NOUNS`.
 */
const FINANCING_MENTION: readonly RegExp[] = [
    // Spanish
    /\bcompras? financiadas?\b/,
    /\ba plazos\b/,
    /\bpagos? aplazados?\b/,
    /\bpaga en \d\b/,
    /\bprestamo personal\b/,
    /\bcredito al consumo\b/,
    // English
    /\bfinanced purchase\b/,
    /\bpay in \d\b/,
    /\bbuy now,? pay later\b/,
    // Portuguese
    /\bprestacoes\b/,
    /\bparcelado\b/,
    // French
    /\bpaiement en \d fois\b/,
    /\bcredit a la consommation\b/,
    // German
    /\bratenzahlung\b/,
    /\bratenkauf\b/,
    // Italian
    /\bpagamento rateale\b/,
    /\brateizzato\b/
];

/**
 * The bare words for credit, which are not enough on their own.
 *
 * Newsletters use them all day with no purchase in sight - "así afecta a tu
 * hipoteca", "closes a $40M financing round", "proyecto financiado por la Unión
 * Europea". So a bulk mail that names one of these is somebody's own credit only
 * when it also names the purchase as theirs (`OWN_PURCHASE`) or asks what they
 * thought (`SURVEY_WORDS`), which is the lender writing and not a digest.
 */
const FINANCING_NOUNS: readonly RegExp[] = [
    // Spanish
    /\bfinanciacion(?:es)?\b/,
    /\bfinanciamiento\b/,
    /\bfinanciad[oa]s?\b/,
    /\bhipoteca\b/,
    // English
    /\bfinancing\b/,
    // Portuguese
    /\bfinanciamento\b/,
    // French
    /\bfinancement\b/,
    // German
    /\bfinanzierung\b/,
    // Italian
    /\bfinanziamento\b/
];

/**
 * The language a lender sells credit in.
 *
 * What tells "your financing" from "financing available": an advert quotes a
 * rate, a number of months, or asks for an application. None of these appears in
 * mail about an arrangement somebody already has, and each of them appears in
 * almost every advert that mentions no offer word at all - which is what would
 * otherwise slip past `PROMOTION_WORDS` and be read as somebody's own credit.
 *
 * Deliberately not added to the promotion words themselves: "sin intereses" is
 * also how a real installment receipt describes what was charged, and a receipt
 * that landed in Promotions would be the worse mistake of the two.
 *
 * Six languages, the same six the nouns above are written in, and that pairing
 * is the point: a guard that stops at Spanish and English leaves "paiement en 3
 * fois sans frais" and "Ratenzahlung ab 0 Euro - jetzt entdecken" with no offer
 * word to be recognized by, and an advert nothing recognizes is read as
 * somebody's own credit. The nouns and the guard travel together or the guard
 * is not one.
 */
const FINANCING_OFFER: readonly RegExp[] = [
    // Spanish
    /\bsin intereses\b/,
    /\bal? ?0\s*%/,
    /\b0\s*%\s*(?:tae|tin|apr)\b/,
    /\btae\b/,
    /\bhasta \d{1,2} (?:meses|cuotas)\b/,
    /\bsolicita(?:lo|la|r)?\b/,
    /\bdescubre\b/,
    /\bcontrata(?:lo|la|r)?\b/,
    /\bpaga en \d con\b/,
    // English
    /\bapply now\b/,
    /\bget approved\b/,
    /\bas low as\b/,
    /\bup to \d{1,2} months\b/,
    /\binterest[ -]free\b/,
    /\bno (?:fees|interest)\b/,
    /\bsplit (?:it|your|the|into)\b/,
    /\bpay in \d with\b/,
    // Portuguese
    /\bsem juros\b/,
    /\bate \d{1,2} (?:meses|prestacoes)\b/,
    /\bsolicite\b/,
    /\bdescubra\b/,
    // French
    /\bsans frais\b/,
    /\bsans interets\b/,
    /\bjusqu\W?a \d{1,2} (?:mois|fois)\b/,
    /\bdemandez\b/,
    /\bdecouvrez\b/,
    // German
    /\bohne zinsen\b/,
    /\bzinsfrei\b/,
    /\bab 0\s*(?:euro|eur|%)/,
    /\bbis zu \d{1,2} (?:monate|monaten|raten)\b/,
    /\bjetzt (?:entdecken|beantragen|sichern)\b/,
    // Italian
    /\bsenza interessi\b/,
    /\bfino a \d{1,2} (?:mesi|rate)\b/,
    /\brichiedi(?:lo|la)?\b/,
    /\bscopri\b/
];

/**
 * Somebody being asked what they thought.
 *
 * A survey on its own is not money - "how did we do?" from a helpdesk belongs
 * exactly where it lands today. A survey about a PURCHASE is the other half of
 * that purchase, and the person looking for what they bought is the person it is
 * addressed to, so it belongs with it rather than under the parcels.
 */
const SURVEY_WORDS: readonly RegExp[] = [
    // English
    /\bsurveys?\b/,
    /\bquestionnaire\b/,
    /\brate your\b/,
    /\bhow did we do\b/,
    /\btell us what you think\b/,
    /\byour feedback on\b/,
    /\b(?:share|leave|give us) your feedback\b/,
    // Spanish
    /\bencuestas?\b/,
    /\b(?:tu|su) opinion\b/,
    /\bque te (?:ha parecido|parecio)\b/,
    /\bvalora tu (?:compra|pedido|experiencia)\b/,
    // Portuguese
    /\bpesquisa de satisfacao\b/,
    /\bsua opiniao\b/,
    // French
    /\bvotre avis\b/,
    /\benquete de satisfaction\b/,
    // German
    /\bumfragen?\b/,
    /\bihre meinung\b/,
    // Italian
    /\bsondaggio\b/,
    /\bla tua opinione\b/
];

/**
 * What a survey has to be about for it to be money.
 *
 * The bare nouns, which is what makes this different from `PURCHASE_WORDS`: a
 * survey says "tu experiencia de compra" and "how was your purchase", and what
 * it leaves out is exactly what that list is built from - the possessive and the
 * confirmation a receipt is written with. They are only ever read together with
 * a survey word, so a bare "compra" cannot file anything on its own.
 *
 * Whole words only, and never the "order" of "in order to": the word is also in
 * "border" and "reorder", "pago" in "pagoda", "kauf" in "Verkauf".
 *
 * Only the nouns no earlier list already answers for. A survey that names an
 * invoice, a factura or a pedido is decided by the billing and purchase words
 * above, with the same answer, before this is ever asked - carrying them here
 * too would claim a reach these words do not have.
 */
const PURCHASE_NOUNS =
    /\b(?:purchase|(?<!\bin )order|payment|compra|pago|achat|(?:ein)?kauf|acquist[oi])s?\b/;

/**
 * The same nouns, said to be the reader's own: behind a possessive, with room
 * for the one word a name puts between them - "your laptop purchase".
 *
 * What a word for credit needs beside it when nobody asked for an opinion. News
 * names credit and a purchase in one breath all day - "hipoteca para la compra
 * de vivienda", "secures financing for the purchase of" - and never says whose.
 */
const OWN_PURCHASE =
    /\b(?:your|tu|su|sua|seu|votre|ihr(?:e|en|em|er)?|tuo|tua)\s+(?:\S+\s+)?(?:purchase|order|payment|compra|pago|achat|(?:ein)?kauf|acquist[oi])s?\b/;

/**
 * Words that mean something is on its way, or that a record was issued.
 *
 * What is left of the transactional pile once money has been taken out of it: a
 * parcel, a booking, a statement. Nobody replies to these either, but none of
 * them is an answer to "what did I spend".
 */
const UPDATE_WORDS: readonly string[] = [
    "shipped",
    "out for delivery",
    "delivered",
    "tracking",
    "statement",
    "your booking",
    "itinerary",
    "ticket",
    "enviado",
    "en reparto",
    "entregado",
    "seguimiento",
    "tu reserva",
    "en aduanas",
    "livraison",
    "lieferung",
    "spedizione"
];

/**
 * Which tab a message belongs under.
 *
 * The order of the questions is the whole of the logic. Security first, because
 * a code from a shop is still a code and burying it under Promotions is what
 * makes somebody go looking for their mail in another client. Social next,
 * because those senders are unambiguous. Then money about to move, which is the
 * only mail with a deadline on it. Then the two that both look like bulk mail,
 * told apart by what they say. Everything else is somebody writing.
 */
export function categoriseMail(message: CategorisableMessage): MailCategory {
    const subject = flatten(message.subject);
    const words = `${subject} ${flatten(message.snippet)}`;
    const domain = domainOf(message.fromAddress);
    const headers = message.headers ?? {};

    // A code in the subject with a word beside it. The subject is where these
    // always are, because the whole point is to be readable without opening it.
    if (SECURITY_WORDS.some((word) => subject.includes(word))) return "security";
    if (bareCode(message.subject) && SECURITY_WORDS.some((word) => words.includes(word)))
        return "security";
    if (SECURE_LINK_WORDS.some((word) => subject.includes(word))) return "security";
    // And anything about the safety of an account rather than a code to type
    // into one: a leaked credential, a suspicious sign-in, a repository with a
    // secret in it. Read from the snippet as well as the subject, because these
    // are written as sentences rather than as headlines - "Action needed" says
    // nothing on its own, and the line under it says everything.
    if (SECURITY_ALERT_WORDS.some((word) => words.includes(word))) return "security";

    if (SOCIAL_DOMAINS.some((one) => domain === one || domain.endsWith(`.${one}`))) return "social";

    // Bulk mail: the sender said so, one way or another. What KIND of bulk mail
    // is then decided by what it says, and a message that says nothing either
    // way is an update rather than a promotion - a receipt misfiled under
    // Promotions is worse than an offer misfiled under Updates.
    const bulk =
        Boolean(headers["list-unsubscribe"]) ||
        Boolean(headers["list-id"]) ||
        /bulk|list|auto/i.test(headers["precedence"] ?? "") ||
        Boolean(headers["x-campaign-id"]) ||
        Boolean(headers["x-mailer-campaign"]);

    const promotional = PROMOTION_WORDS.some((word) => words.includes(word));
    const transactional = UPDATE_WORDS.some((word) => words.includes(word));
    const billed =
        BILLING_WORDS.some((word) => words.includes(word)) ||
        PAYMENT_FAILED.some((pattern) => pattern.test(words)) ||
        FINANCING.some((pattern) => pattern.test(words));
    // Money that already moved. Asked AFTER the parcel, because the two lists
    // overlap on exactly one word and it is the commonest one: "your order" and
    // "tu pedido" open a receipt and a shipping notice alike, and "your order
    // has shipped" is a parcel however it starts.
    const purchased =
        PURCHASE_WORDS.some((word) => words.includes(word)) ||
        PAYMENT_SETTLED.some((pattern) => pattern.test(words)) ||
        AMOUNT_CHARGED.test(words) ||
        CARD_ENDING.test(words);
    // A sender that only ever writes about money, writing one-to-one. Asked of
    // mail that is neither bulk nor selling anything: a processor's newsletter
    // carries a List-Unsubscribe and stays where bulk mail goes.
    const paymentSender =
        PAYMENT_SENDER_DOMAINS.some((one) => domain === one || domain.endsWith(`.${one}`)) ||
        PAYMENT_SENDER_LOCAL.test(localPartOf(message.fromAddress));
    // Credit somebody already has, and the two things that decide whether the
    // word is theirs: an advert's own language, and a survey about a purchase.
    const aboutPurchase = PURCHASE_NOUNS.test(words);
    const asksOpinion = SURVEY_WORDS.some((pattern) => pattern.test(words));
    const financing =
        FINANCING_MENTION.some((pattern) => pattern.test(words)) ||
        (FINANCING_NOUNS.some((pattern) => pattern.test(words)) &&
            (OWN_PURCHASE.test(words) || asksOpinion));
    const sellingCredit = FINANCING_OFFER.some((pattern) => pattern.test(words));
    const asksWhatYouThought = asksOpinion && aboutPurchase;

    // Money about to move comes before everything except a code, and before the
    // word that is selling something: half of these arrive dressed as an offer -
    // "your plan renews, and here is 20% off the annual one" - and the half a
    // reader needs is the renewal.
    //
    // Everything under it is asked twice: once for the messages that are only
    // transactional, and again at the bottom for the ones that are also selling
    // something. Between the two sits the offer, so a campaign that mentions a
    // ticket or a receipt on its way to selling a ticket stays in Promotions -
    // which is where it was before the purchase words were split out, and where
    // somebody looking for what they spent does not want it.
    if (billed) return "billing";
    if (transactional && !promotional) return "updates";
    if (purchased && !promotional) return "billing";
    if (paymentSender && !bulk && !promotional) return "billing";
    // Credit the reader has rather than credit being sold, and the survey that
    // follows a purchase. Both sit here, under the offer: a lender advertising
    // is still an advert, and a campaign that asks for an opinion on its way to
    // selling something is still a campaign.
    //
    // And both are asked of bulk mail only, which is the whole difference
    // between these two and the strong patterns above them. Those require a
    // possessive or a decision - "tu financiacion", "loan approved" - and a
    // person does not write either by accident. A bare noun is a word anybody
    // may use: a friend writing about the mortgage, a colleague about how the
    // project is financed, an architect asking what you thought of something you
    // bought. Those arrive with no list header, and Primary is where they stay.
    if (bulk && financing && !sellingCredit && !promotional) return "billing";
    if (bulk && asksWhatYouThought && !promotional) return "billing";
    if (bulk && promotional) return "promotions";
    if (bulk) return "updates";
    if (transactional) return "updates";
    if (purchased) return "billing";

    // Not bulk, nothing recognized - somebody wrote this.
    return "primary";
}

/**
 * Whether a subject carries a code somebody is meant to type. Four to eight
 * digits, or an upper-case run with a digit in it, standing on its own rather
 * than inside a word - an order number in a sentence is not one of these.
 *
 * The digit is required because an upper-case word on its own is a name far
 * more often than a code: lenders and shops write "Enhorabuena AURORA," and
 * "compra en TIENDA", and without it either subject counted as carrying a code -
 * which, with a sign-in phrase anywhere in the preview, filed the message under
 * the one tab that can be cleared up automatically.
 */
function bareCode(subject: string): boolean {
    return /(?:^|[\s:>-])(?:\d{4,8}|(?=[A-Z]*\d)[A-Z0-9]{6,8})(?:$|[\s.,)<-])/.test(subject);
}

/** The domain an address is at, lower case and with no trailing dot. */
function domainOf(address: string): string {
    const at = address.lastIndexOf("@");
    if (at < 0) return "";
    return address
        .slice(at + 1)
        .trim()
        .toLowerCase()
        .replace(/\.$/, "");
}

/** The part of an address before the last `@`, lower case. */
function localPartOf(address: string): string {
    const at = address.lastIndexOf("@");
    return at < 0 ? "" : address.slice(0, at).trim().toLowerCase();
}

/** Accents off, one space between words, lower case - so one entry in a list
 *  covers every way a phrase gets typed. */
function flatten(value: string): string {
    return value
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/\s+/g, " ")
        .trim();
}
