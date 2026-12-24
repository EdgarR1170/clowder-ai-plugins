/** The Host's own body window draws the living cat, and its replies carry this skin exactly while he is on screen. */
export const LIVING_SKIN = 'xianxian-living';
/** Opening his window takes a second or two; only a longer absence is worth a stand-in. */
const ABSENT_MS = 8_000;

/** What the panel shows where he should be: nothing while he is on screen, and after ABSENT_MS without him a still of
 * him, so the menu and 重新叫他 stay one click away. The place answers a click from the start, still or not. */
export class CatStill {
  constructor(element, { changed = () => {}, setTimer = globalThis.setTimeout, clearTimer = globalThis.clearTimeout } = {}) {
    this.element = element;
    this.changed = changed;
    this.setTimer = (callback, delay) => setTimer.call(globalThis, callback, delay);
    this.clearTimer = id => clearTimer.call(globalThis, id);
    this.wait();   // no reply at all must not leave the desktop empty either
  }

  /** The skin of a state or settings reply; a reply without one says nothing about him. */
  setSkin(skin) {
    if (typeof skin !== 'string') return;
    if (skin !== LIVING_SKIN) { if (this.cat === 'living') this.wait(); return; }
    this.close();
    this.show('living');
  }

  wait() {
    this.show('waiting');
    this.timer = this.setTimer(() => { this.timer = undefined; this.show('still'); }, ABSENT_MS);
  }

  show(cat) {
    if (this.cat === cat) return;
    this.cat = cat;
    this.element.dataset.cat = cat;
    this.changed(cat);
  }

  close() {
    if (this.timer !== undefined) this.clearTimer(this.timer);
    this.timer = undefined;
  }
}
