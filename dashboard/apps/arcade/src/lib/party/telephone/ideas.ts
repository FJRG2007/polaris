/** Sentences for whoever has none: offered while writing, and used for a page
 *  left blank. The two lists say the same things, in the same order. */

export const IDEAS: Readonly<Record<"en" | "es", readonly string[]>> = {
    en: [
        "A cat running a bakery",
        "An astronaut walking the dog",
        "A dragon afraid of candles",
        "Two penguins playing chess",
        "A robot learning to dance",
        "A shark at the dentist",
        "Grandma on a skateboard",
        "A snowman on the beach",
        "A wizard stuck in traffic",
        "An octopus washing dishes",
        "A giraffe in a tiny car",
        "The moon eating a sandwich",
        "A pirate who lost his map",
        "A frog giving a speech",
        "A dinosaur blowing out birthday candles",
        "A knight fighting a vacuum cleaner",
        "A whale in a bathtub",
        "A ghost doing the laundry",
        "A bee delivering mail",
        "A volcano with a cold"
    ],
    es: [
        "Un gato que lleva una panadería",
        "Un astronauta paseando al perro",
        "Un dragón con miedo a las velas",
        "Dos pingüinos jugando al ajedrez",
        "Un robot aprendiendo a bailar",
        "Un tiburón en el dentista",
        "La abuela en monopatín",
        "Un muñeco de nieve en la playa",
        "Un mago en un atasco",
        "Un pulpo fregando platos",
        "Una jirafa en un coche diminuto",
        "La luna comiendo un bocadillo",
        "Un pirata que perdió su mapa",
        "Una rana dando un discurso",
        "Un dinosaurio soplando las velas",
        "Un caballero contra una aspiradora",
        "Una ballena en la bañera",
        "Un fantasma haciendo la colada",
        "Una abeja repartiendo el correo",
        "Un volcán resfriado"
    ]
};

export const IDEA_COUNT = IDEAS.en.length;
