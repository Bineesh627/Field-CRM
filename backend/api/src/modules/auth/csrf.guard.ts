import { type CanActivate, type ExecutionContext, Injectable } from '@nestjs/common';
import { assertSameOrigin } from '../../kernel/auth/csrf.js';
import type { AppRequest } from '../../kernel/request.js';

/** For routes that set or use the refresh cookie. */
@Injectable()
export class CsrfGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    assertSameOrigin(context.switchToHttp().getRequest<AppRequest>());
    return true;
  }
}
