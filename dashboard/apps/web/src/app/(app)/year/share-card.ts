/** A recap picture drawn on a canvas: a title, then either rows of totals or the character. */

export interface CardContent {
    readonly filename: string;
    readonly title: string;
    readonly colors: readonly [string, string];
    readonly rows: readonly { readonly label: string; readonly value: string }[];
    /** The character's SVG markup, for the type's card. */
    readonly art?: string;
    readonly headline?: string;
    readonly caption?: string;
}

const WIDTH = 1080;
const HEIGHT = 1350;
const FONT = "system-ui, -apple-system, 'Segoe UI', sans-serif";

function load(svg: string): Promise<HTMLImageElement> {
    return new Promise((resolve, reject) => {
        const image = new Image();
        image.onload = () => resolve(image);
        image.onerror = () => reject(new Error("the character did not draw"));
        image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
    });
}

export async function drawCard(card: CardContent): Promise<File> {
    const canvas = document.createElement("canvas");
    canvas.width = WIDTH;
    canvas.height = HEIGHT;
    const draw = canvas.getContext("2d");
    if (!draw) throw new Error("this browser draws no pictures");

    const background = draw.createLinearGradient(0, 0, WIDTH, HEIGHT);
    background.addColorStop(0, card.colors[0]);
    background.addColorStop(1, card.colors[1]);
    draw.fillStyle = background;
    draw.fillRect(0, 0, WIDTH, HEIGHT);
    // Darkened so white text stays readable on the lightest pair of colors.
    draw.fillStyle = "rgba(10, 8, 24, 0.55)";
    draw.fillRect(0, 0, WIDTH, HEIGHT);

    draw.fillStyle = "#ffffff";
    draw.textAlign = "center";
    draw.font = `700 72px ${FONT}`;
    draw.fillText(card.title, WIDTH / 2, 150, WIDTH - 120);

    if (card.art) {
        const art = await load(card.art);
        draw.drawImage(art, WIDTH / 2 - 340, 230, 680, 680);
        draw.font = `800 96px ${FONT}`;
        draw.fillText(card.headline ?? "", WIDTH / 2, 1040, WIDTH - 120);
        draw.font = `400 44px ${FONT}`;
        draw.fillText(card.caption ?? "", WIDTH / 2, 1130, WIDTH - 120);
    } else {
        const rows = card.rows.slice(0, 5);
        const step = 1020 / Math.max(rows.length, 1);
        rows.forEach((row, index) => {
            const top = 240 + step * index;
            draw.font = `800 110px ${FONT}`;
            draw.fillText(row.value, WIDTH / 2, top + 100, WIDTH - 120);
            draw.font = `400 40px ${FONT}`;
            draw.fillText(row.label, WIDTH / 2, top + 160, WIDTH - 120);
        });
    }

    draw.font = `600 34px ${FONT}`;
    draw.fillText("Polaris", WIDTH / 2, HEIGHT - 50);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, "image/png"));
    if (!blob) throw new Error("the picture was not written");
    return new File([blob], card.filename, { type: "image/png" });
}
