/** Wheels to start from, in the language of the screen. */

export const PRESET_IDS = ["names", "dares", "questions", "numbers"] as const;
export type PresetId = (typeof PRESET_IDS)[number];

const NUMBERS = Array.from({ length: 12 }, (_, index) => String(index + 1));

export const PRESETS: Readonly<Record<"en" | "es", Record<PresetId, readonly string[]>>> = {
    en: {
        names: ["Ana", "Ben", "Cleo", "Dan", "Eva", "Finn"],
        dares: [
            "Sing a chorus",
            "Do ten jumps",
            "Talk like a robot",
            "Tell a joke",
            "Copy an animal",
            "Dance for ten seconds",
            "Say a tongue twister",
            "Give a compliment"
        ],
        questions: [
            "Best vacation?",
            "Favorite meal?",
            "Worst haircut?",
            "First concert?",
            "Dream job as a child?",
            "A hidden talent?"
        ],
        numbers: NUMBERS
    },
    es: {
        names: ["Ana", "Bruno", "Carla", "Diego", "Elena", "Fran"],
        dares: [
            "Canta un estribillo",
            "Da diez saltos",
            "Habla como un robot",
            "Cuenta un chiste",
            "Imita a un animal",
            "Baila diez segundos",
            "Di un trabalenguas",
            "Di un cumplido"
        ],
        questions: [
            "¿Tus mejores vacaciones?",
            "¿Comida favorita?",
            "¿Tu peor corte de pelo?",
            "¿Primer concierto?",
            "¿Qué querías ser de peque?",
            "¿Un talento oculto?"
        ],
        numbers: NUMBERS
    }
};
