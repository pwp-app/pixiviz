import { previews } from '../core/image/cache';
import './filter.node';
import { imageProxy } from '../core/image/handler';
import { serve } from './http';
import { withdrawalCheck } from './withdrawals';

const checks = process.env.WITHDRAWAL_ORIGIN;
const env = {
  previews: previews(),
  ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS,
  mediaVerdict: checks ? withdrawalCheck(checks) : undefined,
};
serve((request) => imageProxy(request, env));
