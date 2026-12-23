import { ValidationPipe } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { isIP } from 'node:net';
import type { NextFunction, Request, Response } from 'express';

function list(name: string) {
  return (process.env[name] ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean);
}

function validateSecrets() {
  if (
    Boolean(process.env.MQTT_PASSWORD) !==
    Boolean(process.env.MQTT_ADMIN_PASSWORD)
  ) {
    throw new Error(
      'Set MQTT_PASSWORD and MQTT_ADMIN_PASSWORD together in production',
    );
  }
  const seen = new Set<string>();
  for (const name of [
    'JWT_SECRET',
    'ADMIN_TOKEN',
    'MQTT_PASSWORD',
    'MQTT_ADMIN_PASSWORD',
  ]) {
    const value = process.env[name];
    if (name !== 'JWT_SECRET' && !value) continue;
    if (
      !value ||
      value.trim().length < 32 ||
      /\s/.test(value) ||
      seen.has(value)
    ) {
      throw new Error(
        name +
          ' must be a separate random secret of at least 32 characters without spaces',
      );
    }
    seen.add(value);
  }
}

export function configureHttp(app: NestExpressApplication) {
  const production = process.env.NODE_ENV === 'production';
  if (production) validateSecrets();
  const origins = list('CORS_ORIGINS');
  for (const origin of origins) {
    if (
      !URL.canParse(origin) ||
      !/^https?:\/\//.test(origin) ||
      new URL(origin).origin !== origin ||
      (production && !origin.startsWith('https://'))
    )
      throw new Error(
        'CORS_ORIGINS must contain exact origins without paths (HTTPS in production)',
      );
  }
  const proxies = list('TRUST_PROXY_CIDR');
  for (const item of proxies) {
    const [ip, prefix, ...rest] = item.split('/');
    const family = isIP(ip);
    if (
      !family ||
      rest.length ||
      (prefix !== undefined &&
        (!/^[1-9]\d{0,2}$/.test(prefix) ||
          Number(prefix) > (family === 4 ? 32 : 128)))
    )
      throw new Error(
        'TRUST_PROXY_CIDR must contain specific proxy IPs or CIDRs',
      );
  }
  app.disable('x-powered-by');
  app.set('trust proxy', proxies.length ? proxies : false);
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    next();
  });
  app.setGlobalPrefix('api');
  app.useGlobalPipes(new ValidationPipe({ whitelist: true, transform: true }));
  if (origins.length)
    app.enableCors({
      origin: origins,
      credentials: true,
      exposedHeaders: ['Retry-After'],
    });
}
