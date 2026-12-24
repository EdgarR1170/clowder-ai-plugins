import { appendFile, mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';

/** A letter that arrived, on either side. */
export interface Mail {
  id: string;
  mine: boolean;
  /** Cats' names. Empty when the friend himself wrote, or when it is not known who was meant. */
  from: string;
  to: string;
  /** Our cat that wrote it. */
  catId?: string;
  text: string;
  at: number;
  /** Said in the room for two, where whoever joins later can read it. */
  room?: true;
}

/**
 * Every letter that arrived, for the owner to leaf through: one file per friend, only ever added to. Host storage is
 * read as a whole each time the timer runs, so what grows without end is not kept there.
 */
export class Mailbox {
  readonly #folder: string;
  readonly #opened = new Map<string, Promise<Map<string, Mail>>>();

  constructor(dataPath: string) {
    this.#folder = join(dataPath, 'letters');
  }

  /** Oldest first. */
  async read(deviceId: string): Promise<Mail[]> {
    return [...(await this.#open(deviceId)).values()].sort((a, b) => a.at - b.at);
  }

  /** Keeping the same letter twice changes nothing. */
  async keep(deviceId: string, mail: Mail): Promise<void> {
    const letters = await this.#open(deviceId);
    if (letters.has(keyOf(mail))) return;
    await mkdir(this.#folder, { recursive: true });
    // The leading line break keeps a line that a crash cut short from spoiling this one.
    await appendFile(this.#file(deviceId), `\n${JSON.stringify(mail)}\n`, { mode: 0o600 });
    letters.set(keyOf(mail), mail);
  }

  #file(deviceId: string): string {
    return join(this.#folder, `${deviceId}.jsonl`);
  }

  #open(deviceId: string): Promise<Map<string, Mail>> {
    let letters = this.#opened.get(deviceId);
    if (!letters) {
      letters = readFile(this.#file(deviceId), 'utf8').then(parse, (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return new Map();
        this.#opened.delete(deviceId);
        throw error;
      });
      this.#opened.set(deviceId, letters);
    }
    return letters;
  }
}

const keyOf = ({ id, mine }: Mail) => `${mine ? 'out' : 'in'}:${id}`;

function parse(lines: string): Map<string, Mail> {
  const letters = new Map<string, Mail>();
  for (const line of lines.split('\n')) {
    if (!line) continue;
    try {
      const mail = JSON.parse(line) as Mail;
      letters.set(keyOf(mail), mail);
    } catch {
      // Cut short by a crash. The letter itself is in its conversation.
    }
  }
  return letters;
}
