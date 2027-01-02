// Who took down whom: a few lines under the wanted level, each gone after a few seconds. A line is
// `{ k, v, w, a, out }`: who did it and to whom (a player's id, 'police', 'gunman' or nobody), with what (a weapon's id,
// 'melee', 'vehicle', 'blast' or 'zone'), who helped, and whether they are out for good.
import { t } from '../i18n.js';

const MOST = 5;
const SECONDS = 6;

/** The words of a line; `name(who)` is what to call somebody. */
export function feedText({ k = null, v, w = null, a = [], out = false }, name) {
  const victim = name(v);
  const key = k && k !== v ? (out ? 'out' : 'down') : w === 'zone' ? 'zone' : 'fell';
  let text = t(`shooter.feed.${key}`, { killer: k ? name(k) : '', victim });
  if (w && w !== 'zone') {
    text += ` · ${['melee', 'vehicle', 'blast'].includes(w) ? t(`shooter.feed.${w}`) : t(`shooter.weapons.${w}`)}`;
  }
  if (a.length) text += ` · ${t('shooter.feed.assist', { names: a.map(name).join(', ') })}`;
  return text;
}

export function createKillFeed(parent) {
  const root = document.createElement('div');
  root.setAttribute('role', 'log');
  root.style.cssText = 'display:flex;flex-direction:column;gap:4px;margin-block-start:8px;font-size:13px';
  parent.append(root);
  const lines = [];
  return {
    /** `mine`: this player is in it, and it stands out. */
    push(text, mine, now) {
      const el = document.createElement('div');
      el.textContent = text;
      el.style.cssText = 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;transition:opacity .4s';
      if (mine) el.style.color = '#ffd24a';
      root.append(el);
      lines.push({ el, until: now + SECONDS });
      while (lines.length > MOST) lines.shift().el.remove();
    },
    update(now) {
      while (lines.length && now > lines[0].until) lines.shift().el.remove();
      for (const line of lines) line.el.style.opacity = line.until - now < 1 ? '0' : '1';
    }
  };
}
