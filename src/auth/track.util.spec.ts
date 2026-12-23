import { resolveTrack } from './track.util';

const before = new Date('2026-12-23T14:59:59.999Z');
const day = new Date('2026-12-23T15:00:00.000Z');

describe('연령 근거와 한국 기준 생일', () => {
  it('만 19세가 되는 날 0시부터 성인으로 구분한다', () => {
    const birth = { birthyear: '2007', birthday: '1224' };
    expect(resolveTrack(birth, before)).toBe('HIGH_SCHOOL');
    expect(resolveTrack(birth, day)).toBe('ADULT');
  });
  it.each([
    {},
    { ageRange: '15~19' },
    { ageRange: '20오류' },
    { ageRange: '20~10' },
    { birthyear: '2007' },
    { birthyear: '2006', birthday: '0230' },
    { birthyear: '2030', birthday: '0101' },
  ])('판별할 수 없는 연령을 자동 배정하지 않는다 %j', (value) => {
    expect(resolveTrack(value, day)).toBeNull();
  });
  it.each([
    ['20~29', 'ADULT'],
    ['90~', 'ADULT'],
  ])('성인 연령대 %s', (ageRange, expected) => {
    expect(resolveTrack({ ageRange }, day)).toBe(expected);
  });
});
