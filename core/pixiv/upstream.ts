import { Failure, fetchRead, limitedText, statusFailure, type ReadOptions } from '../http';
import { isObject, type Artwork, type Payload } from '../contracts';
import { restricted } from '../safety/metadata';
import { invalidUpstream } from './normalize';

export type Provider = 'web' | 'app';
export interface Result {
  data: Payload;
  source: Provider;
  subject?: Artwork;
  rejected?: number[];
}

export async function getJson(env: ReadOptions, url: URL, options: RequestInit = {}, auth = false) {
  const response = await fetchRead(env, url, {
    ...options,
    redirect: 'manual',
    credentials: 'omit',
    signal: AbortSignal.timeout(options.method === 'POST' ? 9500 : 12500),
  });
  if (!response.ok) {
    if (auth && (response.status === 401 || response.status === 400)) {
      const detail = await limitedText(response, 65536);
      if (response.status === 401 || /invalid[_ ](?:grant|token)|oauth|access[_ ]token/i.test(detail)) {
        throw new Failure(503, 'authorization_expired');
      }
    } else void response.body?.cancel();
    throw statusFailure(response);
  }
  const body = await limitedText(response, 5 * 1024 * 1024);
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch {
    return invalidUpstream();
  }
  if (!isObject(json)) return invalidUpstream();
  if (json.error) {
    if (auth && /oauth|access[_ ]token/i.test(JSON.stringify(json.error)))
      throw new Failure(503, 'authorization_expired');
    throw new Failure(404, 'not_found');
  }
  if (restricted(json) || restricted(json.body)) throw new Failure(403, 'filtered');
  return json;
}
