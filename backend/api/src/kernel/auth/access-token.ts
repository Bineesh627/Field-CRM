import { Inject, Injectable } from '@nestjs/common';
import { jwtVerify, SignJWT } from 'jose';
import { CONFIG, type Config } from '../config.js';
import { unauthenticated } from '../errors.js';

export const STAFF_AUDIENCE = 'staff';
export const ISSUER = 'corefield';

export interface AccessClaims {
  userId: string;
  tenantId: string;
  sessionFamilyId: string;
}

/** Staff only. The customer portal will have its own audience, key and class (ADR-004). */
@Injectable()
export class StaffTokens {
  private readonly key: Uint8Array;

  constructor(@Inject(CONFIG) private readonly config: Config) {
    this.key = new TextEncoder().encode(config.STAFF_JWT_SECRET);
  }

  sign(claims: AccessClaims): Promise<string> {
    return new SignJWT({ tid: claims.tenantId, sid: claims.sessionFamilyId })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(claims.userId)
      .setAudience(STAFF_AUDIENCE)
      .setIssuer(ISSUER)
      .setIssuedAt()
      .setExpirationTime(`${this.config.ACCESS_TOKEN_TTL_SECONDS}s`)
      .sign(this.key);
  }

  async verify(token: string): Promise<AccessClaims> {
    try {
      const { payload } = await jwtVerify(token, this.key, {
        algorithms: ['HS256'],
        audience: STAFF_AUDIENCE,
        issuer: ISSUER,
        requiredClaims: ['exp', 'sub', 'tid', 'sid'],
      });
      return {
        userId: payload.sub as string,
        tenantId: payload['tid'] as string,
        sessionFamilyId: payload['sid'] as string,
      };
    } catch {
      throw unauthenticated();
    }
  }
}
