import { Module } from '@nestjs/common';
import { IpRateLimitGuard } from './ip-rate-limit.guard.js';
import { IpRateLimitService } from './ip-rate-limit.service.js';

@Module({
  providers: [IpRateLimitService, IpRateLimitGuard],
  exports: [IpRateLimitService, IpRateLimitGuard],
})
export class RateLimitModule {}
