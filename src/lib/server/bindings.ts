import '#core/safety/worker.ts';
import { env } from 'cloudflare:workers';
// Keep the Workers SDK types at the boundary. Passing bindings to shared
// services type-checks their smaller, portable storage and mail interfaces.
export const bindings: Cloudflare.Env = env;
