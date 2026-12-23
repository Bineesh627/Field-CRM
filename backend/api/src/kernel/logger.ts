import { pino, type Logger } from 'pino';
import type { Config } from './config.js';

export const LOGGER = Symbol('LOGGER');

const SECRET_KEYS = [
  'password',
  'passwordHash',
  'password_hash',
  'token',
  'accessToken',
  'refreshToken',
  'authorization',
  'cookie',
];

export function createLogger(config: Pick<Config, 'NODE_ENV'>, destination?: NodeJS.WritableStream): Logger {
  const options = {
    level: config.NODE_ENV === 'test' && !destination ? 'silent' : 'info',
    redact: {
      paths: SECRET_KEYS.flatMap((key) => [key, `*.${key}`, `*.*.${key}`]),
      censor: '[redacted]',
    },
  };
  return destination ? pino(options, destination) : pino(options);
}
