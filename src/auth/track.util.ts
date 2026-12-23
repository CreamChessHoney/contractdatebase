import type { Track } from '../generated/prisma/client';

export interface AgeInfo {
  birthyear?: string | null;
  birthday?: string | null;
  ageRange?: string | null;
}

const ADULT_MIN_AGE = 19;

// The 15~19 range straddles the boundary. Unknown age cannot establish either track.
export function resolveTrack(
  info: AgeInfo,
  now = new Date(Date.now()),
): Track | null {
  const { birthyear, birthday, ageRange } = info;
  if (!birthyear) {
    const range = /^(\d{2})~(\d{2})?$/.exec(ageRange ?? '');
    if (
      !range ||
      Number(range[1]) < 20 ||
      (range[2] && Number(range[2]) < Number(range[1]))
    )
      return null;
    return 'ADULT';
  }
  const today = new Date(now.getTime() + 9 * 3600000);
  const year = Number(birthyear);
  if (
    !/^\d{4}$/.test(birthyear) ||
    year < 1900 ||
    year > today.getUTCFullYear()
  )
    return null;
  let age = today.getUTCFullYear() - year;
  if (birthday) {
    if (!/^\d{4}$/.test(birthday)) return null;
    const month = Number(birthday.slice(0, 2));
    const day = Number(birthday.slice(2));
    const dob = new Date(Date.UTC(year, month - 1, day));
    if (
      dob.getUTCMonth() !== month - 1 ||
      dob.getUTCDate() !== day ||
      dob > today
    )
      return null;
    if ((today.getUTCMonth() + 1) * 100 + today.getUTCDate() < Number(birthday))
      age--;
  } else if (age === ADULT_MIN_AGE) return null;
  return age >= ADULT_MIN_AGE ? 'ADULT' : 'HIGH_SCHOOL';
}
