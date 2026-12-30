import { isObject } from '../../core/contracts';
import { limitedText } from '../../core/http';
import { verifyReview } from '../../core/pixiv/shared-review';
import { canUseFree, fresh, micros, reconcile, reserve, roll, settle, type Kind } from './budget';

const agent = { 'User-Agent': 'Pixiviz/2.0 (https://pixiviz.xyz)' };
const base = 'https://openrouter.ai/api/v1/';
const paid = 'perplexity/pplx-decider-v1.2';
const flash = 'perplexity/pplx-decider-flash-v1.3:free';
const full = 'perplexity/pplx-decider-v1.3:free';
type Ledger = ReturnType<typeof fresh>;
type Storage = {
  kv: { get(key: string): Ledger | undefined; put(key: string, l: Ledger): void };
  sync(): Promise<void>;
};
interface Env {
  OPENROUTER_API_KEY: string;
  POOL: {
    idFromName(name: string): unknown;
    get(id: unknown): { fetch(request: Request): Promise<Response> };
  };
}
const stop = (status = 204) => new Response(null, { status, headers: { 'Cache-Control': 'no-store' } });
const reply = (value: unknown) => Response.json(value, { headers: { 'Cache-Control': 'no-store' } });

export default {
  async fetch(req: Request, env: Env) {
    const token = req.headers.get('X-Pixiviz-Signature');
    if (!token || token.length !== 115 || req.method !== 'POST' || new URL(req.url).pathname !== '/review')
      return stop(404);
    try {
      const raw = await limitedText(req, 512_000);
      if (!verifyReview(env.OPENROUTER_API_KEY, token, raw)) return stop(404);
      const stub = env.POOL.get(env.POOL.idFromName('pixiviz'));
      return await stub.fetch(
        new Request('https://internal/' + token.split('.')[1], { method: 'POST', body: raw }),
      );
    } catch {
      return stop(503);
    }
  },
};

async function get(path: string, key?: string) {
  const response = await fetch(base + path, {
    headers: key ? { ...agent, Authorization: 'Bearer ' + key } : agent,
    redirect: 'manual',
    signal: AbortSignal.timeout(2000),
  });
  if (!response.ok) throw new Error(String(response.status));
  return JSON.parse(await limitedText(response, 128_000)).data;
}

function permittedPricing(data: {
  endpoints?: { context_length: number; pricing: Record<string, string> }[];
}) {
  return (
    !!data.endpoints?.length &&
    data.endpoints.every(
      ({ context_length, pricing }) =>
        context_length > 0 &&
        context_length <= 262144 &&
        Number(pricing.prompt) > 0 &&
        Number(pricing.prompt) <= 0.00000002 &&
        Number(pricing.completion) === 0 &&
        Object.entries(pricing).every(([k, v]) => k === 'prompt' || k === 'discount' || Number(v) === 0),
    )
  );
}

type Batch = { kind: Kind; items: unknown[]; questions: Record<string, unknown> };
function valid(batch: Batch) {
  const { kind, items, questions } = batch;
  return (
    ['art', 'sample', 'high', 'keyword'].includes(kind) &&
    Array.isArray(items) &&
    items.length > 0 &&
    items.length <= (kind === 'art' ? 40 : 1) &&
    isObject(questions) &&
    Object.keys(questions).length === items.length &&
    items.every((v, i) => {
      const q = questions['q' + i];
      return (
        isObject(v) &&
        typeof v.title === 'string' &&
        isObject(q) &&
        q.type === 'noul' &&
        typeof q.instructions === 'string'
      );
    })
  );
}

