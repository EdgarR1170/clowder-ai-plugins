import { decisionBadge, decisionPending } from './decision-view.mjs';

/** The cat's count of what waits for the owner. Reading and deciding happen in the mailbox the Host puts here. */
export class DecisionPanel {
  constructor({ document, client, controls, motion, proactivePolicy = () => undefined }) {
    this.client = client;
    this.motion = motion;
    this.proactivePolicy = proactivePolicy;
    this.$ = id => document.getElementById(id);
    this.loading = false;
    this.latestPage = undefined;
    this.$('pending-badge').onclick = () => void controls.show('decisions');
  }

  showBadge(page) {
    this.latestPage = page;
    const badge = decisionBadge(page);
    this.$('pending-badge').hidden = !badge.visible || this.proactivePolicy() !== 'quiet-badge';
    this.$('pending-count').textContent = badge.label;
    this.$('pending-badge').title = badge.title;
    this.$('pending-badge').setAttribute('aria-label', badge.title);
    this.$('menu-pending').textContent = badge.label;
    this.$('menu-pending').dataset.state = badge.state;
  }

  refreshBadge() {
    if (this.latestPage) this.showBadge(this.latestPage);
  }

  /** While the mailbox is open the count follows what he decides in it; closing it reads once more. */
  setOpen(open) {
    if (open === Boolean(this.watch)) return;
    clearInterval(this.watch);
    this.watch = undefined;
    if (open) this.watch = setInterval(() => void this.read(), 2000);
    void this.read();
  }

  async read() {
    if (this.loading) return;
    this.loading = true;
    try {
      const page = await this.client.readDecisions(0, 10);
      this.showBadge(page);
      this.motion.setPendingDecision(decisionPending(page));
    } catch {
      this.showBadge(undefined);
      this.motion.setPendingDecision(null);
    } finally { this.loading = false; }
  }
}
