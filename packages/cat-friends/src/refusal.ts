/** A "no" the cat has to read and act on. */
export class Refusal extends Error {}

/** The Host never shows a cat what a tool throws, so a refusal travels as an ordinary result. */
export async function told<T>(work: Promise<T>): Promise<T | { result: 'refused'; reason: string }> {
  try {
    return await work;
  } catch (error) {
    if (error instanceof Refusal) return { result: 'refused', reason: error.message };
    throw error;
  }
}
