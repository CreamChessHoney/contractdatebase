import { Controller, Param, Post, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard, type AuthUser } from '../auth/jwt-auth.guard';
import { PositiveIdPipe } from '../common/positive-id.pipe';
import { MatchingService } from './matching.service';

@Controller('applications')
@UseGuards(JwtAuthGuard)
export class MatchingController {
  constructor(private readonly matching: MatchingService) {}

  @Post(':id/accept-chat')
  accept(
    @Param('id', PositiveIdPipe) id: bigint,
    @CurrentUser() user: AuthUser,
  ) {
    return this.matching.accept(id, user);
  }

  @Post(':id/confirm')
  confirm(
    @Param('id', PositiveIdPipe) id: bigint,
    @CurrentUser() user: AuthUser,
  ) {
    return this.matching.confirm(id, user);
  }
}
