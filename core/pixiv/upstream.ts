import { Failure, fetchRead, limitedText, statusFailure, type ReadOptions } from '../http';
import { isObject, type Artwork, type Payload } from '../contracts';
import { restricted } from '../safety/metadata';
import { invalidUpstream } from './normalize';

export type Provider = 'web' | 'app' | 'node';
export interface Result {
  data: Payload;
  source: Provider;
  subject?: Artwork;
  rejected?: number[];
  // Local rules passed, but an optional model check could not run.
  localReviewOnly?: boolean;
}

// Parameter errors can also mention OAuth or access_token. Only recognized
// rejection codes/messages are sufficient to retry an authenticated read.
function rejectedCredential(value: unknown) {
  const fields = isObject(value) ? [value.code, value.reason, value.message] : [value];
  return fields.some((field) => {
    if (typeof field !== 'string') return false;
    const message = field.trim();
    return (
      /^(?:invalid_grant|(?:expired|invalid|revoked)[_ ](?:(?:access|refresh)[_ ])?token)[.!]?$/i.test(
        message,
      ) ||
      /^(?:the )?(?:(?:access|refresh)[_ ])?token[_ ](?:is |has )?(?:invalid|expired|revoked)[.!]?$/i.test(
        message,
      ) ||
      /^Error occurred at the OAuth process\. Please check your Access Token\b/i.test(message)
    );
  });
}

function checkEnvelope(json: Record<string, unknown>) {
  if (restricted(json) || restricted(json.body) || restricted(json.error)) throw new Failure(403, 'filtered');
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
      const detail = response.body ? await limitedText(response, 65536) : '';
      let parsed: unknown;
      try {
        parsed = JSON.parse(detail);
      } catch {
        parsed = detail;
      }
      if (isObject(parsed)) checkEnvelope(parsed);
      if (response.status === 401 || rejectedCredential(isObject(parsed) ? (parsed.error ?? parsed) : parsed))
        throw new Failure(503, 'authorization_expired');
      throw new Failure(400, 'invalid_parameters');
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
  checkEnvelope(json);
  if (json.error) {
    if (auth && rejectedCredential(json.error)) throw new Failure(503, 'authorization_expired');
    throw new Failure(404, 'not_found');
  }
  return json;
}
