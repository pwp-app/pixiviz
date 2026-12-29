import type { D1Database, R2Bucket, SendEmail } from '@cloudflare/workers-types';
import type { LoginEnv } from './lib/server/email';
import type { ApiEnv } from '../core/pixiv/api';

declare global {
  namespace Cloudflare {
    interface Env extends Omit<ApiEnv, 'DB' | 'ARCHIVE'>, Omit<LoginEnv, 'EMAIL'> {
      DB: D1Database;
      ARCHIVE?: R2Bucket;
      EMAIL?: SendEmail;
      PUBLIC_DIRECTORY?: string;
      PUBLIC_NODE?: string;
      JINDAN_MIRRORS?: string;
      SPONSOR_API?: string;
    }
  }
}
export {};
