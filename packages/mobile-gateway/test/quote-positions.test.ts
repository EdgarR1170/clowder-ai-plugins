import assert from 'node:assert/strict';
import test from 'node:test';
import { buildQuoteContextAttachment, sendQuoteOf } from '../src/http/send-images.ts';

test('quote targets the selected occurrence after a non-BMP character even on replay', () => {
  const message = 'same\n\n🐱 same';
  const quote = sendQuoteOf({ messageId: 'm', text: 'same', selectionStart: 9, selectionEnd: 13 })!;
  for (const body of [message, '> same\n> same', null]) {
    const attachment = buildQuoteContextAttachment('t', quote, body);
    assert.equal(attachment.text, 'same');
    assert.equal(attachment.selectionStart, 9);
    assert.equal(attachment.selectionEnd, 13);
    assert.deepEqual(attachment.source, { kind: 'message', threadId: 't', messageId: 'm', selectionBasis: 'body' });
  }
  for (const pair of [[-1, 1], [1, undefined], [2, 2], [2, 1], [0, 0.5]]) {
    assert.throws(() => sendQuoteOf({ messageId: 'm', text: 'x', selectionStart: pair[0], selectionEnd: pair[1] }));
  }
});
