import {
  type CanActivate,
  type ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { IpRateLimitService } from './ip-rate-limit.service.js';
import type { RateLimitPolicy } from './rate-limit.types.js';
import {
  IpRateLimitDocumentUploadError,
  IpRateLimitSessionCreateError,
} from '../http/errors.js';

const RATE_LIMIT_KEY = 'hevitra:rate-limit';

export const RateLimit = (policy: RateLimitPolicy) => SetMetadata(RATE_LIMIT_KEY, policy);

/* code stable par politique : deux plafonds partagent le statut 429, chacun son code */
function rateLimitError(policy: RateLimitPolicy): HttpException {
  if (policy.action === 'session-create') {
    return new IpRateLimitSessionCreateError(policy.message);
  }
  if (policy.action === 'document-upload') {
    return new IpRateLimitDocumentUploadError(policy.message);
  }
  return new HttpException(policy.message, HttpStatus.TOO_MANY_REQUESTS);
}

@Injectable()
export class IpRateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly rateLimits: IpRateLimitService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const policy = this.reflector.get<RateLimitPolicy | undefined>(RATE_LIMIT_KEY, context.getHandler());
    if (!policy) return true;

    const http = context.switchToHttp();
    const request = http.getRequest<Request>();
    const response = http.getResponse<Response>();

    const ip = this.rateLimits.extractClientIp(request);
    const result = await this.rateLimits.consume(ip, policy);
    if (!result.allowed) {
      response.setHeader('Retry-After', String(result.retryAfterSeconds));
      throw rateLimitError(policy);
    }
    return true;
  }
}
