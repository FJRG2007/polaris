/**
 * Which tab a message belongs under.
 *
 * The cases are drawn from a real inbox, because that is the only way to tell
 * whether a categorizer is any use: the failure mode is not "it is wrong", it is
 * "it is wrong about the one message somebody was looking for".
 *
 * The security tab is held to a higher standard than the rest and tested hardest
 * here, because it is the only one with a consequence: a message put in it can
 * be cleared up automatically if its owner asked for that, so a false positive
 * costs somebody a real message.
 */

import { describe, expect, it } from "vitest";
import {
    categoriseMail,
    isDisposableSecurityMail,
    type CategorisableMessage
} from "./mailbox-category.js";

function message(over: Partial<CategorisableMessage> = {}): CategorisableMessage {
    return { subject: "", snippet: "", fromAddress: "", fromName: "", headers: null, ...over };
}

describe("codes and sign-ins", () => {
    it("knows one in every language it is likely to arrive in", () => {
        for (const subject of [
            "Your verification code is 449182",
            "Tu codigo de verificacion",
            "Tu código de verificación es 449182",
            "Confirma tu correo electrónico",
            "Reset your password",
            "Restablecer tu contraseña",
            "Nuevo inicio de sesión en tu cuenta",
            "Sign in to Polaris",
            "Your one-time passcode",
            "Code de vérification",
            "Bestätigungscode",
            "Codice di verifica",
            "Tu enlace seguro a Claude.ai está aquí",
            "Your sign-in link for Polaris",
            "Secure link to log in",
            "Votre lien de connexion",
            "Ihr Anmeldelink",
            "Il tuo link di accesso",
            "Seu link de acesso",
            "Password change request in Example App",
            "Forgot your password?",
            "Account recovery for your profile",
            "Solicitud de cambio de contraseña",
            "¿Olvidaste tu contraseña?",
            "Recupera tu cuenta: recuperar contraseña",
            "Mot de passe oublié",
            "Passwort vergessen?",
            "Password dimenticata",
            "Esqueceu sua senha?"
        ]) {
            expect(categoriseMail(message({ subject })), subject).toBe("security");
        }
    });

    it("beats every other tab, whoever sent it", () => {
        // A code from a shop is still a code, and burying it under Promotions is
        // what makes somebody go and read their mail somewhere else.
        expect(
            categoriseMail(
                message({
                    subject: "Your verification code",
                    fromAddress: "no-reply@shop.example",
                    snippet: "50% off everything this weekend",
                    headers: { "list-unsubscribe": "<https://shop.example/out>" }
                })
            )
        ).toBe("security");
    });

    it("does not take an order number for a code", () => {
        // The one that matters most: this message can be deleted automatically.
        expect(
            categoriseMail(
                message({
                    subject: "Tu pedido 123-4567890 ha sido enviado",
                    fromAddress: "envio@shop.example"
                })
            )
        ).toBe("updates");
        // An invoice is a bill rather than a record of one, so it sits with the
        // rest of what is about to be taken - but it is still not a code, which
        // is what this is checking.
        expect(
            categoriseMail(
                message({ subject: "Invoice 4471 is ready", fromAddress: "billing@shop.example" })
            )
        ).toBe("billing");
    });

    it("does not take a person mentioning a password for a code", () => {
        expect(
            categoriseMail(
                message({
                    subject: "Re: the wifi",
                    snippet: "I left the password on the fridge",
                    fromAddress: "ana@example.com"
                })
            )
        ).toBe("primary");
    });
});

