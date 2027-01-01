/** "Who is most likely to..." The two lists say the same things, in order. */

export const QUESTIONS: Readonly<Record<"en" | "es", readonly string[]>> = {
    en: [
        "fall asleep during a movie",
        "become famous",
        "get lost in their own town",
        "adopt ten cats",
        "laugh at the worst moment",
        "forget a birthday",
        "survive on a desert island",
        "talk to a stranger for an hour",
        "arrive late to their own party",
        "win a cooking contest",
        "cry at a cartoon",
        "spend everything in one day",
        "sing in the shower",
        "know a useless fact",
        "travel around the world",
        "start a business overnight",
        "eat dessert before dinner",
        "break their phone this week",
        "be nice to a spider",
        "plan a surprise"
    ],
    es: [
        "dormirse viendo una película",
        "hacerse famoso",
        "perderse en su propia ciudad",
        "adoptar diez gatos",
        "reírse en el peor momento",
        "olvidar un cumpleaños",
        "sobrevivir en una isla desierta",
        "hablar una hora con un desconocido",
        "llegar tarde a su propia fiesta",
        "ganar un concurso de cocina",
        "llorar con unos dibujos",
        "gastarlo todo en un día",
        "cantar en la ducha",
        "saber un dato inútil",
        "dar la vuelta al mundo",
        "montar un negocio de un día a otro",
        "comer el postre antes de cenar",
        "romper el móvil esta semana",
        "ser amable con una araña",
        "organizar una sorpresa"
    ]
};

export const QUESTION_COUNT = QUESTIONS.en.length;
