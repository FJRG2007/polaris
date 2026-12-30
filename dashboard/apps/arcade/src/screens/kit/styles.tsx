/** The kit's animations, shipped with the app so it needs nothing from the
 *  dashboard's stylesheet. All of them stop for whoever asked for less motion. */

const CSS = `
@keyframes kit-pop { 0% { opacity: 0; transform: scale(.6) } 70% { opacity: 1; transform: scale(1.08) } 100% { opacity: 1; transform: scale(1) } }
@keyframes kit-rise { from { opacity: 0; transform: translateY(1.5rem) } to { opacity: 1; transform: none } }
@keyframes kit-deal { from { opacity: 0; transform: translateY(-4rem) rotate(-12deg) scale(.7) } to { opacity: 1; transform: none } }
@keyframes kit-slide { from { opacity: 0; transform: translateY(-.6rem) } to { opacity: 1; transform: none } }
@keyframes kit-drop { 0% { transform: translateY(var(--kit-from)) } 60% { transform: translateY(0) } 75% { transform: translateY(-22px) } 88% { transform: translateY(0) } 94% { transform: translateY(-6px) } 100% { transform: translateY(0) } }
@keyframes kit-draw { from { stroke-dashoffset: 1 } to { stroke-dashoffset: 0 } }
@keyframes kit-glow { 0%, 100% { opacity: .35 } 50% { opacity: 1 } }
@keyframes kit-bob { 0%, 100% { transform: translateY(0) } 50% { transform: translateY(-8%) } }
@keyframes kit-hover { 0%, 100% { transform: translateY(0) } 50% { transform: translateY(-7px) } }
@keyframes kit-fall { 0% { transform: translate3d(0, -10vh, 0) rotate(0) } 100% { transform: translate3d(var(--kit-drift), 110vh, 0) rotate(720deg) } }
@keyframes kit-shake { 0%, 100% { transform: none } 25% { transform: translateX(-6px) } 75% { transform: translateX(6px) } }
@keyframes kit-mark { 0% { opacity: 0; transform: scale(.2) } 70% { opacity: 1; transform: scale(1.25) } 100% { opacity: 1; transform: scale(1) } }
@keyframes kit-boom { 0% { opacity: 0; transform: scale(.2) } 10% { opacity: 1 } 100% { opacity: 0; transform: scale(1.7) } }
@keyframes kit-droplet { 0% { opacity: 0; transform: translate(0, 0) } 15% { opacity: 1 } 60% { opacity: 1; transform: translate(var(--kit-drift), -55px) } 100% { opacity: 0; transform: translate(var(--kit-drift), 5px) } }
@keyframes kit-sinking { 0% { transform: none } 25% { transform: translateY(-10px) rotate(3deg) } 55% { transform: translateY(14px) rotate(-4deg) scale(.94) } 100% { transform: none } }
@keyframes kit-torpedo { 0% { opacity: 1; transform: translateX(var(--kit-from)) } 92% { opacity: 1; transform: none } 100% { opacity: 0; transform: none } }
@keyframes kit-bomb { 0% { opacity: 0; transform: translateY(-600px) scale(2) } 15% { opacity: 1 } 90% { opacity: 1; transform: none } 100% { opacity: 0 } }
@keyframes kit-ping { 0% { opacity: 1; transform: scale(.1) } 100% { opacity: 0; transform: scale(1) } }
@keyframes kit-sweep { 0% { opacity: 1; transform: rotate(0) } 85% { opacity: 1 } 100% { opacity: 0; transform: rotate(720deg) } }
@keyframes kit-float { 0% { opacity: 0; transform: translateY(0) scale(.6) } 10% { opacity: 1; transform: translateY(-2rem) scale(1.1) } 80% { opacity: 1 } 100% { opacity: 0; transform: translateY(-45vh) scale(1) } }
.kit-mark, .kit-boom, .kit-sinking { transform-box: fill-box; transform-origin: center }
.kit-mark { animation: kit-mark .4s ease-out both }
.kit-boom { animation: kit-boom .7s ease-out both }
.kit-droplet { animation: kit-droplet .7s ease-in-out both }
.kit-sinking { animation: kit-sinking 1.4s ease-in-out both }
.kit-torpedo { animation: kit-torpedo .7s linear both }
.kit-bomb { animation: kit-bomb .6s ease-in both }
.kit-ping { animation: kit-ping 1s ease-out both }
.kit-sweep { animation: kit-sweep 1.4s linear both }
.kit-float { animation: kit-float 3s ease-out both }
.kit-pop { animation: kit-pop .45s cubic-bezier(.2,.8,.3,1.2) both }
.kit-rise { animation: kit-rise .45s ease-out both }
.kit-deal { animation: kit-deal .35s ease-out both }
.kit-slide { animation: kit-slide .3s ease-out both }
.kit-drop { animation: kit-drop .65s cubic-bezier(.45,0,.9,.6) both }
.kit-draw { stroke-dasharray: 1; animation: kit-draw .4s ease-out both }
.kit-glow { animation: kit-glow 1s ease-in-out infinite both }
.kit-bob { animation: kit-bob 1.6s ease-in-out infinite }
.kit-hover { animation: kit-hover 1.2s ease-in-out infinite }
.kit-shake { animation: kit-shake .4s ease-in-out 2 }
.kit-confetti { animation: kit-fall linear both }
.kit-lift { transition: transform .18s ease, box-shadow .18s ease }
.kit-lift:hover, .kit-lift:focus-within { transform: translateY(-4px); box-shadow: 0 12px 28px rgb(0 0 0 / .3) }
.kit-root button:not([aria-disabled="true"]):not(:disabled):active, .kit-root a:active { transform: scale(.96) }
@media (prefers-reduced-motion: reduce) {
    [class*="kit-"], .kit-root button, .kit-root a { animation: none !important; transition: none !important }
    .kit-confetti { display: none }
}
`;

export function KitStyles() {
    return <style>{CSS}</style>;
}
