import type { INestApplication } from '@nestjs/common';
import { AccessSessions } from '../../src/auth/access-sessions';
import type { Track } from '../../src/generated/prisma/client';

export async function sessionsFor(
  app: INestApplication,
  users: { id: bigint; track: Track }[],
) {
  const service = app.get(AccessSessions);
  const sessions = await Promise.all(
    users.map(async ({ id, track }) => ({
      id,
      track,
      ...(await service.open({ id, track })),
    })),
  );
  return {
    token(id: bigint, track: Track = 'ADULT') {
      const entry = sessions.find((s) => s.id === id && s.track === track);
      if (!entry) throw new Error('테스트용 세션이 없습니다');
      return entry.accessToken;
    },
    async close() {
      await Promise.all(
        sessions.map((s) => service.close(s.refreshToken.split('.')[0])),
      );
    },
  };
}
