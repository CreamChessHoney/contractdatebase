import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard, type AuthUser } from '../auth/jwt-auth.guard';
import { PositiveIdPipe } from '../common/positive-id.pipe';
import { CreateTicketDto, TicketQueryDto } from './dto/ticket.dto';
import { TicketsService } from './tickets.service';

@Controller('tickets')
@UseGuards(JwtAuthGuard)
export class TicketsController {
  constructor(private readonly tickets: TicketsService) {}

  @Post()
  create(@CurrentUser() user: AuthUser, @Body() dto: CreateTicketDto) {
    return this.tickets.create(user, dto);
  }

  @Get()
  list(@CurrentUser() user: AuthUser, @Query() query: TicketQueryDto) {
    return this.tickets.list(user, query);
  }

  @Get(':id')
  detail(
    @CurrentUser() user: AuthUser,
    @Param('id', PositiveIdPipe) id: bigint,
  ) {
    return this.tickets.detail(user, id);
  }

  @Patch(':id/cancel')
  cancel(
    @CurrentUser() user: AuthUser,
    @Param('id', PositiveIdPipe) id: bigint,
  ) {
    return this.tickets.cancel(user, id);
  }
}