describe("the other three", () => {
    it("knows a service talking about people", () => {
        for (const from of [
            "notify@facebookmail.com",
            "noreply@linkedin.com",
            "info@mail.notifications.instagram.com",
            "no-reply@discord.com"
        ]) {
            expect(
                categoriseMail(message({ subject: "Somebody replied", fromAddress: from })),
                from
            ).toBe("social");
        }
    });

    it("does not mistake a domain that merely ends in one", () => {
        // `notfacebook.com` is not Facebook, and a suffix match without the dot
        // would say it was.
        expect(categoriseMail(message({ subject: "hola", fromAddress: "a@notfacebook.com" }))).toBe(
            "primary"
        );
    });

    it("knows somebody selling something", () => {
        expect(
            categoriseMail(
                message({
                    subject: "Ahorra 100 € en tu verano mediterráneo",
                    fromAddress: "news@lastminute.com",
                    headers: { "list-unsubscribe": "<https://lastminute.com/out>" }
                })
            )
        ).toBe("promotions");
    });

    it("knows a transaction from an offer", () => {
        expect(
            categoriseMail(
                message({
                    subject: "Entregado: Sensor de puerta",
                    fromAddress: "envio@shop.example",
                    headers: { "list-unsubscribe": "<https://shop.example/out>" }
                })
            )
        ).toBe("updates");
    });

    it("files bulk mail that says nothing either way as an update", () => {
        // A receipt misfiled under Promotions is worse than an offer misfiled
        // under Updates: one is lost, the other is merely in the wrong place.
        expect(
            categoriseMail(
                message({
                    subject: "A note from us",
                    fromAddress: "hello@example.com",
                    headers: { "list-id": "<news.example.com>" }
                })
            )
        ).toBe("updates");
    });
});

describe("money that is about to move", () => {
    it("catches the reminder a payment plan sends before it takes anything", () => {
        // The one that started this: a card sends the dates of the next
        // installments, days before the first of them leaves the account.
        expect(
            categoriseMail(
                message({
                    subject: "AURORA, recuerda las fechas de los próximos pagos de tu compra",
                    snippet: "01/05/2027 · 02/05/2027 · 03/05/2027",
                    fromAddress: "noreply@pagos.example"
                })
            )
        ).toBe("billing");
    });

    it("catches a subscription renewing, in the languages a mailbox arrives in", () => {
        const subjects = [
            "Your subscription renews on 3 October",
            "Tu suscripción se renovará automáticamente",
            "Votre abonnement sera renouvelé",
            "Il tuo abbonamento si rinnova",
            "A sua assinatura será renovada"
        ];
        for (const subject of subjects) {
            expect(categoriseMail(message({ subject, fromAddress: "billing@example.com" }))).toBe(
                "billing"
            );
        }
    });

    it("catches a card that is about to fail, which is the one nobody wants to miss", () => {
        expect(
            categoriseMail(
                message({ subject: "Your card is expiring", fromAddress: "no-reply@example.com" })
            )
        ).toBe("billing");
        expect(
            categoriseMail(
                message({
                    subject: "Payment failed for your plan",
                    fromAddress: "no-reply@example.com"
                })
            )
        ).toBe("billing");
        expect(
            categoriseMail(
                message({
                    subject: "Tu prueba gratuita termina mañana",
                    fromAddress: "hi@example.com"
                })
            )
        ).toBe("billing");
    });

    it("takes an invoice, and leaves a receipt where it was", () => {
        // A demand and a record are not the same mail: one is worth reading
        // before the money moves and the other after.
        expect(
            categoriseMail(
                message({ subject: "Invoice 2026-114 is due", fromAddress: "a@b.example" })
            )
        ).toBe("billing");
        expect(
            categoriseMail(
                message({ subject: "Factura de septiembre", fromAddress: "a@b.example" })
            )
        ).toBe("billing");
        expect(
            categoriseMail(
                message({ subject: "Your order has shipped", fromAddress: "shop@example.com" })
            )
        ).toBe("updates");
        expect(
            categoriseMail(
                message({ subject: "Tu pedido va en reparto", fromAddress: "shop@example.com" })
            )
        ).toBe("updates");
    });

    it("wins over the offer wrapped around it", () => {
        // Half of these arrive dressed as a sale - "your plan renews, and here
        // is 20% off the annual one" - and the half that matters is the renewal.
        expect(
            categoriseMail(
                message({
                    subject: "Your plan renews soon - save 20% on annual",
                    fromAddress: "news@example.com",
                    headers: { "list-unsubscribe": "<mailto:no@example.com>" }
                })
            )
        ).toBe("billing");
    });

    it("still leaves a code alone, which expires sooner than any bill", () => {
        expect(
            categoriseMail(
                message({
                    subject: "Your verification code for your subscription",
                    fromAddress: "no-reply@example.com"
                })
            )
        ).toBe("security");
    });
    it("knows a trial about to bill, whoever is sending it", () => {
        // Stripe sends these on behalf of whoever is charging, so the sender says
        // nothing and the subject is all there is. The pattern is the tense: this
        // has not happened yet, and it is the last chance to stop it.
        expect(
            categoriseMail(
                message({
                    subject: "Your Acme trial ends soon",
                    snippet:
                        "Your free trial for Pro with Acme will end soon. You have an upcoming payment on January 9, 2027.",
                    fromAddress: "trial-ending+acct_000000000test@stripe.com",
                    headers: { "list-unsubscribe": "<https://example.invalid/u>" }
                })
            )
        ).toBe("billing");
    });
});

