/**
 * Host `html_widget` blocks (Task 640 ④). Checked as the host checks them (`isValidHtmlWidgetBlock`): a non-empty id,
 * `v: 1`, non-empty `html` of at most 500,000 characters, an optional string title and an optional whole height of
 * 50-2000. The HTML itself stays on the host; the phone reads it through the widget route when it shows the widget.
 */
import type { HtmlWidgetBlock } from './protocol.js';

export const MAX_WIDGET_HTML = 500_000;

export function htmlWidgetBlock(b: Readonly<Record<string, unknown>>): HtmlWidgetBlock | null {
  if (typeof b.id !== 'string' || !b.id.trim() || b.v !== 1) return null;
  if (typeof b.html !== 'string' || !b.html || b.html.length > MAX_WIDGET_HTML) return null;
  if ('title' in b && b.title !== undefined && typeof b.title !== 'string') return null;
  const height = b.height;
  if (height !== undefined && !(Number.isInteger(height) && (height as number) >= 50 && (height as number) <= 2000)) return null;
  return {
    kind: 'html_widget',
    id: b.id,
    ...(typeof b.title === 'string' && b.title.trim() ? { title: b.title } : {}),
    ...(height !== undefined ? { height: height as number } : {}),
  };
}
