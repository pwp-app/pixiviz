export class Failure extends Error {
  constructor(
    public status: number,
    public code: string,
    public retry?: number,
  ) {
    super(code);
  }
}

// A gateway denial says nothing about the visibility of an individual work.
// Keep the public status and stop fallback without recording a withdrawal.
export class ProviderDenied extends Failure {
  constructor() {
    super(403, 'unavailable');
  }
}

export function failure(error: unknown) {
  if (error instanceof Failure) return error;
  if (error instanceof Error && ['AbortError', 'TimeoutError'].includes(error.name)) {
    return new Failure(504, 'timeout');
  }
  return new Failure(502, 'upstream_unavailable');
}

// Do not expose request objects, credentials, cookies or provider error bodies.
export function problem(error: unknown) {
  const { code, status, retry } = failure(error);
  const headers = new Headers({ 'cache-control': 'no-store' });
  if (retry) headers.set('retry-after', String(retry));
  return Response.json({ error: code, sensitive: code === 'filtered' || undefined }, { status, headers });
}

export interface ReadOptions {
  ALLOWED_ORIGINS?: string;
  request?: typeof fetch;
  mediaVerdict?: (id: number, path: string) => Promise<boolean | 'local-only' | undefined>;
  onDeny?: (id: number) => Promise<void> | void;
}

export async function readOnly(request: Request, env: ReadOptions, handler: (url: URL) => Promise<Response>) {
  const url = new URL(request.url);
  const origin = request.headers.get('origin');
  const allowed = (env.ALLOWED_ORIGINS || '*').split(',').map((s) => s.trim());
  if (origin && origin !== url.origin && !allowed.includes('*') && !allowed.includes(origin)) {
    return problem(new Failure(403, 'origin_denied'));
  }
  let response: Response;
  try {
    if (request.method === 'OPTIONS') {
      response = new Response(null, {
        status: 204,
        headers: {
          'access-control-allow-methods': 'GET, HEAD, OPTIONS',
          'access-control-allow-headers': 'Range, If-None-Match, If-Modified-Since',
          'access-control-max-age': '86400',
        },
      });
    } else if (request.method === 'GET' || request.method === 'HEAD') {
      response = await handler(url);
    } else {
      response = problem(new Failure(405, 'method_not_allowed'));
      response.headers.set('allow', 'GET, HEAD, OPTIONS');
    }
  } catch (error) {
    response = problem(error);
  }
  if (allowed.includes('*')) response.headers.set('access-control-allow-origin', '*');
  else {
    response.headers.append('vary', 'Origin');
    if (origin) response.headers.set('access-control-allow-origin', origin);
  }
  response.headers.set(
    'access-control-expose-headers',
    'X-Pixiviz-Source, X-Pixiviz-Cache, X-Pixiviz-Edge, X-Pixiviz-Review, Retry-After, Content-Range, ETag',
  );
  response.headers.set('x-content-type-options', 'nosniff');
  if (request.method === 'HEAD') return new Response(null, response);
  return response;
}

export async function limitedText(input: Request | Response, max: number) {
  const reader = input.body?.getReader();
  if (!reader) throw new Failure(400, 'invalid_body');
  const decoder = new TextDecoder();
  let size = 0;
  let text = '';
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) return text + decoder.decode();
      size += value.byteLength;
      if (size > max) throw new Failure(413, 'body_too_large');
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

export function statusFailure(response: Response) {
  const status = response.status;
  if (status === 429) {
    const raw = response.headers.get('retry-after')?.trim() || '';
    // HTTP permits delay-seconds and an absolute HTTP-date. Never truncate a
    // daily provider quota to the former one-hour ceiling.
    const seconds = /^\d+$/.test(raw)
      ? Number(raw)
      : /^[a-z]{3}, /i.test(raw)
        ? Math.ceil((Date.parse(raw) - Date.now()) / 1000)
        : NaN;
    return new Failure(429, 'rate_limited', Number.isSafeInteger(seconds) && seconds > 0 ? seconds : 60);
  }
  if (status === 404 || status === 410) return new Failure(404, 'not_found');
  if (status === 403) return new Failure(403, 'unavailable');
  return new Failure(502, 'upstream_unavailable');
}

// One bounded retry for an idempotent fetch that never reached a usable HTTP
// response. Explicit upstream decisions and all OAuth/model POSTs are final.
export async function fetchRead(env: ReadOptions, input: URL | string, options: RequestInit, wait = 5000) {
  const send = async (init: RequestInit) => {
    const result = await (env.request ?? fetch)(input, init);
    if (result.status === 403) {
      const html = result.headers.get('content-type')?.split(';')[0].trim().toLowerCase() === 'text/html';
      const challenge = result.headers.get('cf-mitigated') === 'challenge';
      const ray = result.headers.get('cf-ray') ?? '';
      // A support request can use the Ray ID. Never log full URLs, user queries,
      // authorization headers, response bodies or unvalidated header values.
      console.warn(
        'provider-denied',
        new URL(input).hostname,
        challenge ? 'challenge' : html ? 'html' : 'other',
        ...(/^[a-f0-9]{16}-[A-Z]{3}$/.test(ray) ? [ray] : []),
      );
      if (challenge || html) {
        void result.body?.cancel();
        throw new ProviderDenied();
      }
    }
    return result;
  };
  if (options.method && !['GET', 'HEAD'].includes(options.method)) return send(options);
  // Make the public User-Agent explicit across Node and Workers.
  // Identify our public client without forwarding a visitor's browser headers.
  const headers = new Headers(options.headers);
  if (!headers.has('user-agent'))
    headers.set('user-agent', 'Pixiviz/2.0 (+https://github.com/pwp-app/pixiviz)');
  for (let attempt = 0; ; attempt++) {
    const controller = new AbortController();
    const deadline = setTimeout(() => controller.abort(new DOMException('Timed out', 'TimeoutError')), wait);
    const signal = options.signal ? AbortSignal.any([controller.signal, options.signal]) : controller.signal;
    try {
      const result = await send({ ...options, headers, signal });
      if (attempt || ![502, 503, 504].includes(result.status) || result.headers.has('retry-after'))
        return result;
      void result.body?.cancel();
    } catch (error) {
      if (attempt || options.signal?.aborted || error instanceof Failure) throw error;
    } finally {
      clearTimeout(deadline);
    }
    await new Promise((done) => setTimeout(done, 150));
    options.signal?.throwIfAborted();
  }
}
