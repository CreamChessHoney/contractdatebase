import { Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { RuntimeRedis } from '../common/runtime-redis';
import type { User } from '../generated/prisma/client';

type Identity = Pick<User, 'id' | 'track'> &
  Partial<Pick<User, 'birthyear' | 'birthday'>>;
const lifetime = 7 * 86400 * 1000;
const sessionId =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const digest = (token: string) =>
  createHash('sha256').update(token).digest('hex');

function unauthorized() {
  return new UnauthorizedException('다시 로그인해 주세요');
}

// A session cannot cross a student's 19th birthday (KST).
function sessionExpiry(user: Identity) {
  const limit = new Date().getTime() + lifetime;
  if (user.track !== 'HIGH_SCHOOL' || !user.birthyear) return limit;
  const mmdd = user.birthday || '0101';
  const end = Date.UTC(
    Number(user.birthyear) + 19,
    Number(mmdd.slice(0, 2)) - 1,
    Number(mmdd.slice(2)),
    -9,
  );
  return Math.min(limit, end);
}

@Injectable()
export class AccessSessions {
  constructor(
    private readonly redis: RuntimeRedis,
    private readonly jwt: JwtService,
  ) {}

  private key(sid: string) {
    return this.redis.key('session:' + digest(sid));
  }

  tag(sid: string) {
    return digest(sid);
  }

  async deadline(sid: string) {
    return this.redis.run((c) => c.pexpiretime(this.key(sid)));
  }

  async activeTags(tags: string[]) {
    if (!tags.length) return new Set<string>();
    const values = await this.redis.run((c) =>
      c.mget(tags.map((tag) => this.redis.key('session:' + tag))),
    );
    return new Set(tags.filter((_, i) => values[i] !== null));
  }

  private async pair(sid: string, user: Identity) {
    const refreshToken = sid + '.' + randomBytes(32).toString('base64url');
    const accessToken = await this.jwt.signAsync({
      sub: String(user.id),
      track: user.track,
      sid,
      jti: randomUUID(),
    });
    const value = [user.id, user.track, digest(refreshToken)].join(':');
    return { value, tokens: { accessToken, refreshToken } };
  }

  async open(user: Identity) {
    const sid = randomUUID();
    const { value, tokens } = await this.pair(sid, user);
    const end = sessionExpiry(user);
    if (!Number.isSafeInteger(end) || end <= new Date().getTime())
      throw unauthorized();
    await this.redis.run((c) => c.set(this.key(sid), value, 'PXAT', end));
    if (new Date().getTime() >= end) throw unauthorized();
    return tokens;
  }

  async active(sid: string, user: Identity) {
    if (!sessionId.test(sid)) return false;
    const stored = await this.redis.run((c) => c.get(this.key(sid)));
    return !!stored?.startsWith([user.id, user.track, ''].join(':'));
  }

  async rotate(token: string) {
    const sid = token.split('.')[0];
    if (!sessionId.test(sid)) throw unauthorized();
    const key = this.key(sid);
    const stored = await this.redis.run((c) => c.get(key));
    if (!stored) throw unauthorized();
    const [id, track, hash] = stored.split(':');
    if (
      (track !== 'ADULT' && track !== 'HIGH_SCHOOL') ||
      !/^\d+$/.test(id) ||
      hash?.length !== 64 ||
      !timingSafeEqual(Buffer.from(hash), Buffer.from(digest(token)))
    )
      throw unauthorized();
    const { tokens, value } = await this.pair(sid, { id: BigInt(id), track });
    // Only one simultaneous refresh may win. Never extend the original session.
    const result = await this.redis.run((c) =>
      c.eval(
        "if redis.call('GET', KEYS[1]) ~= ARGV[1] then return 0 end redis.call('SET', KEYS[1], ARGV[2], 'KEEPTTL') return 1",
        1,
        key,
        stored,
        value,
      ),
    );
    if (result !== 1) throw unauthorized();
    return tokens;
  }

  async close(sid: string) {
    await this.redis.run((c) => c.del(this.key(sid)));
  }
}
