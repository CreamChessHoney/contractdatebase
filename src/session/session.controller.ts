import { Body, Controller, Param, Post, UseGuards } from '@nestjs/common';
import { IsIn } from 'class-validator';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard, type AuthUser } from '../auth/jwt-auth.guard';
import { PositiveIdPipe } from '../common/positive-id.pipe';
import { SessionStateService } from './session-state.service';

class VoteDto {
  @IsIn(['END', 'EXTEND'])
  vote: 'END' | 'EXTEND';
}

@Controller('chat-rooms')
@UseGuards(JwtAuthGuard)
export class SessionController {
  constructor(private readonly sessions: SessionStateService) {}

  @Post(':id/check-in')
  async checkIn(
    @Param('id', PositiveIdPipe) id: bigint,
    @CurrentUser() user: AuthUser,
  ) {
    const sessionState = await this.sessions.checkIn(id, user.userId);
    return { sessionState };
  }

  @Post(':id/vote')
  async vote(
    @Param('id', PositiveIdPipe) id: bigint,
    @CurrentUser() user: AuthUser,
    @Body() dto: VoteDto,
  ) {
    const sessionState = await this.sessions.vote(id, user.userId, dto.vote);
    return { sessionState };
  }
}
