import type { Home } from './home.ts';
import { elementsOf } from './inbox.ts';
import { isAsk } from './letters.ts';
import type { Letter } from './state.ts';

export type Outcome = 'arrived' | 'unknown' | 'posted' | 'missing' | 'unsure';

/** What the conversation says about a letter, `which` being "X's answer to Y". */
const OUTCOME: Record<Outcome, (which: string) => string> = {
  arrived: (which) => `${which}，已寄到：`,
  unknown: (which) => `${which}，没等到对方确认，可能已经寄到：`,
  posted: (which) => `${which}，已发到两人小群（以后进群的人也看得到）：`,
  missing: (which) => `${which}没有发出去，想让他收到就跟猫说一声：`,
  unsure: (which) => `不知道${which}发出去没有，那个两人小群里已经查不到了：`,
};

/**
 * A letter that nobody saw in the conversation before it left is shown there: what a cat sent by itself is otherwise
 * only in its tool call, and what the owner wrote on the page the cats would not know of.
 */
export async function showLetter(home: Home, letter: Letter, fromCatName: string, outcome: Outcome): Promise<void> {
  const which = letter.catId ? `${fromCatName || '猫'}给${letter.to}家${letter.toCat}的${isAsk(letter.answers) ? '信' : '回信'}` : `主人给${letter.to}家的信`;
  await home.host.messaging.send({
    threadId: letter.threadId,
    // A draft can fail to leave more than once.
    idempotencyKey: `cat-friends:sent:${letter.id}${outcome === 'missing' ? `:${letter.tried?.at}` : ''}`,
    identity: 'cat-friends',
    sender: { id: 'cat-friends', name: '猫猫好友' },
    payload: { provenance: { epistemicStatus: 'observation' }, elements: elementsOf(letter.id, `${OUTCOME[outcome](which)}\n\n${letter.text}`) },
  });
}