describe("what is left", () => {
    it("is a person writing", () => {
        expect(
            categoriseMail(
                message({
                    subject: "El proyecto",
                    snippet: "Tal y como nos comenta Ada, reenviamos el email de nuevo",
                    fromAddress: "maria@example.com",
                    fromName: "María García"
                })
            )
        ).toBe("primary");
    });

    it("is where anything unrecognized lands", () => {
        // Deliberate. A promotion in the main list is an annoyance; a colleague
        // behind a tab nobody opens is the feature doing harm.
        expect(categoriseMail(message({ subject: "???", fromAddress: "x@y.example" }))).toBe(
            "primary"
        );
        expect(categoriseMail(message())).toBe("primary");
    });
});

describe("mail about the safety of an account", () => {
    const message = (subject: string, snippet = "") => ({
        subject,
        snippet,
        fromAddress: "noreply@github.com",
        fromName: "GitHub",
        headers: null
    });

    it("lands under Security, not under Updates", () => {
        // The one that was reported: a secret-scanning alert read as ordinary
        // transactional mail and sat with the receipts.
        expect(categoriseMail(message("Action needed: Secrets detected in acme/rook"))).toBe(
            "security"
        );
        expect(categoriseMail(message("Security alert: unusual sign-in"))).toBe("security");
        expect(categoriseMail(message("Your account has been locked"))).toBe("security");
    });

    it("is read from the line under the subject too", () => {
        // "Action needed" says nothing on its own. What it is about is in the
        // snippet, which is where these are always written.
        expect(
            categoriseMail(
                message("Action needed", "Anyone with read access can view exposed secrets.")
            )
        ).toBe("security");
    });

    it("knows an account change said as news rather than as a warning", () => {
        // The commonest security mail there is, and the one that used to land in
        // Primary: nothing in it is worded as an alert. "Password Changed" is the
        // whole subject, and if it was not you, it is the most urgent mail of the
        // year.
        for (const subject of [
            "Example Games Password Changed",
            "Your password has been updated",
            "We have changed your password",
            "Your recovery email was changed",
            "New sign-in from Madrid",
            "Tu contrasena ha sido actualizada",
            "Cambio de contraseña en tu cuenta",
            "Sua senha foi alterada",
            "Votre mot de passe a été modifié",
            "Ihr Passwort wurde geändert",
            "La tua password è stata modificata"
        ]) {
            expect(categoriseMail(message(subject)), subject).toBe("security");
        }
    });

    it("never sweeps one of those, because it is the record", () => {
        // A code expires; the notice that somebody changed your password is the
        // evidence, and it has to still be there in a month.
        expect(isDisposableSecurityMail(message("Example Games Password Changed"))).toBe(false);
        expect(isDisposableSecurityMail(message("Your password has been updated"))).toBe(false);
    });

    it("never sweeps a password change or an account recovery in any language", () => {
        for (const subject of [
            "Bestätigung Ihrer Passwortänderung",
            "Passwort ändern",
            "Confirmation de changement de mot de passe",
            "Confirmação de alteração de senha",
            "Conferma cambio password",
            "Account recovery request for your account",
            "Someone started account recovery",
            "Recover your account",
            "Recuperación de cuenta",
            "Recuperar tu cuenta"
        ]) {
            expect(categoriseMail(message(subject)), subject).toBe("security");
            expect(isDisposableSecurityMail(message(subject)), subject).toBe(false);
        }
    });

    it("never sweeps a secure link that does not say it signs in", () => {
        for (const subject of [
            "Secure link to your statement",
            "Your secure link to view the document",
            "Tu enlace seguro a Claude.ai está aquí",
            "Votre lien sécurisé",
            "Ihr sicherer Link",
            "Il tuo link sicuro",
            "Seu link seguro"
        ]) {
            expect(categoriseMail(message(subject)), subject).toBe("security");
            expect(isDisposableSecurityMail(message(subject)), subject).toBe(false);
        }
        expect(isDisposableSecurityMail(message("Secure link to log in"))).toBe(true);
        expect(isDisposableSecurityMail(message("Your sign-in link for Polaris"))).toBe(true);
        expect(isDisposableSecurityMail(message("Forgot your password?"))).toBe(true);
    });

    it("is never swept, however old it gets", () => {
        // The whole reason the two halves are told apart: a code is worthless
        // within the hour, and this is the most important mail of somebody's
        // week.
        expect(
            isDisposableSecurityMail(message("Action needed: Secrets detected in acme/rook"))
        ).toBe(false);
        expect(isDisposableSecurityMail(message("Security alert: unusual sign-in"))).toBe(false);
    });

    it("still sweeps a code, which is what the clear-up is for", () => {
        expect(isDisposableSecurityMail(message("Your verification code is 402913"))).toBe(true);
        expect(isDisposableSecurityMail(message("Tu codigo de verificacion"))).toBe(true);
    });

    it("keeps a code that also carries an alert word", () => {
        // A message saying both is the dangerous one to guess at, so the answer
        // is the cautious one: it stays.
        expect(
            isDisposableSecurityMail(
                message("Your verification code", "We noticed suspicious activity on your account.")
            )
        ).toBe(false);
    });

    it("has nothing to say about ordinary mail", () => {
        expect(isDisposableSecurityMail(message("Lunch on Thursday"))).toBe(false);
    });
});

