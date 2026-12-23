import type { IncomingMessage } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import type { NextFunction, Response } from 'express';
import { StaffAuthenticator } from './kernel/auth/staff-authenticator.js';
import type { Config } from './kernel/config.js';
import { AppError, unauthenticated } from './kernel/errors.js';
import { RedisService } from './kernel/redis.js';
import type { AppRequest } from './kernel/request.js';
import { Turns } from './kernel/turns.js';

const WAIT_MS = 10_000;
const DISCARD_MS = 2_000;

/**
 * Takes the rest of a refused body and throws it away as it arrives. Hanging up on a sender who is
 * still writing would lose the answer, and a phone must learn that its session has ended.
 */
function discard(request: AppRequest): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, DISCARD_MS);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    request.once('end', done).once('close', done).resume();
  });
}

type Matches = (request: IncomingMessage) => boolean;

/**
 * Stands in front of the parsers that read large bodies into memory. Nothing is read for a stranger,
 * and only so many bodies are in memory at once: from one sender, and in all. Those who wait have
 * sent no more than the network buffers hold. The guards still check everything afterwards.
 */
export function bodyGate(app: INestApplication, config: Config, routes: { staff: Matches; webhook: Matches }) {
  const staff = app.get(StaffAuthenticator);
  const redis = app.get(RedisService);
  const places = {
    staff: { each: new Turns(5, WAIT_MS), all: new Turns(20, WAIT_MS) },
    webhook: { each: new Turns(5, WAIT_MS), all: new Turns(10, WAIT_MS) },
  };

  const enter = async (request: AppRequest, response: Response, kind: keyof typeof places, sender: string) => {
    const releases: Array<() => void> = [];
    const leave = () => releases.splice(0).forEach((release) => release());
    try {
      releases.push(await places[kind].each.take(sender));
      releases.push(await places[kind].all.take('all'));
    } catch (error) {
      leave();
      throw error;
    }
    // Comes after the answer, and also when the sender hangs up; it may already have done so.
    response.once('close', leave);
    if (response.closed || request.destroyed) leave();
  };

  const check = async (request: AppRequest, response: Response) => {
    if (routes.staff(request)) {
      const { tenantId } = await staff.authenticate(request);
      await enter(request, response, 'staff', tenantId);
    } else if (routes.webhook(request)) {
      if (!config.WHATSAPP_APP_SECRET) throw new AppError(503, 'NOT_CONFIGURED', 'WhatsApp is not connected to this installation yet.');
      const signature = request.headers['x-hub-signature-256'];
      if (typeof signature !== 'string' || !/^sha256=[0-9a-f]{64}$/i.test(signature)) {
        await redis.consume(`webhook-refused:${request.ip}`, 30, 60);
        throw unauthenticated();
      }
      await enter(request, response, 'webhook', request.ip ?? 'unknown');
    }
  };

  return (request: AppRequest, response: Response, next: NextFunction): void => {
    check(request, response).then(() => next(), (error: unknown) => discard(request).then(() => next(error)));
  };
}
