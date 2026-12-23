import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppController } from '../src/app.controller';
import { AppService } from '../src/app.service';

describe('AppController (e2e)', () => {
  let app: INestApplication<App>;

  beforeEach(async () => {
    const moduleFixture: TestingModule = await Test.createTestingModule({
      // This smoke test runs even when DATABASE_URL points to a developer DB.
      // Only the dedicated MySQL suites boot AppModule and its background jobs.
      controllers: [AppController],
      providers: [AppService],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  it('/ (GET)', () => {
    return request(app.getHttpServer())
      .get('/')
      .expect(200)
      .expect('Hello World!');
  });

  it('일반 E2E는 개발자 브로커의 관리 및 발행 자격을 상속하지 않는다', () => {
    expect(
      Boolean(process.env.MQTT_ADMIN_PASSWORD || process.env.MQTT_PASSWORD),
    ).toBe(false);
  });

  afterEach(async () => {
    await app.close();
  });
});