/**
 * The receipt, and why it was not being recognized.
 *
 * A Steam receipt says `Invoice`, `VAT` and `Total` - in its body, which the
 * categorizer never opens. All it gets is the subject, the snippet, the sender
 * and the headers, and the line anybody actually sees says "Thank you for your
 * recent transaction on Steam". Nothing in that is a billing word, so a purchase
 * landed under Updates beside a parcel and a service notice.
 *
 * The lists are written against what a receipt SAYS, not against who sent it -
 * there is no Steam in here, and adding a shop to Polaris must never mean adding
 * a line to a list.
 */
describe("a purchase, recognized by what it says", () => {
    const seen = (subject: string, snippet: string, from = "noreply@example.com") =>
        categoriseMail(message({ subject, snippet, fromAddress: from }));

    it("files the receipt that arrives with nothing but a thank-you", () => {
        // The real one, from the real address, with the snippet as it arrives.
        expect(
            seen(
                "Thank you for your Steam purchase!",
                "Hello someone Thank you for your recent transaction on Steam. To view the details, please visit https://store.steampowered.com/email/VATPurchaseReceipt",
                "noreply@steampowered.com"
            )
        ).toBe("billing");
    });

    it("files one in every language a receipt arrives in", () => {
        expect(seen("Confirmacion", "Gracias por tu compra")).toBe("billing");
        expect(seen("Recibo", "Pago recibido")).toBe("billing");
        expect(seen("Confirmation", "Merci pour votre commande")).toBe("billing");
        expect(seen("Bestellung", "Zahlung erhalten")).toBe("billing");
    });

    it("still leaves a parcel where a parcel belongs", () => {
        // The one place the two lists overlap, and the commonest word in both:
        // "your order" opens a receipt and a shipping notice alike.
        expect(seen("Your order has shipped", "It is on its way")).toBe("updates");
        expect(seen("Tu pedido va en reparto", "Llega hoy")).toBe("updates");
        expect(seen("Your parcel is out for delivery", "")).toBe("updates");
    });

    it("keeps a demand ahead of a record", () => {
        // A bill that has not been paid is still the more urgent of the two, and
        // it wins even when the message also reads like a receipt.
        expect(seen("Invoice 2026-114 is due", "Payment received for the previous one")).toBe(
            "billing"
        );
    });

    it("leaves a campaign that mentions one where a campaign belongs", () => {
        // Splitting the receipt words out of the transactional pile must not
        // move bulk mail that is plainly selling something: an offer on tickets
        // is an offer, and a sale that thanks you for a past purchase on its way
        // to the discount is still a sale.
        const bulk = (subject: string, snippet: string) =>
            categoriseMail(
                message({
                    subject,
                    snippet,
                    fromAddress: "news@shop.example",
                    headers: { "list-unsubscribe": "<https://shop.example/out>" }
                })
            );
        expect(bulk("Save 30% on your next ticket", "Book now, offer ends Sunday")).toBe(
            "promotions"
        );
        expect(bulk("20% off, just for you", "Thank you for your purchase last month")).toBe(
            "promotions"
        );
    });
});

