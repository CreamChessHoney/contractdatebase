import type { Track } from '../generated/prisma/client';

export interface AgeInfo {
  birthyear?: string | null;
  birthday?: string | null;
  ageRange?: string | null;
}

const ADULT_MIN_AGE = 19;

/**
 * 카카오 동의 항목으로 트랙을 결정한다.
 * 1) birthyear(YYYY) 있으면 만 나이 계산 (birthday MMDD가 있으면 생일 경과 반영)
 * 2) 없으면 age_range("20~29") 폴백 — 하한이 20 이상이면 ADULT,
 *    "15~19"처럼 애매한 구간은 보수적으로 HIGH_SCHOOL
 * 3) 둘 다 없으면 HIGH_SCHOOL (미성년 취급이 안전한 기본값)
 */
export function resolveTrack(info: AgeInfo, now = new Date()): Track {
  const age = koreanAge(info.birthyear, info.birthday, now);
  if (age !== null) {
    return age >= ADULT_MIN_AGE ? 'ADULT' : 'HIGH_SCHOOL';
  }
  const lower = parseInt(info.ageRange?.split('~')[0] ?? '', 10);
  if (!Number.isNaN(lower)) {
    return lower >= 20 ? 'ADULT' : 'HIGH_SCHOOL';
  }
  return 'HIGH_SCHOOL';
}

function koreanAge(
  birthyear: string | null | undefined,
  birthday: string | null | undefined,
  now: Date,
): number | null {
  const year = parseInt(birthyear ?? '', 10);
  if (Number.isNaN(year) || year < 1900 || year > now.getFullYear()) {
    return null;
  }
  let age = now.getFullYear() - year;
  const mmdd = birthday ?? '';
  if (/^\d{4}$/.test(mmdd)) {
    const month = parseInt(mmdd.slice(0, 2), 10);
    const day = parseInt(mmdd.slice(2), 10);
    const birthdayPassed =
      now.getMonth() + 1 > month ||
      (now.getMonth() + 1 === month && now.getDate() >= day);
    if (!birthdayPassed) age -= 1;
  }
  return age;
}
