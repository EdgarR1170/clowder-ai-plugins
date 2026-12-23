/** The page has no network: everything it reads or does goes through the Host. */
const channel = 'clowder-plugin-ui/v1';
const nonce = window.name;
const waiting = new Map<number, { resolve(value: unknown): void; reject(error: Error): void }>();
let count = 0;

window.addEventListener('message', ({ source, data }) => {
  if (source !== parent || data?.channel !== channel || data.nonce !== nonce) return;
  if (data.type === 'theme') return wear(data.mode, data.tokens);
  const call = waiting.get(data.requestId);
  waiting.delete(data.requestId);
  if (data.error) call?.reject(new Error(data.error));
  else call?.resolve(data.result);
});
parent.postMessage({ channel, nonce, type: 'ready' }, '*');

function wear(mode: string, tokens: Record<string, string>) {
  const { dataset, style } = document.documentElement;
  dataset.theme = mode;
  for (const [name, value] of Object.entries(tokens ?? {})) style.setProperty(name, value);
}

function call(type: string, input: Record<string, unknown>): Promise<unknown> {
  const requestId = ++count;
  return new Promise((resolve, reject) => {
    waiting.set(requestId, { resolve, reject });
    parent.postMessage({ channel, nonce, requestId, type, ...input }, '*');
  });
}

async function http<T>(method: 'GET' | 'POST', path: string, body?: unknown): Promise<T> {
  const answer = (await call('http', { request: { method, path, ...(body ? { body } : {}) } })) as { status: number; body: T };
  if (answer.status !== 200) throw new Error(`HTTP ${answer.status}`);
  return answer.body;
}

export const get = <T>(path: string) => http<T>('GET', path);
export const post = <T>(path: string, body: unknown) => http<T>('POST', path, body);
export const copy = (value: string) => call('clipboard.text', { value });
export const close = () => call('close', {});
