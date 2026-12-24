/**
 * The stage behind the slides: shapes at three depths that drift on their own,
 * lean with the pointer or the tilt of the device (`--px` and `--py`, set by the
 * player) and turn a little with every slide. Transforms only.
 */

interface Shape {
    readonly look: string;
    readonly seconds: number;
}

const LAYERS: readonly { readonly depth: number; readonly shapes: readonly Shape[] }[] = [
    {
        depth: 8,
        shapes: [
            { look: "start-[-4rem] top-[8%] size-56 rounded-full bg-white/5", seconds: 17 },
            { look: "end-[-5rem] bottom-[6%] size-72 rounded-full bg-white/5", seconds: 23 }
        ]
    },
    {
        depth: 22,
        shapes: [
            { look: "end-[8%] top-[14%] size-24 rounded-3xl border-2 border-white/15", seconds: 13 },
            { look: "start-[10%] bottom-[18%] size-28 rounded-full border-8 border-white/10", seconds: 15 }
        ]
    },
    {
        depth: 44,
        shapes: [
            { look: "start-[18%] top-[22%] size-4 rounded-sm bg-white/30", seconds: 7 },
            { look: "end-[16%] top-[58%] size-3 rounded-full bg-white/40", seconds: 9 },
            { look: "start-[64%] top-[9%] size-2 rounded-full bg-white/50", seconds: 6 },
            { look: "start-[30%] bottom-[8%] size-5 rounded-full border-2 border-white/30", seconds: 11 }
        ]
    }
];

export function Stage({ turn }: { turn: number }) {
    return (
        <div aria-hidden className="pointer-events-none absolute inset-0 overflow-hidden">
            {LAYERS.map((layer, index) => (
                <div
                    key={layer.depth}
                    className="recap-layer absolute inset-0"
                    style={{
                        transform: `translate3d(calc(var(--px, 0) * ${layer.depth}px), calc(var(--py, 0) * ${layer.depth}px), 0) rotate(${turn * (index + 1) * 4}deg)`
                    }}
                >
                    {layer.shapes.map((shape) => (
                        <span
                            key={shape.look}
                            className={`recap-drift absolute ${shape.look}`}
                            style={{ animationDuration: `${shape.seconds}s` }}
                        />
                    ))}
                </div>
            ))}
        </div>
    );
}
