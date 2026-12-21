import type { SessionState } from '../generated/prisma/client';
import { SessionStateService } from './session-state.service';

describe('SessionStateService', () => {
  const service = new SessionStateService();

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

  describe('transition', () => {
    it('미구현 — rejected promise로 NotImplementedException', async () => {
      await expect(service.transition(1n, 'CONFIRM')).rejects.toThrow(
        'issue #27',
      );
    });
  });
});
