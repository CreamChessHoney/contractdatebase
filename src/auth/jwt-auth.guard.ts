import { AccessSessions } from './access-sessions';
import {
  CanActivate,
  ExecutionContext,
  Injectable,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Request } from 'express';

import type { Track } from '../generated/prisma/client';

export interface AuthUser {
  userId: bigint;
  track: Track;
  sessionId?: string;
  expiresAt?: number;
}

@Injectable()
export class JwtAuthGuard implements CanActivate {
  constructor(
    private readonly jwt: JwtService,
    private readonly sessions: AccessSessions,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context
      .switchToHttp()
      .getRequest<Request & { user?: AuthUser }>();
    const token = /^Bearer\s+(\S+)$/i.exec(
      req.headers.authorization ?? '',
    )?.[1];
    if (!token) {
      throw new UnauthorizedException('인증 토큰이 없습니다');
    }
    try {
      const payload = await this.jwt.verifyAsync<{
        sub: string;
        track: string;
        sid: string;
        exp: number;
      }>(token, { algorithms: ['HS256'] });
      if (
        (payload.track !== 'ADULT' && payload.track !== 'HIGH_SCHOOL') ||
        typeof payload.sub !== 'string' ||
        typeof payload.sid !== 'string' ||
        !Number.isSafeInteger(payload.exp) ||
        !/^[1-9]\d{0,18}$/.test(payload.sub) ||
        BigInt(payload.sub) > 9223372036854775807n
      ) {
        throw new UnauthorizedException();
      }
      const id = BigInt(payload.sub);
      if (
        !(await this.sessions.active(payload.sid, { id, track: payload.track }))
      )
        throw new UnauthorizedException();
      req.user = {
        userId: id,
        track: payload.track,
        sessionId: payload.sid,
        expiresAt: payload.exp * 1000,
      };
      return true;
    } catch (error) {
      if (error instanceof ServiceUnavailableException) throw error;
      throw new UnauthorizedException('유효하지 않은 토큰입니다');
    }
  }
}
