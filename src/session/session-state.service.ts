import { Injectable, NotImplementedException } from '@nestjs/common';
import type { Prisma, SessionState } from '../generated/prisma/client';

/** 세션 상태 머신을 발동시키는 트리거 (ERD §04 기준) */
export type SessionTrigger =
  | 'CONFIRM' // 방장 최종 확정 수락
  | 'CHECK_IN' // 현장 체크인 — 약속 -30분 ~ +20분(+20분 초과 시 NO_SHOW라 그 이전만 유효)
  | 'CHECKIN_TIMEOUT' // 약속 시각 +20분 초과
  | 'EXPIRE' // 종료 시각 도달 (20:00 / 22:00)
  | 'EXTENSION_AGREED' // 양측 EXTEND 동의 (30분 내)
  | 'EXTENSION_DECLINED' // 한쪽이 END 투표 (명시적 거절)
  | 'VOTE_TIMEOUT'; // 투표 응답 없이 30분 타임아웃

/**
 * 메시지 전송이 허용되는 session_state — 채팅 잠금 판정 기준.
 * CLOSED / ENDING_PROMPT(읽기 전용 잠금) / NO_SHOW에서는 전송 불가.
 * 메시지 전송 엔드포인트(issue #28)는 canSendMessage()로 검증한다.
 */
export const CHAT_OPEN_STATES: readonly SessionState[] = [
  'PRE_CHAT',
  'MATCHED',
  'ACTIVE_DATE',
  'EXTENDED',
];

/**
 * 세션 상태 머신 — 전이 구현은 issue #27.
 *
 * 전이표:
 *   PRE_CHAT      --CONFIRM----------> MATCHED
 *   MATCHED       --CHECK_IN---------> ACTIVE_DATE
 *   MATCHED       --CHECKIN_TIMEOUT--> NO_SHOW
 *   ACTIVE_DATE   --EXPIRE-----------> ENDING_PROMPT
 *   ENDING_PROMPT --EXTENSION_AGREED-> EXTENDED
 *   ENDING_PROMPT --EXTENSION_DECLINED> CLOSED
 *   ENDING_PROMPT --VOTE_TIMEOUT----> CLOSED
 *
 * EXTENDED는 현재 전이표의 종착점이다 — ERD 명세상 EXTENDED 이후의
 * 전이가 정의돼 있지 않다. 연장 세션의 종료 시점(만료 재전이 or 수동 종료)은
 * 별도 정책 확정이 필요하며, 그 전까지 이 서비스는 EXTENDED를
 * terminal state로 취급한다 (#27/#34 구현자 주의).
 *
 * 전이 시 부수효과(계약서 발급, 채팅 잠금, 점수 반영 훅)도 이 서비스가 담당.
 * check-in/vote 엔드포인트(issue #29)와 지연 큐 잡(issue #34)은
 * transition()만 호출하면 되도록 시그니처를 먼저 고정한다.
 */
@Injectable()
export class SessionStateService {
  /**
   * 상태 전이 수행. 허용되지 않는 전이는 예외를 던진다.
   * @param tx 외부 트랜잭션 — 확정(issue #36)처럼 여러 테이블을 단일
   *           트랜잭션으로 묶어야 하는 호출자가 넘긴다. 없으면 내부에서 처리.
   * @returns 전이 후 session_state
   */
  transition(
    roomId: bigint,
    trigger: SessionTrigger,
    tx?: Prisma.TransactionClient,
  ): Promise<SessionState> {
    void roomId;
    void trigger;
    void tx;
    // Promise 계약이므로 rejected promise를 반환해야 한다 — 동기 throw는
    // 호출자의 .catch()를 우회한다
    return Promise.reject(
      new NotImplementedException('세션 상태 머신은 issue #27에서 구현됩니다'),
    );
  }

  /** 해당 session_state에서 채팅 전송이 허용되는지 */
  canSendMessage(state: SessionState): boolean {
    return CHAT_OPEN_STATES.includes(state);
  }
}
