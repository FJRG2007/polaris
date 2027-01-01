/**
 * The words that decide whether a step of Polar on a computer asks first, read
 * by the chat (the card) and by the computer itself. No imports: the desktop
 * app takes this file as it is.
 */

/** Lowercase, Latin accents dropped, full-width forms folded. Kana and Hangul
 *  stay composed, so their words still match. */
export function normalizeWords(value: string): string {
    return value.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").normalize("NFC").toLowerCase();
}

/** Money, sending, removing or agreeing: en, es, fr, de, it, pt, nl, pl. */
const RISKY = new RegExp(
    `\\b(${[
        "buy|purchase|pay|order|checkout|subscribe|send|reply all|delete|remove|erase|discard|format|accept|agree|submit|confirm|publish|post|transfer|sign|install|uninstall",
        "comprar|pagar|pedir|enviar|eliminar|borrar|quitar|descartar|aceptar|publicar|transferir|confirmar|firmar|instalar|desinstalar",
        "acheter|payer|commander|envoyer|supprimer|effacer|retirer|accepter|confirmer|publier|virer|signer|installer|desinstaller|valider",
        "kaufen|bestellen|bezahlen|senden|absenden|loschen|entfernen|verwerfen|akzeptieren|zustimmen|bestatigen|veroffentlichen|uberweisen|unterschreiben|installieren|deinstallieren",
        "compra|acquista|paga|ordina|invia|elimina|cancella|rimuovi|accetta|conferma|pubblica|trasferisci|firma|installa|disinstalla",
        "excluir|apagar|remover|aceitar|assinar",
        "kopen|betalen|verzenden|versturen|verwijderen|wissen|accepteren|bevestigen|publiceren|overmaken|ondertekenen|installeren",
        "kup|zaplac|zamow|wyslij|usun|skasuj|akceptuj|zaakceptuj|potwierdz|opublikuj|przelej|podpisz|zainstaluj|odinstaluj"
    ].join("|")})\\b`
);

/** Japanese, Chinese and Korean have no spaces to bound a word by. */
const RISKY_CJK =
    /購入|支払|注文|送信|削除|同意|承認|確認|公開|振込|署名|インストール|购买|購買|支付|付款|下单|下單|发送|發送|送出|删除|刪除|接受|确认|確認|提交|发布|發布|转账|轉帳|签名|簽名|安装|安裝|구매|결제|주문|보내기|전송|삭제|동의|수락|확인|게시|이체|서명|설치/;

/** What lets something happen on a permission card. */
const ALLOW =
    /\b(allow|approve|authorize|permitir|aprobar|autorizar|autoriser|approuver|erlauben|zulassen|genehmigen|consenti|approva|autorizza|aprovar|toestaan|goedkeuren|zezwol|zatwierdz)/;
const ALLOW_CJK = /許可|承認|允许|允許|批准|허용|승인/;

export function isRiskyWords(value: string): boolean {
    const words = normalizeWords(value);
    return RISKY.test(words) || RISKY_CJK.test(words);
}

export function isAllowWords(value: string): boolean {
    const words = normalizeWords(value);
    return ALLOW.test(words) || ALLOW_CJK.test(words);
}

const SEARCH = /\b(search|find|buscar|busqueda|rechercher|recherche|suchen|suche|cerca|ricerca|pesquisar|pesquisa|procurar|zoeken|szukaj|wyszukaj)\b|検索|搜索|搜尋|검색/;
/** A browser's address bar; a field that merely asks for an address is not one. */
const ADDRESS_BAR =
    /address (and search )?bar|enter address|barra de direcciones|barre d'adresse|adressleiste|barra degli indirizzi|barra de endereco|adresbalk|pasek adresu|アドレス|地址栏|網址列|주소창/;
const FIELD_ROLES: ReadonlySet<string> = new Set(["edit", "combobox", "document"]);
const MESSAGE = /\b(message|mensaje|reply|responder|respuesta|chat|comment|comentario|nachricht|messaggio|mensagem|bericht|wiadomosc)\b/;

/** An element as a look names it. */
export interface NamedElement {
    readonly role: string;
    readonly name: string;
}

/** Where Enter only searches or goes somewhere. */
export function isSearchField(element: NamedElement): boolean {
    const name = normalizeWords(element.name);
    return FIELD_ROLES.has(element.role) && (SEARCH.test(name) || ADDRESS_BAR.test(name)) && !MESSAGE.test(name);
}

/** A document or editor, where Enter is a new line. */
export function isEditor(element: NamedElement): boolean {
    return element.role === "document" && !MESSAGE.test(normalizeWords(element.name));
}
