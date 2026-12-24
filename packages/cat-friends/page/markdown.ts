import { escape } from './stamp.ts';

const ITEM = /^(\s*)(?:[-*•]|(\d{1,3})[.)])\s+(.*)$/;
const HEADING = /^#{1,6}\s+(.+)$/;
const RULE = /^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/;
const QUOTE = /^>\s?(.*)$/;
const FENCE = /^\s*```/;
const ROW = /^\s*\|(.+)\|\s*$/;
const DASHES = /^[\s|:-]*-[\s|:-]*$/;

const inline = (text: string) =>
  escape(text)
    .split(/(`[^`\n]+`)/)
    .map((part, i) => (i % 2 ? `<code>${part.slice(1, -1)}</code>` : part.replace(/\*\*(\S(?:[^*\n]*\S)?)\*\*/g, '<strong>$1</strong>')))
    .join('');

const cells = (line: string, tag: 'th' | 'td') => `<tr>${(ROW.exec(line)?.[1] ?? '').split('|').map((cell) => `<${tag}>${inline(cell.trim())}</${tag}>`).join('')}</tr>`;

/** One line of a letter, as short as a list of friends needs it. */
export const plain = (text: string) => text.replace(/^\s*(?:#{1,6}|>|[-*•])\s+/, '').replace(/\*\*|`/g, '');

/**
 * Cats write Markdown. What they use in letters is drawn. Addresses and pictures stay as they were typed: the letter
 * comes from another home, and nothing in it may lead out of this page.
 */
export function markdown(text: string): string {
  const lines = text.split('\n');
  const out: string[] = [];
  /** Takes the lines from here on that belong together. */
  const take = (belongs: (line: string) => boolean) => {
    const from = at;
    while (at < lines.length && belongs(lines[at] ?? '')) at++;
    return lines.slice(from, at);
  };
  let at = 0;
  while (at < lines.length) {
    const line = lines[at] ?? '';
    const heading = HEADING.exec(line)?.[1];
    if (!line.trim()) at++;
    else if (FENCE.test(line)) {
      at++;
      out.push(`<pre><code>${escape(take((l) => !FENCE.test(l)).join('\n'))}</code></pre>`);
      at++;
    } else if (heading) {
      at++;
      out.push(`<h5>${inline(heading)}</h5>`);
    } else if (RULE.test(line)) {
      at++;
      out.push('<hr>');
    } else if (QUOTE.test(line)) {
      out.push(`<blockquote>${inline(take((l) => QUOTE.test(l)).map((l) => QUOTE.exec(l)?.[1] ?? '').join('\n'))}</blockquote>`);
    } else if (ROW.test(line) && DASHES.test(lines[at + 1] ?? '')) {
      at += 2;
      out.push(`<div class="table"><table>${cells(line, 'th')}${take((l) => ROW.test(l)).map((l) => cells(l, 'td')).join('')}</table></div>`);
    } else if (ITEM.test(line)) out.push(list(take((l) => ITEM.test(l) || /^\s+\S/.test(l))));
    else {
      at++;
      out.push(`<p>${inline([line, ...take((l) => Boolean(l.trim()) && ![FENCE, HEADING, RULE, QUOTE, ITEM].some((r) => r.test(l)) && !ROW.test(l))].join('\n'))}</p>`);
    }
  }
  return out.join('');
}

/** An indented line without a mark goes on with the item before it. */
function list(lines: string[]): string {
  const items: { deep: boolean; mark: string; text: string }[] = [];
  for (const line of lines) {
    const [, indent = '', number, text = ''] = ITEM.exec(line) ?? [];
    const last = items.at(-1);
    if (ITEM.test(line)) items.push({ deep: indent.length > 1, mark: number ? `${number}.` : '•', text });
    else if (last) last.text += `\n${line.trim()}`;
  }
  return `<ul>${items.map((i) => `<li${i.deep ? ' class="deep"' : ''}><i>${i.mark}</i><span>${inline(i.text)}</span></li>`).join('')}</ul>`;
}
