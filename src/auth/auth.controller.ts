import { AccessSessions } from './access-sessions';
import { RoomAccess } from '../mqtt/room-access';
import type { Response } from 'express';
import { KakaoOAuth } from './kakao-oauth';
import { KakaoCodeDto } from './dto/kakao-code.dto';
import { RateLimit } from '../common/rate-limit';
import { CurrentUser } from './current-user.decorator';
import { JwtAuthGuard, type AuthUser } from './jwt-auth.guard';
import { RefreshDto } from './dto/refresh.dto';
import {
  Body,
  Controller,
  Header,
  Headers,
  Res,
  HttpCode,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AuthService } from './auth.service';
import { DevLoginDto } from './dto/dev-login.dto';
import { KakaoLoginDto } from './dto/kakao-login.dto';

@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly sessions: AccessSessions,
    private readonly oauth: KakaoOAuth,
    private readonly subscriptions: RoomAccess,
  ) {}

  @Post('kakao/start')
  @RateLimit('login')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  start(@Res({ passthrough: true }) response: Response) {
    return this.oauth.start(response);
  }

  @Post('kakao/code')
  @RateLimit('login')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  async exchange(
    @Body() dto: KakaoCodeDto,
    @Headers('cookie') cookie: string | undefined,
    @Res({ passthrough: true }) response: Response,
  ) {
    const accessToken = await this.oauth.exchange(dto, cookie, response);
    return this.auth.kakaoLogin({
      accessToken,
      nickname: dto.nickname,
      gender: dto.gender,
      verifyEmail: dto.verifyEmail,
    });
  }

  @Post('kakao')
  @RateLimit('login')
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  kakaoLogin(@Body() dto: KakaoLoginDto) {
    return this.auth.kakaoLogin(dto);
  }

  @Post('dev')
  @RateLimit('login')
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  devLogin(@Body() dto: DevLoginDto) {
    return this.auth.devLogin(dto);
  }

  @Post('refresh')
  @RateLimit('refresh')
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  refresh(@Body() dto: RefreshDto) {
    return this.sessions.rotate(dto.refreshToken);
  }

  @Post('logout')
  @UseGuards(JwtAuthGuard)
  @HttpCode(204)
  async logout(@CurrentUser() user: AuthUser) {
    await this.sessions.close(user.sessionId!);
    await this.subscriptions.revoke({ sessionId: user.sessionId });
  }
}
