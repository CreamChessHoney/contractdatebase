import { timingSafeEqual } from 'node:crypto';
import {
  CanActivate,
  ExecutionContext,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Request } from 'express';

@Injectable()
export class AdminGuard implements CanActivate {
  constructor(private readonly config: ConfigService) {}

  canActivate(context: ExecutionContext): boolean {
    const secret = this.config.get<string>('ADMIN_TOKEN')?.trim();
    if (!secret) return false;
    const auth = context.switchToHttp().getRequest<Request>()
      .headers.authorization;
    const token = /^Bearer\s+(\S+)$/i.exec(auth ?? '')?.[1];
    if (!token) throw new UnauthorizedException('운영자 인증이 필요합니다');

    const expected = Buffer.from(secret);
    const actual = Buffer.from(token);
    return (
      actual.length === expected.length && timingSafeEqual(actual, expected)
    );
  }
}
