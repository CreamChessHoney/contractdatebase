// jsonwebtoken interprets unitless strings as milliseconds. Always pass seconds.
export function jwtSeconds(value = '15m') {
  const match = /^([1-9]\d*)([smhd]?)$/.exec(value);
  const scale: Record<string, number> = {
    '': 1,
    s: 1,
    m: 60,
    h: 3600,
    d: 86400,
  };
  if (match) {
    const seconds = Number(match[1]) * scale[match[2]];
    if (Number.isSafeInteger(seconds)) return seconds;
  }
  throw new Error(
    'JWT_EXPIRES_IN must be positive seconds or a duration such as 15m',
  );
}
