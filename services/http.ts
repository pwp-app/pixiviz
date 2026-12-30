import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

// This adapter accepts public reads only. No body buffering, cookie forwarding
// or use of Host / X-Forwarded-Host to construct upstream URLs.
export function serve(handler: (request: Request, client: string) => Promise<Response>) {
  const server = createServer(
    { requestTimeout: 15000, headersTimeout: 10000 },
    async (incoming, outgoing) => {
      const abort = new AbortController();
      outgoing.on('close', () => {
        if (!outgoing.writableEnded) abort.abort();
      });
      try {
        if (!incoming.url?.startsWith('/') || incoming.url.startsWith('//') || incoming.url.includes('\\')) {
          outgoing.writeHead(400).end();
          return;
        }
        const headers = new Headers();
        for (const name of ['origin', 'accept', 'if-none-match', 'if-modified-since', 'range', 'if-range']) {
          const value = incoming.headers[name];
          if (typeof value === 'string') headers.set(name, value);
        }
        const request = new Request('http://localhost' + incoming.url, {
          headers,
          method: incoming.method,
          signal: abort.signal,
        });
        const address = incoming.socket.remoteAddress || '';
        const forwarded = incoming.headers['x-forwarded-for'];
        const client =
          process.env.TRUST_CADDY === '1' && typeof forwarded === 'string'
            ? forwarded.split(',').at(-1)?.trim() || address
            : address;
        const response = await handler(request, client);
        outgoing.writeHead(response.status, Object.fromEntries(response.headers));
        if (!response.body) return outgoing.end();
        await pipeline(Readable.from(response.body), outgoing);
      } catch {
        if (outgoing.headersSent) outgoing.destroy();
        else outgoing.writeHead(500, { 'cache-control': 'no-store' }).end();
      }
    },
  );
  const port = Number(process.env.PORT || 8080);
  server.listen(port, process.env.HOST || '0.0.0.0', () => {
    console.log('Listening on port ' + port);
  });
  for (const signal of ['SIGINT', 'SIGTERM']) {
    process.once(signal, () => {
      server.close();
      setTimeout(() => server.closeAllConnections(), 10000).unref();
    });
  }
  return server;
}