describe("a lender's payment confirmation", () => {
    it("is money, not an update", () => {
        // "Paga en 4" is a lender's installment plan, and this is the message
        // that says a payment went through. It arrived under Updates, beside a
        // parcel, which is the tab for what is about to happen rather than for
        // what already cost something.
        expect(
            categoriseMail({
                subject: "Tu pago con Paga en 4 en TIENDA ha sido aceptado",
                snippet: "Tu pago con Paga en 4 en TIENDA ha sido aceptado. Importe 39,99 EUR",
                fromAddress: "noreply@pagos.example",
                fromName: "noreply",
                headers: {}
            })
        ).toBe("billing");
    });
});

describe("credit being arranged", () => {
    const lender = (subject: string, snippet = "") =>
        categoriseMail(message({ subject, snippet, fromAddress: "noreply@lender.example" }));

    it("files the lender's mail from a real inbox, with the empty preview it arrived with", () => {
        // Every one of these sat under Primary: no List-Unsubscribe, an HTML body
        // whose preview came out empty, and none of the billing words in the
        // subject. An approved application is the first of a schedule of payments.
        for (const subject of [
            "Enhorabuena AURORA, tu solicitud de financiación ha sido aprobada",
            "AURORA, estás a un paso de obtener tu financiación",
            "Información previa a tu solicitud de financiación",
            "Información precontractual de Ejemplobank enviada mediante Firmacert (000001-0001-000000000000042.par)",
            "Certificado Firmacert, Documentación pre-contractual transacción: 000001-0001-000000000000042.par."
        ]) {
            expect(lender(subject), subject).toBe("billing");
        }
    });

    it("files a decision in every language a lender writes in", () => {
        for (const subject of [
            "Your loan application has been approved",
            "Your mortgage offer is ready to sign",
            "Tu préstamo ha sido concedido",
            "Seu empréstimo foi aprovado",
            "Votre demande de prêt a été acceptée",
            "Ihr Kreditantrag wurde genehmigt",
            "La tua richiesta di finanziamento è stata approvata"
        ]) {
            expect(lender(subject), subject).toBe("billing");
        }
    });

    it("counts a refusal too, the way a refused payment counts", () => {
        expect(lender("Tu solicitud de préstamo ha sido denegada")).toBe("billing");
    });

    it("leaves a lender's advert with the adverts", () => {
        // The nouns on their own are what lenders sell with. Only the reader's
        // own credit, or one applied for or decided on, is money about to move.
        expect(
            categoriseMail(
                message({
                    subject: "Financiación al 0% en todos los portátiles",
                    snippet: "Oferta válida hasta el domingo",
                    fromAddress: "news@shop.example",
                    headers: { "list-unsubscribe": "<https://shop.example/out>" }
                })
            )
        ).toBe("promotions");
    });

    it("does not read a name in capitals as a code", () => {
        // "AURORA" is six upper-case letters standing on their own, which is the
        // shape of a code. With a sign-in phrase in the preview it put a lender's
        // approval under Security - the one tab that can be cleared up on its own.
        const approval = message({
            subject: "Enhorabuena AURORA, tu solicitud de financiación ha sido aprobada",
            snippet: "Inicia sesión en tu área de cliente para firmar el contrato",
            fromAddress: "noreply@lender.example"
        });
        expect(categoriseMail(approval)).toBe("billing");
        expect(isDisposableSecurityMail(approval)).toBe(false);
        // A code with a digit in it is still a code.
        expect(
            categoriseMail(
                message({ subject: "Your code: A7K2Q9", snippet: "Use it to sign in to Polaris" })
            )
        ).toBe("security");
    });
});

