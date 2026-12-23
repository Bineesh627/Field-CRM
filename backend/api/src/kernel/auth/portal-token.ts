/** The portal's own audience, key and cookie. Nothing here is shared with staff sign-in (ADR-004). */
import { Inject, Injectable } from '@nestjs/common';
import { jwtVerify, SignJWT } from 'jose';
import { CONFIG, type Config } from '../config.js';
import { unauthenticated } from '../errors.js';
import { ISSUER } from './access-token.js';

export const PORTAL_AUDIENCE = 'portal';
export const PORTAL_COOKIE = 'cf_portal';

export interface PortalClaims {
  customerId: string;
  tenantId: string;
  sessionId: string;
}

/** Who a portal request is from. It carries no roles. Every field comes from the session row. */
export interface PortalPrincipal {
  tenantId: string;
  customerId: string;
  sessionId: string;
  linkId: string;
  expiresAt: Date;
}

@Injectable()
export class PortalTokens {
  private readonly key: Uint8Array;

  constructor(@Inject(CONFIG) config: Config) {
    this.key = new TextEncoder().encode(config.PORTAL_JWT_SECRET);
  }

  sign(claims: PortalClaims, expiresAt: Date): Promise<string> {
    return new SignJWT({ tid: claims.tenantId, sid: claims.sessionId })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(claims.customerId)
      .setAudience(PORTAL_AUDIENCE)
      .setIssuer(ISSUER)
      .setIssuedAt()
      .setExpirationTime(Math.floor(expiresAt.getTime() / 1000))
      .sign(this.key);
  }

  async verify(token: string): Promise<PortalClaims> {
    try {
      const { payload } = await jwtVerify(token, this.key, {
        algorithms: ['HS256'],
        audience: PORTAL_AUDIENCE,
        issuer: ISSUER,
        requiredClaims: ['exp', 'sub', 'tid', 'sid'],
      });
      return {
        customerId: payload.sub as string,
        tenantId: payload['tid'] as string,
        sessionId: payload['sid'] as string,
      };
    } catch {
      throw unauthenticated();
    }
  }
}
