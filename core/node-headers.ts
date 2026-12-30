import { signNodeHeaders } from './guard';

// Cross-zone Worker fetches can reach the node without a User-Agent. Identify
// the service consistently without forwarding a reader's UA or page URL.
export function identifyNodeRequest(headers: Headers, origin: string, target?: URL, secret?: string) {
  headers.set('Origin', origin);
  headers.set('User-Agent', 'Pixiviz/2.0 (Cloudflare Worker)');
  signNodeHeaders(headers, origin, target, secret);
}
