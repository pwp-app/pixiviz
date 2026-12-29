import type { Animation } from '#core/contracts.ts';
import type { Progress } from './media';

export function decode<G extends boolean>(
  archive: Blob,
  frames: Animation['ugoira_metadata']['frames'],
  gif: G,
  signal: AbortSignal,
  progress?: Progress,
): Promise<G extends true ? Blob : Blob[]> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./animation.worker.ts', import.meta.url), { type: 'module' });
    const timeout = setTimeout(() => fail('unsupported_animation'), 180000);
    function finish() {
      clearTimeout(timeout);
      signal.removeEventListener('abort', abort);
      worker.terminate();
    }
    function fail(message: string) {
      finish();
      reject(new Error(message));
    }
    function abort() {
      finish();
      reject(signal.reason);
    }
    signal.addEventListener('abort', abort, { once: true });
    worker.onerror = () => fail('animation_failed');
    worker.onmessage = ({ data }) => {
      if (data.error) fail(data.error);
      else if (data.progress !== undefined) progress?.(data.progress);
      else {
        finish();
        resolve(data.result);
      }
    };
    worker.postMessage({ archive, frames, gif });
  });
}
