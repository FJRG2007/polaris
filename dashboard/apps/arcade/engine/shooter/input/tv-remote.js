// The TV's own remote as a controller, for a city opened on a television (`?screen=tv`). The d-pad and OK become a
// pad in the W3C standard layout, so gamepad-controls.js drives the game, the start screen and the menu with it as it
// does with any other: up and down go forward and back (the gas and the brake at a wheel), left and right turn, OK is
// the pad's A. Back opens the menu, or goes one page back in it; where it has nothing left to do it is left unhandled,
// and the TV app takes it as "leave" (ShowActivity).
//
// Keys are read by `key`, not `code`: a television's remote often reports no `code` at all, which is why the
// keyboard controls never answered it.

const AXES = 4;
const BUTTONS = 17;
// A press is held at least this long: a slow television can get the key up before its next frame reads the key down
const MIN_PRESS_MS = 120;
// No browser pad has a negative index, so the remote is never taken for one
const REMOTE_INDEX = -2;

const KEYS = new Map([
    ['ArrowUp', 'up'], ['ArrowDown', 'down'], ['ArrowLeft', 'left'], ['ArrowRight', 'right'],
    ['Enter', 'ok'], ['Select', 'ok']
]);
const BACK_KEYS = new Set(['GoBack', 'BrowserBack']);
const MENU_KEYS = new Set(['ContextMenu', 'Menu']);
const DRIVING = new Set(['car', 'cyclist']);

/**
 * The pad the held directions make. In a menu they are the d-pad; in the city they are the stick, and at a wheel the
 * triggers too.
 */
function remoteFrame(held, { menu = false, mode = 'car', use = false } = {}) {
    const axes = new Array(AXES).fill(0);
    const values = new Array(BUTTONS).fill(0);
    const on = (name) => (held.has(name) ? 1 : 0);
    if (menu) {
        values[12] = on('up');
        values[13] = on('down');
        values[14] = on('left');
        values[15] = on('right');
    } else {
        axes[0] = on('right') - on('left');
        axes[1] = on('down') - on('up');
        if (DRIVING.has(mode)) {
            values[7] = on('up');
            values[6] = on('down');
        }
    }
    // OK gets in or out while the screen offers it (`use`), and jumps otherwise
    values[!menu && use ? 3 : 0] = on('ok');
    return { axes, buttons: values.map((value) => ({ value, pressed: value > 0.5, touched: value > 0 })) };
}

class TvRemote {
    /**
     * @param {object} options
     * @param {boolean} options.enabled  whether the page is on a television
     * @param {() => {menu: boolean, mode: string}} [options.context]  what the directions mean right now
     * @param {(key: 'back' | 'menu') => boolean} [options.onSystemKey]  false when there was nothing to do
     * @param {() => string} [options.name]  what the pad is called on screen
     */
    constructor({ enabled, context = null, onSystemKey = null, name = () => 'TV remote', win = window } = {}) {
        this.name = name;
        this.enabled = Boolean(enabled);
        this.context = context;
        this.onSystemKey = onSystemKey;
        this.held = new Map();
        this.released = new Set();
        this.stamp = 0;
        if (!this.enabled) return;
        win.addEventListener('keydown', (event) => this.key(event, true), true);
        win.addEventListener('keyup', (event) => this.key(event, false), true);
        win.addEventListener('blur', () => this.clear());
    }

    key(event, down) {
        const name = KEYS.get(event.key);
        const system = BACK_KEYS.has(event.key) ? 'back' : MENU_KEYS.has(event.key) ? 'menu' : null;
        if (!name && !system) return;
        if (system) {
            // Back arrives as a lone keydown from the TV app
            if (down && this.onSystemKey?.(system)) {
                event.preventDefault();
                event.stopImmediatePropagation();
            }
            return;
        }
        // While the city loads nothing reads the pad, and a focused Reload button still takes OK itself
        // The failure screen's Reload button is the browser's to press
        if (!this.context || event.target?.closest?.('.loader-error-box')) return;
        event.preventDefault();
        event.stopImmediatePropagation();
        if (down) {
            this.released.delete(name);
            if (!this.held.has(name)) this.held.set(name, performance.now());
        } else if (this.held.has(name)) this.released.add(name);
        this.stamp++;
    }

    clear() {
        this.held.clear();
        this.released.clear();
        this.stamp++;
    }

    /** The pad as it stands, or null off a television and until the city can be played. */
    read(now = performance.now()) {
        if (!this.enabled || !this.context) return null;
        for (const name of this.released) {
            if (now - this.held.get(name) < MIN_PRESS_MS) continue;
            this.held.delete(name);
            this.released.delete(name);
        }
        const { axes, buttons } = remoteFrame(this.held, this.context());
        return { id: this.name(), index: REMOTE_INDEX, mapping: 'standard', connected: true, timestamp: this.stamp, axes, buttons };
    }

    /** Whether a key of the remote is down. */
    get active() {
        return this.held.size > 0;
    }
}

/** The phone's pad with the remote's keys laid over it, so the remote still works while a phone plays. */
function withRemote(pad, remote) {
    if (!remote) return pad;
    return {
        id: pad.id,
        index: pad.index,
        mapping: pad.mapping,
        connected: pad.connected,
        timestamp: Math.max(pad.timestamp, remote.timestamp),
        vibrationActuator: pad.vibrationActuator,
        axes: pad.axes.map((value, i) => (remote.axes[i] !== 0 ? remote.axes[i] : value)),
        buttons: pad.buttons.map((button, i) => (remote.buttons[i].pressed ? remote.buttons[i] : button))
    };
}

export { REMOTE_INDEX, TvRemote, remoteFrame, withRemote };
