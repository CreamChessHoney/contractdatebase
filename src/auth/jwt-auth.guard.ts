import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Request } from 'express';

import type { Track } from '../generated/prisma/client';

export interface AuthUser {
  userId: bigint;
  track: Track;
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(private readonly jwt: JwtService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context
      .switchToHttp()
      .getRequest<Request & { user?: AuthUser }>();
    const token = req.headers.authorization?.replace(/^Bearer\s+/i, '');
    if (!token) {
      throw new UnauthorizedException('인증 토큰이 없습니다');
    }
    try {
      const payload = await this.jwt.verifyAsync<{
        sub: string;
        track: string;
      }>(token);
      if (
        (payload.track !== 'ADULT' && payload.track !== 'HIGH_SCHOOL') ||
        typeof payload.sub !== 'string' ||
        !/^[1-9]\d{0,18}$/.test(payload.sub) ||
        BigInt(payload.sub) > 9223372036854775807n
      ) {
        throw new UnauthorizedException();
      }
      req.user = { userId: BigInt(payload.sub), track: payload.track };
      return true;
    } catch {
      throw new UnauthorizedException('유효하지 않은 토큰입니다');
    }
  }
}