export class ReviewPool {
  private store: Storage;
  private key: string;
  private refresh?: Promise<boolean>;
  private pricing?: Promise<boolean>;
  private priceUntil = 0;
  private retry = 0;
  private accountStatus = 0;
  constructor(ctx: { storage: Storage }, env: Env) {
    this.store = ctx.storage;
    this.key = env.OPENROUTER_API_KEY;
  }
  private load() {
    const now = Date.now();
    return roll(this.store.kv.get('budget') ?? fresh(now), now);
  }
  private save(ledger: Ledger) {
    this.store.kv.put('budget', ledger);
  }
  private async check() {
    const l = this.load();
    if (Date.now() - l.checked < (l.remaining > 0 ? 60_000 : 240_000)) return true;
    if (Date.now() < this.retry) return false;
    return (this.refresh ??= (async () => {
      const checked = Date.now();
      const data = await get('key', this.key);
      const { remaining, limit } = data.free_model_daily_requests;
      const usage = data.usage_monthly;
      if (
        !Number.isSafeInteger(remaining) ||
        remaining < 0 ||
        !Number.isSafeInteger(limit) ||
        remaining > limit ||
        !Number.isFinite(usage) ||
        usage < 0
      )
        throw Error('unknown budget');
      const current = this.load();
      if (!reconcile(current, { checked, remaining, spent: micros(usage) })) return false;
      this.save(current);
      this.accountStatus = 200;
      return true;
    })()
      .catch((err) => {
        this.accountStatus = /^[45]\d\d$/.test(err?.message) ? Number(err.message) : -1;
        this.retry = Date.now() + 15_000;
        return false;
      })
      .finally(() => {
        this.refresh = undefined;
      }));
  }
  private async priceOK() {
    if (Date.now() >= this.priceUntil) {
      this.priceUntil = Date.now() + 240_000;
      this.pricing = get('models/' + paid + '/endpoints')
        .then(permittedPricing)
        .catch(() => false);
    }
    return this.pricing!;
  }
  async fetch(req: Request) {
    const batch = JSON.parse(await limitedText(req, 512_000));
    if (batch?.kind === 'usage') {
      const { day, spent, today, remaining, checked, freeCalls, paidCalls, frozen } = this.load();
      return reply({
        day,
        spent,
        today,
        remaining,
        checked,
        freeCalls,
        paidCalls,
        frozen,
        accountStatus: this.accountStatus,
      });
    }
    if (!batch || !valid(batch)) return stop(400);
    if (!(await this.check())) return stop(503);
    const id = new URL(req.url).pathname;
    return this.decide(batch, id, false);
  }

  private async decide(batch: Batch, id: string, retry: boolean): Promise<Response> {
    const { kind, items, questions } = batch;
    const draw = Math.random();
    const free = canUseFree(this.load(), Date.now());
    if (!free && kind === 'art' && draw >= 0.2) return stop();
    const paidReady = !free && (await this.priceOK());
    const now = Date.now();
    const ledger = this.load();
    ledger.seen = ledger.seen.filter((v) => v.time > now - 61_000);
    if (!retry) {
      if (ledger.seen.some((v) => v.id === id)) return stop(409);
      if (ledger.seen.length >= 256) return stop();
      ledger.seen.push({ id, time: now });
    }
    const lane = reserve(ledger, kind, now, paidReady, draw);
    if (!lane) return stop();
    this.save(ledger);
    await this.store.sync();
    const required = kind === 'keyword' || kind === 'high';
    const model = lane === 'paid' ? paid : required ? full : flash;
    const response = await fetch(base + 'decisions', {
      method: 'POST',
      redirect: 'manual',
      signal: AbortSignal.timeout(5200),
      headers: { ...agent, 'Content-Type': 'application/json', Authorization: 'Bearer ' + this.key },
      body: JSON.stringify({
        model,
        state: { items },
        questions,
        provider: {
          data_collection: 'deny',
          zdr: true,
          allow_fallbacks: false,
          max_price: { prompt: lane === 'paid' ? 0.02 : 0, completion: 0, request: 0 },
        },
      }),
    });
    if (response.status === 429 && lane === 'free' && !retry) {
      const err = JSON.parse(await limitedText(response, 16384)).error;
      const source = String(err?.metadata?.limit_source || err?.message || '');
      const hint = source + ' ' + String(err?.message || '');
      if (
        !/free[-_ ]models?\b|free_models?_/i.test(source) ||
        /guardrail|safety|moderation|account[-_ ]limit/i.test(hint)
      )
        return stop(503);
      const current = this.load();
      if (/daily|per[-_ ]day/i.test(hint)) current.remaining = 0;
      current.pause = Math.max(
        current.pause,
        Date.now() + Math.max(60_000, (Number(response.headers.get('retry-after')) || 0) * 1000),
        Number(response.headers.get('x-ratelimit-reset')) || 0,
      );
      this.save(current);
      return this.decide(batch, id, true);
    }
    if (!response.ok) {
      if (lane === 'paid') {
        const current = this.load();
        current.paidPause = Date.now() + 60_000;
        this.save(current);
      }
      return stop(503);
    }
    const result = JSON.parse(await limitedText(response, 256000));
    if (lane === 'paid') {
      const current = this.load();
      settle(current, ledger.day, result.usage?.cost);
      this.save(current);
    }
    if (result.error || !isObject(result.answers)) return stop(503);
    return reply({ answers: result.answers });
  }
}
