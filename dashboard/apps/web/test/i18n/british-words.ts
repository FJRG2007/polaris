/**
 * The British spellings Polaris does not write, shared by the guard on the
 * English catalogs (`american-spelling.test.ts`) and the one on docs and code
 * comments (`american-english.test.ts`).
 */

/** British form -> what US English writes. Each also matches capitalized and in capitals. */
export const BRITISH: Record<string, string> = {
    colour: "color", colours: "colors", coloured: "colored", colouring: "coloring", colourful: "colorful",
    favourite: "favorite", favourites: "favorites", favour: "favor", favoured: "favored", favourable: "favorable",
    behaviour: "behavior", behaviours: "behaviors", behavioural: "behavioral", honour: "honor", honoured: "honored",
    labour: "labor", neighbour: "neighbor", neighbours: "neighbors", flavour: "flavor", humour: "humor", armour: "armor",
    harbour: "harbor", rumour: "rumor", endeavour: "endeavor", analyse: "analyze", analysed: "analyzed", analysing: "analyzing",
    centre: "center", centres: "centers", centred: "centered", metre: "meter", metres: "meters", kilometre: "kilometer",
    kilometres: "kilometers", litre: "liter", litres: "liters", theatre: "theater", fibre: "fiber",
    licence: "license", licences: "licenses", defence: "defense", offence: "offense", offences: "offenses", pretence: "pretense",
    cancelled: "canceled", cancelling: "canceling", travelled: "traveled", travelling: "traveling", traveller: "traveler",
    labelled: "labeled", labelling: "labeling", modelled: "modeled", modelling: "modeling", levelled: "leveled",
    signalled: "signaled", signalling: "signaling", fuelled: "fueled", totalled: "totaled", channelled: "channeled",
    tunnelled: "tunneled", marshalled: "marshaled", dialled: "dialed", dialling: "dialing", jewellery: "jewelry",
    catalogue: "catalog", catalogues: "catalogs", dialogue: "dialog", dialogues: "dialogs", analogue: "analog",
    grey: "gray", greyed: "grayed", greyscale: "grayscale", programme: "program", programmes: "programs",
    cheque: "check", cheques: "checks", judgement: "judgment", acknowledgement: "acknowledgment", ageing: "aging",
    aluminium: "aluminum", artefact: "artifact", artefacts: "artifacts", whilst: "while", amongst: "among",
    learnt: "learned", spelt: "spelled", enrol: "enroll", enrolment: "enrollment", fulfil: "fulfill", fulfilment: "fulfillment",
    skilful: "skillful", wilful: "willful", tyre: "tire", tyres: "tires", mould: "mold", cosy: "cozy", sceptical: "skeptical",
    manoeuvre: "maneuver", practise: "practice", practised: "practiced", postcode: "ZIP code", maths: "math",
    pavement: "sidewalk", focussed: "focused", orientated: "oriented", aeroplane: "airplane", speciality: "specialty",
    tick: "check", ticked: "checked", unticked: "unchecked", till: "register", "per cent": "percent",
    "recycle bin": "trash", "the bin": "the trash"
};

/** `-ise` words that keep their `s` in US English too. */
export const KEEPS_S = new Set(
    `
        advertise advertised advertises advertising exercise exercised exercises exercising surprise surprised
        surprises surprising compromise compromised compromises compromising revise revised revises revising supervise
        supervised supervises supervising televise televised promise promised promises promising raise raised raises
        raising arise arises arising rise rises rising noise noises poise poised praise praised praises praising
        precise imprecise concise wise otherwise likewise clockwise counterclockwise anticlockwise lengthwise expertise
        franchise franchises merchandise merchandising enterprise enterprises disguise disguised despise devise devised
        devises improvise improvised premise premises paradise cerise turquoise tortoise porpoise mortise treatise
        demise incise excise excised apprise comprise comprised comprises comprising chastise bruise bruised cruise
        cruises cruising cruiser cruisers sunrise sunrises moonrise reprise upraise appraise appraised appraiser raiser
        riser risers miser unwise streetwise edgewise crosswise stepwise pairwise bitwise piecewise guise anise valise
        chaise`
        .trim()
        .split(/\s+/)
);

/**
 * Words the UI list names that mean something else in prose about code: a
 * timer's tick, "till" for until, a mold that is not a bin.
 */
const UI_ONLY = new Set(["tick", "ticked", "unticked", "till", "the bin", "recycle bin", "pavement", "postcode", "mould"]);

/** Forms the catalog list does not carry, which docs and comments do reach for. */
const PROSE: Record<string, string> = {
    greyish: "grayish", greys: "grays", greying: "graying", enquiry: "inquiry", enquiries: "inquiries",
    enquire: "inquire", acknowledgements: "acknowledgments", judgements: "judgments", sombre: "somber",
    instalment: "installment", instalments: "installments", enrols: "enrolls", enrolments: "enrollments",
    fulfils: "fulfills", practising: "practicing", benefitted: "benefited", storeys: "stories",
    licenced: "licensed", licencing: "licensing", centring: "centering", sceptic: "skeptic"
};

/** `-ise` lookalikes that are not verbs taking `-ize`: names, nouns and typos of other words. */
const NOT_IZE = new Set(["eloise", "louise", "denise", "elise", "ellise", "advise", "advised", "advises", "advising", "adviser", "advisers", "disguises", "exercisable", "canceller", "cancellers"]);

/** The US spelling of one lowercase prose word, or null when it is not a British form. */
export function usSpelling(word: string): string | null {
    if (UI_ONLY.has(word)) return null;
    const known = Object.hasOwn(BRITISH, word) ? BRITISH[word] : Object.hasOwn(PROSE, word) ? PROSE[word] : undefined;
    if (known) return known;
    let m: RegExpExecArray | null;
    if ((m = /^(colo|behavio|favo|hono|neighbo|flavo|humo|rumo|armo|labo|endeavo|harbo|vapo|rigo|odo)ur(\w*)$/.exec(word))) return `${m[1]}r${m[2]}`;
    if ((m = /^(travel|model|label|signal|level|fuel|dial|total|channel|tunnel|funnel|counsel|unravel|marshal|cancel|jewel)l(ed|ing|er|ers|or|ors|ery)$/.exec(word)) && !NOT_IZE.has(word))
        return `${m[1]}${m[2]}`;
    if ((m = /^catalogu(e|es|ed|ing)$/.exec(word))) return { e: "catalog", es: "catalogs", ed: "cataloged", ing: "cataloging" }[m[1]] ?? null;
    if ((m = /^licenc(e|es|ed|ing)$/.exec(word))) return `licens${m[1]}`;
    if ((m = /^(analy|paraly)s(e|ed|ing|er|ers)$/.exec(word))) return `${m[1]}z${m[2]}`;
    if ((m = /^([a-z]{3,})is(e|ed|es|ing|ation|ations|ational|er|ers|able)$/.exec(word))) {
        if (KEEPS_S.has(word) || NOT_IZE.has(word) || word.endsWith("wise")) return null;
        if (/^(polar|crisis|analys|parenthes|synthes|hypothes|emphas)$/.test(`${m[1]}is`)) return null;
        return `${m[1]}iz${m[2]}`;
    }
    return null;
}
