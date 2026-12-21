import type { SessionState } from '../generated/prisma/client';
import { CHAT_OPEN_STATES, SessionStateService } from './session-state.service';

describe('SessionStateService', () => {
  const service = new SessionStateService();

  const ALL_STATES: SessionState[] = [
    'PRE_CHAT',
    'MATCHED',
    'ACTIVE_DATE',
    'NO_SHOW',
    'ENDING_PROMPT',
    'EXTENDED',
    'CLOSED',
  ];

  describe('canSendMessage', () => {
    it.each(ALL_STATES)('%s → %s', (state) => {
      expect(service.canSendMessage(state)).toBe(
        CHAT_OPEN_STATES.includes(state),
      );
    });

    it('PRE_CHAT/MATCHED/ACTIVE_DATE/EXTENDED만 허용', () => {
      expect(service.canSendMessage('PRE_CHAT')).toBe(true);
      expect(service.canSendMessage('MATCHED')).toBe(true);
      expect(service.canSendMessage('ACTIVE_DATE')).toBe(true);
      expect(service.canSendMessage('EXTENDED')).toBe(true);
      expect(service.canSendMessage('NO_SHOW')).toBe(false);
      expect(service.canSendMessage('ENDING_PROMPT')).toBe(false);
      expect(service.canSendMessage('CLOSED')).toBe(false);
    });
  });

  describe('transition', () => {
    it('미구현 — NotImplementedException', () => {
      expect(() => service.transition(1n, 'CONFIRM')).toThrow('issue #27');
    });
  });
});
