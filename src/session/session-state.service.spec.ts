import type { SessionQueue } from './session-queue';
import type { PrismaService } from '../prisma/prisma.service';
import { lastExpiredEventDate, RETENTION, runAt, times } from './time';
jest.mock('../prisma/prisma.service', () => ({ PrismaService: class {} }));
import type { SessionState } from '../generated/prisma/client';
import { SessionStateService } from './session-state.service';

describe('SessionStateService', () => {
  const service = new SessionStateService(
    {} as PrismaService,
    {} as SessionQueue,
  );

  /**
   * 명시 테이블 — 구현의 CHAT_OPEN_STATES와 독립적으로 정답을 고정한다.
   * satisfies로 모든 SessionState를 커버하므로 새 상태가 추가되면
   * 여기서 정책 결정을 강제한다.
   */
  const EXPECTED = {
    PRE_CHAT: true,
    MATCHED: true,
    ACTIVE_DATE: true,
    NO_SHOW: false,
    ENDING_PROMPT: false,
    EXTENDED: true,
    CLOSED: false,
  } satisfies Record<SessionState, boolean>;

  describe('canSendMessage', () => {
    it.each(Object.entries(EXPECTED) as [SessionState, boolean][])(
      'canSendMessage(%s) === %s',
      (state, expected) => {
        expect(service.canSendMessage(state)).toBe(expected);
      },
    );
  });

  it.each([
    ['ADULT', 13],
    ['HIGH_SCHOOL', 11],
  ] as const)('KST 마감 %s', (track, hour) => {
    const result = times(new Date('2026-12-25'), '12:00~17:00', track);
    expect(result.expiresAt.getUTCHours()).toBe(hour);
    expect(result.dueAt.toISOString()).toBe('2026-12-25T03:20:00.000Z');
  });

  it.each([
    ['ADULT', 13],
    ['HIGH_SCHOOL', 11],
  ] as const)(
    '만료 기록이 없는 %s 방도 이벤트 종료 7일 시한 10분 전부터 파기한다',
    (track, hour) => {
      const deadline = Date.UTC(2027, 0, 1, hour);
      const start = deadline - 10 * 60_000;
      expect(Date.UTC(2026, 11, 25, hour) + RETENTION).toBe(deadline);
      expect(runAt('CLOSED', deadline)).toBe(start);
      expect(lastExpiredEventDate(track, start - 1)).toEqual(
        new Date('2026-12-24'),
      );
      expect(lastExpiredEventDate(track, start)).toEqual(
        new Date('2026-12-25'),
      );
    },
  );

  it.each([
    '12:00~오류',
    '24:00~25:00',
    '12:30~12:15',
    '12:00~12:00',
    '21:55~22:00',
  ])('잘못된 약속 시간 %s 거절', (range) => {
    expect(() => times(new Date('2026-12-25'), range, 'ADULT')).toThrow();
  });
});
