/// <reference types="astro/client" />

import type { Runtime } from "@astrojs/cloudflare";

export interface GoEnv {
  GO_STATS_TOKEN?: string;
  GO_CLICK_SALT?: string;
  UPSTASH_REDIS_REST_URL?: string;
  UPSTASH_REDIS_REST_TOKEN?: string;
  KV_REST_API_URL?: string;
  KV_REST_API_TOKEN?: string;
}

declare global {
  namespace App {
    interface Locals extends Runtime<GoEnv> {}
  }
}