describe("mail about a purchase somebody financed", () => {
    /** The shape the lender's mailing list actually sends: a survey, a
     *  List-Unsubscribe, and the arrangement named in the subject. */
    const survey = (over: Partial<CategorisableMessage> = {}) =>
        categoriseMail(
            message({
                fromAddress: "experiencia@lender.example",
                fromName: "Ejemplobank",
                headers: { "list-unsubscribe": "<https://lender.example/baja>" },
                ...over
            })
        );

    it("files the survey about a financed purchase with the money, not with the parcels", () => {
        // Reported from a real inbox. No possessive, no decision, no receipt -
        // so every question missed it and it landed under Updates.
        expect(
            survey({
                subject:
                    "Financiación Ejemplobank en BAZAR. Tu opinión es muy importante para nosotros - Sólo serán 3 minutos",
                snippet: "Cuéntanos qué te ha parecido el proceso. Sólo serán 3 minutos."
            })
        ).toBe("billing");
    });

    it("knows credit named without a possessive, in the languages it arrives in", () => {
        for (const subject of [
            "Financiación Ejemplobank de tu compra en BAZAR",
            "Compra financiada en BAZAR",
            "Detalle del pago aplazado de tu compra",
            "Financing summary for your laptop purchase",
            "Your Pay in 3 balance at Bazar",
            "Financiamento da sua compra",
            "Paiement en 3 fois de votre achat",
            "Ratenzahlung für Ihren Einkauf",
            "Pagamento rateale del tuo acquisto"
        ]) {
            expect(survey({ subject }), subject).toBe("billing");
        }
    });

    it("files a survey about an order, whatever words the survey uses for it", () => {
        for (const subject of [
            "¿Qué te ha parecido tu experiencia de compra?",
            "Encuesta sobre tu pedido",
            "Rate your recent purchase",
            "Your feedback on order 45-2210",
            "Votre avis sur votre commande"
        ]) {
            expect(survey({ subject }), subject).toBe("billing");
        }
    });

    it("leaves a survey that is not about a purchase where it was", () => {
        // A helpdesk asking how it did is not money, and must not be filed as if
        // it were: the tab is what somebody spent, not everything they were asked.
        expect(
            survey({
                subject: "Encuesta de satisfacción sobre nuestra atención al cliente",
                snippet: "Cuéntanos cómo te atendimos"
            })
        ).toBe("updates");
        expect(
            survey({
                subject: "How did we do? Tell us what you think about our support",
                snippet: "Two questions, one minute"
            })
        ).toBe("updates");
    });

    it("leaves news that names credit, with no purchase and no survey, where it was", () => {
        // A digest uses the bare nouns all day. Without the purchase or a
        // question about it, the word is the news, not somebody's own credit.
        for (const [subject, snippet] of [
            ["El Euribor sube y encarece la hipoteca media", "Las claves de la semana"],
            ["Startup X closes $40M financing round", "This week in tech"],
            ["Proyecto financiado por la Unión Europea", "Boletín trimestral del proyecto"]
        ]) {
            expect(survey({ subject: subject!, snippet: snippet! }), subject).not.toBe("billing");
        }
    });

    it("leaves news that names credit and a purchase, but not whose, where it was", () => {
        for (const [subject, snippet] of [
            [
                "Hipoteca para la compra de vivienda: así afecta la subida del Euribor",
                "Las claves de la semana"
            ],
            ["Acme secures financing for the purchase of a new plant", "This week in business"]
        ]) {
            expect(survey({ subject: subject!, snippet: snippet! }), subject).toBe("updates");
        }
    });

    it("does not read ordinary newsletter phrasing as a survey", () => {
        // "rate your" inside "integrate your", and the soft words - experience,
        // feedback, valuation - that newsletters use without asking anything.
        for (const [subject, snippet] of [
            ["Integrate your payment provider in minutes", "Our new SDK is out"],
            ["Accelerate your payments with one API", "Now in the dashboard"],
            ["Mejora tu experiencia de compra con la nueva app", "Ya disponible"],
            ["Valoración de tu vivienda antes de la compra", "Guía para propietarios"],
            ["Thanks for your feedback - new payment options", "What changed this month"]
        ]) {
            expect(survey({ subject: subject!, snippet: snippet! }), subject).toBe("updates");
        }
    });

    it("leaves a shop's newsletter with a pay-later footer with the bulk mail", () => {
        for (const [subject, snippet] of [
            ["New arrivals are in", "Pay in 4 with Klarna at checkout"],
            ["Ya llegó la nueva colección", "Paga en 3 con PayPal"]
        ]) {
            expect(survey({ subject: subject!, snippet: snippet! }), subject).toBe("updates");
        }
    });

    it("reads the purchase nouns as whole words", () => {
        // "in order to", "border", "pagoda" and "Verkauf" are not a purchase.
        for (const [subject, snippet] of [
            ["Share your feedback", "In order to improve our service, two questions"],
            ["Tu opinión sobre la nueva ruta", "Visita guiada a la pagoda"],
            ["Ihre Meinung zählt", "Unser Verkaufsteam und die Border-Region"]
        ]) {
            expect(survey({ subject: subject!, snippet: snippet! }), subject).toBe("updates");
        }
        expect(survey({ subject: "Ihre Meinung zu Ihrem Einkauf" })).toBe("billing");
    });

    it("leaves a lender's advert with the adverts, even one that names no offer", () => {
        // The nouns are what lenders sell with, so an advert that mentions a
        // rate, a term or an application is still an advert.
        for (const [subject, snippet] of [
            ["Financiación al 0% TAE en tu próxima compra", "Solicítala en un minuto"],
            ["Descubre la financiación Ejemplobank", "Hasta 24 meses sin intereses"],
            ["Financing available on every laptop", "Apply now, as low as 0% APR"]
        ]) {
            expect(survey({ subject: subject!, snippet: snippet! }), subject).not.toBe("billing");
        }
    });

    it("knows an advert in the other four languages the nouns are written in", () => {
        // The nouns cover six languages, so the words that give an advert away
        // have to cover the same six: an advert nothing recognizes as one is
        // read as somebody's own credit.
        for (const [subject, snippet] of [
            ["Paiement en 3 fois sans frais", "Offre valable jusqu'à dimanche"],
            ["Ratenzahlung ab 0 Euro Anzahlung - jetzt entdecken", "Finanzieren Sie Ihren Einkauf"],
            ["Buy now, pay later with Klarna", "Split your total in 4, interest free"],
            ["Rateizzato senza interessi su tutto", "Scopri il finanziamento"],
            ["Financiamento sem juros", "Solicite já o seu"]
        ]) {
            expect(survey({ subject: subject!, snippet: snippet! }), subject).not.toBe("billing");
        }
    });

    it("leaves a person's own message alone, whatever noun they used", () => {
        // The bare nouns are words anybody may use, so they are read only on
        // mail that said it was bulk. A friend mentioning the mortgage, a
        // colleague asking how the purchase went: Primary, where they were.
        for (const [subject, snippet] of [
            ["Lo de la hipoteca", "¿Te va bien el jueves para ver la financiación del proyecto?"],
            ["Re: financing the new machines", "Can we talk on Thursday about how we finance it?"],
            ["¿Qué te pareció la compra?", "Cuéntanos, que estamos pensando en lo mismo"]
        ]) {
            expect(categoriseMail(message({ subject: subject!, snippet: snippet! })), subject).toBe(
                "primary"
            );
        }
    });

    it("leaves a campaign that mentions a purchase on its way to selling one", () => {
        expect(
            survey({
                subject: "Valora tu compra y llévate un 20% de descuento",
                snippet: "Oferta válida hasta el domingo"
            })
        ).toBe("promotions");
    });

    it("still files what it always did", () => {
        // The words that were already money stay money, and a parcel stays a
        // parcel: this rule sits under both.
        expect(
            survey({ subject: "Tu pedido ha sido enviado", snippet: "Seguimiento disponible" })
        ).toBe("updates");
        expect(
            survey({ subject: "Tu factura de octubre", snippet: "Importe pendiente 12,00 EUR" })
        ).toBe("billing");
    });
});

