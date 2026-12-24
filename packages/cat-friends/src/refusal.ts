/** What the page has its own words for. */
export type Why = 'no-code' | 'own-code' | 'away' | 'closed' | 'no-answer' | 'used' | 'no-relay' | 'other-relay' | 'gone' | 'not-alone' | 'cat-away' | 'too-long';

/** A "no" the cat has to read and act on. */
export class Refusal extends Error {
  readonly why: Why | undefined;

  constructor(message: string, why?: Why) {
    super(message);
    this.why = why;
  }
}

/** The Host never shows a cat what a tool throws, so a refusal travels as an ordinary result. */
export async function told<T>(work: Promise<T>): Promise<T | { result: 'refused'; reason: string }> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof Refusal) return { result: 'refused', reason: error.message };
    throw error;
  }
}
