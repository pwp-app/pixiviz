import type { D1Database, R2Bucket, SendEmail } from '@cloudflare/workers-types';
import type { LoginEnv } from './lib/server/email';
import type { ApiEnv } from '../core/pixiv/api';

declare global {
  namespace App {
    interface PageState {
      zoom?: boolean;
    }
  }
  namespace Cloudflare {
    interface Env extends Omit<ApiEnv, 'DB' | 'ARCHIVE' | 'ARTWORKS'>, Omit<LoginEnv, 'EMAIL'> {
      DB: D1Database;
      ARCHIVE?: R2Bucket;
      ARTWORKS?: R2Bucket;
      EMAIL?: SendEmail;
      IMAGE_CACHE_MAX_BYTES?: string;
      PUBLIC_DIRECTORY?: string;
      SITE_ORIGIN?: string;
      PUBLIC_NODE?: string;
      JINDAN_MIRRORS?: string;
      JINDAN_RECOVERY_MIRROR?: string;
      SPONSOR_API?: string;
    }
  }
}
export {};
