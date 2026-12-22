import { BadRequestException } from '@nestjs/common';
import type { SessionState, Track } from '../generated/prisma/client';

const MINUTE = 60_000;
const CHECK_IN_GRACE = 20 * MINUTE;
export const CHECK_IN_WINDOW = 30 * MINUTE + CHECK_IN_GRACE;
// A worker on another instance cannot see a check-in waiting for a DB
// connection. The admission cutoff stays fixed. Allow one bounded transaction
// to finish before applying the irreversible no-show penalty.
export const CHECK_IN_TRANSACTION = {
  isolationLevel: 'ReadCommitted',
  maxWait: 2000,
  timeout: 5000,
} as const;

export function runAt(state: SessionState, deadline: number) {
  return state === 'MATCHED'
    ? deadline + CHECK_IN_TRANSACTION.maxWait + CHECK_IN_TRANSACTION.timeout
    : deadline;
}

export const VOTE_WINDOW = 30 * MINUTE;
export const RETENTION = 7 * 24 * 60 * MINUTE;
const END_HOUR: Record<Track, number> = { HIGH_SCHOOL: 20, ADULT: 22 };

// A PRE_CHAT may be closed without ever receiving a contract expiry.
// Return the latest event DATE whose scheduled end is past retention.
export function lastExpiredEventDate(track: Track, now: number) {
  const endUtc = (END_HOUR[track] - 9) * 60 * MINUTE;
  const date = new Date(now - RETENTION - endUtc);
  date.setUTCHours(0, 0, 0, 0);
  return date;
}

// eventDate is a MySQL DATE. Convert the wall time at UTC+09 independently of the host TZ.
export function times(date: Date, range: string, track: Track) {
  const match =
    /^([01]?\d|2[0-3]):([0-5]\d)\s*~\s*([01]?\d|2[0-3]):([0-5]\d)$/.exec(
      range.trim(),
    );
  if (!match)
    throw new BadRequestException('시간 범위는 HH:mm~HH:mm 형식이어야 합니다');
  const midnight = Date.parse(
    date.toISOString().slice(0, 10) + 'T00:00:00+09:00',
  );
  const start = Number(match[1]) * 60 + Number(match[2]);
  const end = Number(match[3]) * 60 + Number(match[4]);
  const expiresAt = new Date(midnight + END_HOUR[track] * 60 * MINUTE);
  const dueAt = new Date(midnight + start * MINUTE + CHECK_IN_GRACE);
  if (start >= end || dueAt >= expiresAt)
    throw new BadRequestException('약속 시각을 확인해 주세요');
  return { expiresAt, dueAt };
}
