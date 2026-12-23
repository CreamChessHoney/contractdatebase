import { AccessSessions } from './access-sessions';
import { KakaoOAuth } from './kakao-oauth';
import { RuntimeRedis } from '../common/runtime-redis';
import { Module, Global } from '@nestjs/common';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { JwtAuthGuard } from './jwt-auth.guard';
import { KakaoService } from './kakao.service';

@Global()
@Module({
  controllers: [AuthController],
  providers: [
    RuntimeRedis,
    AccessSessions,
    AuthService,
    KakaoOAuth,
    KakaoService,
    JwtAuthGuard,
  ],
  exports: [RuntimeRedis, AccessSessions, JwtAuthGuard],
})
export class AuthModule {}
