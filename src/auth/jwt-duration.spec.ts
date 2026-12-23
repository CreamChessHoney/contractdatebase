import { jwtSeconds } from './jwt-duration';
it.each([
  [undefined, 900],
  ['900', 900],
  ['1s', 1],
  ['15m', 900],
  ['1h', 3600],
  ['7d', 604800],
] as const)('JWT 만료 설정 %s는 %i초', (value, expected) => {
  expect(jwtSeconds(value)).toBe(expected);
});
it.each(['bad', '0', '-1', '0s', '1ms', '1000000000000000d', ''])(
  '잘못된 JWT 만료 설정 %s를 거절한다',
  (value) => {
    expect(() => jwtSeconds(value)).toThrow('JWT_EXPIRES_IN');
  },
);
