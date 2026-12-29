import { previews } from '../core/image/cache';
import './filter.node';
import { imageProxy } from '../core/image/handler';
import { serve } from './http';

const env = { previews: previews(), ALLOWED_ORIGINS: process.env.ALLOWED_ORIGINS };
serve((request) => imageProxy(request, env));
