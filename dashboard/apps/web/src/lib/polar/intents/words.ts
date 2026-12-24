/**
 * The words the intent detector (`detect.ts`) reads, per language. A language
 * is an entry here, never a branch in the detector: each pattern names the
 * capture it expects (`text`, `lang`, `place`, `rest`), and the detector only
 * ever asks for those.
 *
 * Patterns are matched against the question folded (`fold`): lower case, no
 * accents, no surrounding punctuation, single spaces. Write them folded.
 *
 * Calculations - sums, percentages, units, currencies, the time somewhere and
 * spans of days - are read by `@polaris/core`'s calculator, whose words live
 * in `messages/<locale>/calculator.json`. What is here only takes off the
 * phrasing around such a question ("what is", "cuanto es") so the calculator
 * sees the expression.
 */

export interface IntentWords {
    /** "translate X to Y": `text` and `lang`. */
    readonly translateTo: readonly RegExp[];
    /** "translate X", with no language: `text`. */
    readonly translate: readonly RegExp[];
    /** "weather in X": `place`. */
    readonly weather: readonly RegExp[];
    /** Phrasing in front of a calculation, removed before it is read: `rest`. */
    readonly calcLead: readonly RegExp[];
    /** Rewrites to the calculator's own phrasing, applied in order. */
    readonly calcRewrite: readonly (readonly [RegExp, string])[];
    /** Words that point at something said before ("this", "eso"): a question
     *  with one of them needs the conversation, so it is never answered here. */
    readonly deictic: RegExp;
    /** Words that mark a question as being about code or a file. */
    readonly code: RegExp;
    /** Words that suggest a widget question this file could not read: sent to
     *  the light tier instead of straight to the full model. */
    readonly cues: RegExp;
}

export const INTENT_WORDS: Readonly<Record<string, IntentWords>> = {
    en: {
        translateTo: [
            /^(?:please |can you |could you )?translate (?<text>.+?) (?:to|into) (?<lang>[a-z ]+?)(?: please)?$/,
            /^how (?:do you|do i|would you|to) say (?<text>.+?) in (?<lang>[a-z ]+?)$/,
            /^what is (?<text>.+?) in (?<lang>[a-z ]+?)$/
        ],
        translate: [/^(?:please |can you |could you )?translate (?<text>.+?)(?: please)?$/],
        weather: [
            /^(?:what(?:'s| is) the |how(?:'s| is) the )?(?:weather|forecast|weather forecast) (?:like )?(?:in|for|at) (?<place>.+?)(?: today| now| this week)?$/,
            /^(?:is it|will it) (?:raining|rain|snowing|snow|sunny|cold|hot) (?:in|at) (?<place>.+?)(?: today| now| tomorrow)?$/,
            /^(?!(?:how|what|whats|is|it|its|the|a|an|this|that|our|my|your|today|todays|tomorrow|tomorrows|current|nice|good|great|lovely|beautiful|bad|awful|terrible|horrible|crazy|weird|strange|cold|hot|warm|wet|rainy|sunny|cloudy|stormy|such|so|perfect|fine|amazing|gorgeous|miserable|typical)\b)(?<place>[a-z][^?]*?) weather$/
        ],
        calcLead: [
            /^(?:what(?:'s| is)|how much is|how many is|calculate|compute|convert|solve) (?<rest>.+)$/,
            /^what time is it (?<rest>in .+)$/
        ],
        calcRewrite: [
            [/^(in .+)$/, "time $1"],
            [/ to (?=[a-z$€£¥])/g, " in "]
        ],
        deictic: /\b(this|that|these|those|it|above|below|previous|last one)\b/,
        code: /\b(function|method|class|code|script|file|snippet|program|query|component|module|regex|sql|json|yaml)\b/,
        cues: /\b(weather|forecast|temperature|rain|raining|snow|snowing|windy|wind|sunny|what time|time in|convert|how much|how many|exchange rate|translate|how do you say)\b/
    },
    es: {
        translateTo: [
            /^(?:por favor )?(?:traduce|traduceme|traducir|traduzca|pasa|pasame) (?<text>.+?) (?:al|a|en) (?<lang>[a-z ]+?)(?: por favor)?$/,
            /^como se dice (?<text>.+?) en (?<lang>[a-z ]+?)$/,
            /^que (?:es|significa) (?<text>.+?) en (?<lang>[a-z ]+?)$/
        ],
        translate: [/^(?:por favor )?(?:traduce|traduceme|traducir|traduzca) (?<text>.+?)(?: por favor)?$/],
        weather: [
            /^(?:que |como )?(?:tiempo|clima) (?:hace |hay )?(?:en|para) (?<place>.+?)(?: hoy| ahora| esta semana| manana)?$/,
            /^(?:el )?(?:tiempo|clima|pronostico)(?: del tiempo)? (?:en|de|para) (?<place>.+?)(?: hoy| ahora| esta semana)?$/,
            /^(?:llueve|llovera|nieva|hace frio|hace calor) en (?<place>.+?)(?: hoy| ahora| manana)?$/
        ],
        calcLead: [
            /^(?:cuanto es|cuanto son|cuantos son|cuantas son|calcula|calcular|convierte|convertir|pasa|resuelve) (?<rest>.+)$/,
            /^que hora es (?<rest>en .+)$/
        ],
        calcRewrite: [
            [/^(en .+)$/, "hora $1"],
            [/ a (?=[a-z$€£¥])/g, " en "]
        ],
        deictic: /\b(esto|eso|este|esta|estos|estas|ese|esa|aquello|lo anterior|lo de arriba|anterior)\b/,
        code: /\b(funcion|metodo|clase|codigo|script|archivo|fichero|programa|consulta|componente|modulo|regex|sql|json|yaml)\b/,
        cues: /\b(tiempo|clima|temperatura|llueve|lloviendo|llovera|nieva|viento|que hora|hora en|convierte|cuanto|cuantos|cuantas|tipo de cambio|traduce|traducir|como se dice)\b/
    }
};
