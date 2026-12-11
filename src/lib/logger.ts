import pino from 'pino';
import { env } from '../config/env.js';

const e = env();

export const logger = pino({
  level: e.LOG_LEVEL,
  base: { service: 'ai-cs-platform' },
  transport: e.NODE_ENV === 'production'
    ? undefined
    : { target: 'pino-pretty', options: { colorize: true, translateTime: 'SYS:HH:MM:ss.l' } },
});
