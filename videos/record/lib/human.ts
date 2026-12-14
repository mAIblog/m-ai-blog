import type { Locator, Page } from 'playwright';

/** Draws a visible cursor (recordVideo does not capture the real one) and a ripple on clicks. */
export const CURSOR_SCRIPT = `(() => {
  const install = () => {
    if (document.getElementById('__rec_cursor')) return;
    const c = document.createElement('div');
    c.id = '__rec_cursor';
    c.style.cssText = 'position:fixed;left:0;top:0;width:26px;height:26px;margin:-4px 0 0 -4px;z-index:2147483647;pointer-events:none;transition:transform 60ms linear;';
    c.innerHTML = '<svg width="26" height="26" viewBox="0 0 26 26"><path d="M4 2 L4 21 L9 16.5 L12.5 24 L15.5 22.6 L12 15.2 L19 15.2 Z" fill="#2b2d31" stroke="#fff" stroke-width="1.6" stroke-linejoin="round"/></svg>';
    document.documentElement.appendChild(c);
    const pos = window.__recCursor || { x: -100, y: -100 };
    c.style.transform = 'translate(' + pos.x + 'px,' + pos.y + 'px)';
    document.addEventListener('mousemove', (e) => {
      window.__recCursor = { x: e.clientX, y: e.clientY };
      c.style.transform = 'translate(' + e.clientX + 'px,' + e.clientY + 'px)';
    }, true);
    document.addEventListener('mousedown', (e) => {
      const r = document.createElement('div');
      r.style.cssText = 'position:fixed;z-index:2147483646;pointer-events:none;border-radius:50%;border:3px solid rgba(242,181,68,0.95);width:16px;height:16px;left:' + (e.clientX - 8) + 'px;top:' + (e.clientY - 8) + 'px;transition:all 420ms ease-out;';
      document.documentElement.appendChild(r);
      requestAnimationFrame(() => { r.style.transform = 'scale(3.2)'; r.style.opacity = '0'; });
      setTimeout(() => r.remove(), 500);
    }, true);
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', install);
  else install();
})();`;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const jitter = (base: number, spread: number) => base + (Math.random() * 2 - 1) * spread;

export class Human {
  readonly page: Page;
  #x = 960;
  #y = 600;
  /** Multiplies every pause (RECORD_SPEED=2 records twice as fast, for trying scenes out). */
  readonly speed: number;

  constructor(page: Page, speed = 1) {
    this.page = page;
    this.speed = speed;
  }

  pause(ms = 600): Promise<void> {
    return sleep(ms / this.speed);
  }

  async moveTo(locator: Locator): Promise<{ x: number; y: number }> {
    await locator.scrollIntoViewIfNeeded();
    const box = await locator.boundingBox();
    if (!box) throw new Error('element has no box (hidden?)');
    const x = box.x + box.width / 2 + jitter(0, Math.min(box.width / 6, 12));
    const y = box.y + box.height / 2 + jitter(0, Math.min(box.height / 6, 4));
    const distance = Math.hypot(x - this.#x, y - this.#y);
    const steps = Math.max(8, Math.round(distance / 18));
    // Ease-out path: fast start, slow arrival.
    for (let i = 1; i <= steps; i += 1) {
      const p = 1 - (1 - i / steps) ** 3;
      await this.page.mouse.move(this.#x + (x - this.#x) * p, this.#y + (y - this.#y) * p);
      await sleep(12 / this.speed);
    }
    this.#x = x;
    this.#y = y;
    return { x, y };
  }

  async click(locator: Locator): Promise<void> {
    await this.moveTo(locator);
    await this.pause(260);
    await this.page.mouse.down();
    await sleep(70);
    await this.page.mouse.up();
    await this.pause(350);
  }

  async hover(locator: Locator, ms = 900): Promise<void> {
    await this.moveTo(locator);
    await this.pause(ms);
  }

  /** Clicks the field, then types one character at a time with uneven delays. */
  async type(
    locator: Locator,
    text: string,
    opts: { clear?: boolean; cps?: number } = {},
  ): Promise<void> {
    await this.click(locator);
    if (opts.clear) {
      await this.page.keyboard.press('ControlOrMeta+A');
      await this.page.keyboard.press('Backspace');
      await this.pause(200);
    }
    await this.typeHere(text, opts.cps);
  }

  async typeHere(text: string, cps = 9): Promise<void> {
    for (const ch of text) {
      if (ch === '\n') await this.page.keyboard.press('Enter');
      else await this.page.keyboard.type(ch);
      let delay = jitter(1000 / cps, 1000 / cps / 2.5);
      if ('、。,.!?！？'.includes(ch)) delay += 180;
      if (ch === '\n') delay += 250;
      await sleep(delay / this.speed);
    }
  }

  async scroll(dy: number, durationMs = 900): Promise<void> {
    const steps = Math.max(6, Math.round(durationMs / 30));
    for (let i = 0; i < steps; i += 1) {
      await this.page.mouse.wheel(0, dy / steps);
      await sleep(durationMs / steps / this.speed);
    }
    await this.pause(300);
  }
}