describe("a charge, a refund or a failed payment, from a processor or a merchant", () => {
    const seen = (
        subject: string,
        snippet: string,
        fromAddress: string,
        headers: Record<string, string> | null = null
    ) => categoriseMail(message({ subject, snippet, fromAddress, headers }));
    const newsletter = { "list-unsubscribe": "<https://example.invalid/unsubscribe>" };

    it("files the failed payment Stripe sends on a merchant's behalf, preview or not", () => {
        // BUG-0222: the reported message, with its card and account swapped for
        // fixture values. It landed in Primary whenever the preview was empty
        // or cut short before "subscription".
        const subject = "€180.00 payment to Example Merchant, Limited was unsuccessful";
        const from = "failed-payments+acct_000000000test@stripe.com";
        expect(seen(subject, "", from)).toBe("billing");
        expect(
            seen(
                subject,
                "We were unable to charge your Visa ending in 4242 for your Example Merchant, Limited subscription. Please update your billing information to continue your subscription.",
                from
            )
        ).toBe("billing");
    });

    it("knows a refused charge in every language it arrives in", () => {
        const from = "no-reply@shop.example";
        for (const subject of [
            "Your payment to Example Co failed",
            "Payment declined",
            "We couldn't charge your card",
            "Update your payment method",
            "Tu pago a Ejemplo SL ha sido rechazado",
            "No hemos podido cobrar tu cuota",
            "Actualiza tu método de pago",
            "Paiement refusé",
            "Échec du paiement",
            "Zahlung fehlgeschlagen",
            "Pagamento recusado",
            "Pagamento non riuscito"
        ]) {
            expect(seen(subject, "", from), subject).toBe("billing");
        }
    });

    it("knows an exact amount charged, refunded or paid", () => {
        expect(seen("You sent a payment of €25.00 EUR to Example Shop", "", "service@paypal.com")).toBe(
            "billing"
        );
        expect(seen("Refund of $12.50 issued", "", "help@shop.example")).toBe("billing");
        expect(seen("Cargo de 9,99 € en tu tarjeta", "", "avisos@banco.example")).toBe("billing");
        expect(seen("Aviso", "Tu tarjeta terminada en 4242 ha sido utilizada", "avisos@banco.example")).toBe(
            "billing"
        );
    });

    it("trusts a processor's one-to-one mail even when it says little", () => {
        expect(seen("Hello from Example Co", "", "receipts+acct_000000000test@stripe.com")).toBe(
            "billing"
        );
        expect(seen("Example App", "", "help@paddle.com")).toBe("billing");
        expect(seen("Documento", "", "facturacion@empresa.example")).toBe("billing");
    });

    it("leaves a processor's newsletter and a sale where they were", () => {
        expect(seen("Introducing Sessions 2027", "Join us in San Francisco", "news@stripe.com", newsletter)).toBe(
            "updates"
        );
        expect(seen("Stripe raises $600M in payments volume", "Read the story", "news@stripe.com", newsletter)).toBe(
            "updates"
        );
        expect(seen("$10.00 off every payment this week - sale", "Limited time offer", "deals@shop.example", newsletter)).toBe(
            "promotions"
        );
        expect(seen("Sign in to Stripe", "", "support@stripe.com")).toBe("security");
    });

    it("leaves people talking about money alone", () => {
        expect(seen("Re: dinner", "I paid for dinner, you owe me", "ana@example.com")).toBe("primary");
        expect(seen("Re: the server", "Unable to process the request, the backup failed", "ops@example.com")).toBe(
            "primary"
        );
    });
});
