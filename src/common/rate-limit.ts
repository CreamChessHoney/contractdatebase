import {
  applyDecorators,
  CanActivate,
  ExecutionContext,
  HttpException,
  HttpStatus,
  Injectable,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';
import type { AuthUser } from '../auth/jwt-auth.guard';
import { RuntimeRedis } from './runtime-redis';

const rules = {
  login: { key: 'LOGIN_RATE_LIMIT', limit: 30 },
  refresh: { key: 'REFRESH_RATE_LIMIT', limit: 60 },
  chat: { key: 'CHAT_RATE_LIMIT', limit: 60 },
  subscription: { key: 'MQTT_RATE_LIMIT', limit: 12 },
} as const;
type Operation = keyof typeof rules;
const metadata = Symbol('limit');
const increment = `
  local count = redis.call('INCR',KEYS[1])
  if count == 1 then redis.call('EXPIRE',KEYS[1],60) end
  if count > tonumber(ARGV[1]) then return redis.call('TTL',KEYS[1]) + 1 end
  return 0`;

@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    private readonly redis: RuntimeRedis,
    private readonly reflector: Reflector,
  ) {}

  async canActivate(context: ExecutionContext) {
    const operation = this.reflector.get<Operation>(
      metadata,
      context.getHandler(),
    );
    const http = context.switchToHttp();
    const req = http.getRequest<Request & { user?: AuthUser }>();
    const rule = rules[operation];
    const configured = Number(process.env[rule.key]);
    const max =
      Number.isSafeInteger(configured) && configured > 0
        ? configured
        : rule.limit;
    const actor = req.user
      ? String(req.user.userId)
      : createHash('sha256')
          .update(req.ip ?? req.socket.remoteAddress ?? 'unknown')
          .digest('hex');
    const key = this.redis.key('rate:' + operation + ':' + actor);
    const wait = Number(
      await this.redis.run((c) => c.eval(increment, 1, key, max)),
    );
    if (wait > 0) {
      http.getResponse<Response>().setHeader('Retry-After', String(wait));
      throw new HttpException(
        '요청이 많습니다. 잠시 후 다시 시도해 주세요',
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    return true;
  }
}

export const RateLimit = (operation: Operation) =>
  applyDecorators(SetMetadata(metadata, operation), UseGuards(RateLimitGuard));
