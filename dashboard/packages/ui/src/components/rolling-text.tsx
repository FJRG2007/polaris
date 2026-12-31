/**
 * A line whose digits roll to their new value. Only the digits move; a screen
 * reader is given the plain sentence.
 */

const DIGITS = "0123456789";

export function RollingText({ text }: { text: string }) {
    const chars = [...text];
    return (
        <span data-slot="rolling-text">
            <span className="sr-only">{text}</span>
            <span aria-hidden className="inline-flex whitespace-pre">
                {chars.map((char, index) => {
                    // Keyed from the end, so the units keep their column when the number grows.
                    const key = chars.length - index;
                    if (!DIGITS.includes(char)) return <span key={key}>{char}</span>;
                    return (
                        <span key={key} className="inline-block h-[1.4em] overflow-hidden leading-[1.4em]">
                            <span
                                className="flex flex-col transition-transform duration-500 ease-out motion-reduce:transition-none"
                                style={{ transform: `translateY(${-Number(char) * 1.4}em)` }}
                            >
                                {[...DIGITS].map((digit) => (
                                    <span key={digit} className="h-[1.4em]">
                                        {digit}
                                    </span>
                                ))}
                            </span>
                        </span>
                    );
                })}
            </span>
        </span>
    );
}
