/** What is going on at home, on one line of the card. The list itself is the Host's home page, which the line opens. */
export function homeLine(reply) {
  if (reply?.kind !== 'home') return { text: '—', idle: true };
  const parts = [];
  if (reply.needsLook) parts.push(`${reply.needsLook} 项待看`);
  if (reply.working) parts.push(`${reply.working} 在干活`);
  return { text: parts.join(' · ') || '都歇着', idle: !reply.working };
}

/** `home.read` and the layout's `page: 'home'` are private to the Host (like `living.gift`), not in the contract. */
export class HomeLine {
  constructor({ document, request }) {
    this.request = request;
    this.$ = id => document.getElementById(id);
    this.loading = false;
  }

  async load() {
    if (this.loading) return;
    this.loading = true;
    const reply = await this.request({ kind: 'home.read' }).catch(() => undefined);
    this.loading = false;
    const line = homeLine(reply);
    this.$('menu-home-count').textContent = line.text;
    if (line.idle) this.$('menu-home-dot').dataset.idle = '';
    else delete this.$('menu-home-dot').dataset.idle;
  }
}

/** The home takes the Host's 'decisions' panel, with its own page in it. */
export async function layoutHome(request, width, height) {
  const reply = await request({ kind: 'view.layout', panel: 'decisions', page: 'home', width, height });
  if (reply?.kind !== 'layout') throw Object.assign(new Error('Home unavailable'), { code: reply?.code ?? 'unavailable' });
  return reply;
}
