import { Failure, limitedText, statusFailure } from '../http';
import { isObject } from '../contracts';
import type { DecisionEnv } from './decisions';

const now = () => Math.floor(Date.now() / 1000);
const unavailable = () => new Failure(503, 'moderation_unavailable', 60);
const freePause = 'free:pause';
const limit = (v: string | undefined, fallback: number) => {
  if (!v?.trim()) return fallback;
  return /^\d+$/.test(v) && Number.isSafeInteger(Number(v)) ? Number(v) : 0;
};

async function increment(env: DecisionEnv, bucket: string, cap: number, expires: number) {
  if (!env.DB) throw unavailable();
  if (cap <= 0) return false;
  const result = await env.DB.prepare(
    'INSERT INTO review_counters(bucket,points,expires) VALUES (?,1,?) ' +
      'ON CONFLICT(bucket) DO UPDATE SET points=points+1 WHERE points<? RETURNING points',
  )
    .bind(bucket, expires, cap)
    .first<{ points: number }>();
  if (bucket.startsWith('calls:') && result && (result.points === 1 || result.points % 32 === 0)) {
    await env.DB.prepare('DELETE FROM review_counters WHERE expires<=?').bind(now()).run();
  }
  return !!result;
}

// Reserve before sending. Free calls have a shared rate limit across models.
// Only exhaustion of the free lane allows mandatory searches to use a paid
// review. A total limit, missing configuration or DB failure cannot do so.
export async function reserve(env: DecisionEnv, kind: 'free' | 'paid' | 'custom') {
  const time = now();
  const day = Math.floor(time / 86400);
  const end = (day + 1) * 86400;
  const exhausted = () => new Failure(503, 'moderation_budget', end - time);
  if (!env.DB) throw unavailable();
  try {
    if (kind === 'free') {
      const pause = await env.DB.prepare('SELECT expires FROM review_counters WHERE bucket=?')
        .bind(freePause)
        .first<{ expires: number }>();
      if (pause && pause.expires > time) return false;
      const minute = Math.floor(time / 60);
      if (!(await increment(env, 'rpm:' + minute, 20, (minute + 1) * 60))) return false;
      if (!(await increment(env, 'free:' + day, limit(env.DECISION_FREE_DAILY_LIMIT, 1000), end)))
        return false;
    }
    if (
      kind === 'paid' &&
      !(await increment(env, 'paid:' + day, limit(env.DECISION_PAID_DAILY_LIMIT, 0), end))
    )
      throw exhausted();
    if (!(await increment(env, 'calls:' + day, limit(env.DECISION_DAILY_LIMIT, 600), end))) throw exhausted();
    return true;
  } catch (cause) {
    if (cause instanceof Failure) throw cause;
    throw unavailable();
  }
}

// Do not treat account guardrails, content moderation or billing errors as
// free-model exhaustion. Never persist provider messages or request data.
export async function pauseFree(env: DecisionEnv, response: Response) {
  if (!env.DB || response.status !== 429) throw unavailable();
  const payload: unknown = JSON.parse(await limitedText(response, 16384));
  if (!isObject(payload) || !isObject(payload.error)) throw unavailable();
  const { message, metadata, code } = payload.error;
  if (code !== undefined && Number(code) !== 429) throw unavailable();
  const source = isObject(metadata) ? metadata.limit_source : undefined;
  const hint = [source, message].filter((part) => typeof part === 'string').join(' ');
  if (
    !/free[-_ ]models?\b|free_models?_/i.test(String(source || message)) ||
    /guardrail|safety|moderation|account[-_ ]limit/i.test(hint)
  )
    throw unavailable();
  const daily = /per[-_ ]day|daily/i.test(hint);
  const time = now();
  const reset = Math.ceil(Number(response.headers.get('x-ratelimit-reset')) / 1000);
  const until = Math.max(
    time + (statusFailure(response).retry || 60),
    Number.isSafeInteger(reset) ? reset : 0,
    daily ? (Math.floor(time / 86400) + 1) * 86400 : 0,
  );
  await env.DB.prepare(
    'INSERT INTO review_counters(bucket,points,expires) VALUES (?,0,?) ' +
      'ON CONFLICT(bucket) DO UPDATE SET expires=max(expires,excluded.expires)',
  )
    .bind(freePause, until)
    .run();
}
