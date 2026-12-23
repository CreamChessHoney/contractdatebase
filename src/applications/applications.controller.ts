import { Body, Controller, Get, Param, Post, UseGuards } from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard, type AuthUser } from '../auth/jwt-auth.guard';
import { PositiveIdPipe } from '../common/positive-id.pipe';
import { ApplicationsService } from './applications.service';
import { CreateApplicationDto } from './dto/create-application.dto';

@Controller()
@UseGuards(JwtAuthGuard)
export class ApplicationsController {
  constructor(private readonly applications: ApplicationsService) {}

  @Post('tickets/:id/applications')
  submit(
    @Param('id', PositiveIdPipe) id: bigint,
    @CurrentUser() user: AuthUser,
    @Body() dto: CreateApplicationDto,
  ) {
    return this.applications.submit(id, user, dto);
  }

  @Get('tickets/:id/applications')
  list(@Param('id', PositiveIdPipe) id: bigint, @CurrentUser() user: AuthUser) {
    return this.applications.list(id, user);
  }

  @Get('applications/me')
  mine(@CurrentUser() user: AuthUser) {
    return this.applications.mine(user);
  }

  @Post('applications/:id/close')
  close(
    @Param('id', PositiveIdPipe) id: bigint,
    @CurrentUser() user: AuthUser,
  ) {
    return this.applications.close(id, user);
  }
}
