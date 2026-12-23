import {
  Body,
  Controller,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/current-user.decorator';
import { JwtAuthGuard, type AuthUser } from '../auth/jwt-auth.guard';
import { PositiveIdPipe } from '../common/positive-id.pipe';
import { RateLimit } from '../common/rate-limit';
import { ChatRoomsService } from './chat-rooms.service';
import { MessageQueryDto, SendMessageDto } from './dto/message.dto';

@Controller('chat-rooms')
@UseGuards(JwtAuthGuard)
export class ChatRoomsController {
  constructor(private readonly rooms: ChatRoomsService) {}

  @Get()
  list(@CurrentUser() user: AuthUser) {
    return this.rooms.list(user);
  }

  @Get(':id')
  detail(
    @Param('id', PositiveIdPipe) id: bigint,
    @CurrentUser() user: AuthUser,
  ) {
    return this.rooms.detail(id, user);
  }

  @Get(':id/messages')
  messages(
    @Param('id', PositiveIdPipe) id: bigint,
    @CurrentUser() user: AuthUser,
    @Query() query: MessageQueryDto,
  ) {
    const cursor = query.cursor
      ? new PositiveIdPipe().transform(query.cursor)
      : undefined;
    return this.rooms.messages(id, user, Number(query.limit), cursor);
  }

  @Post(':id/messages')
  @RateLimit('chat')
  send(
    @Param('id', PositiveIdPipe) id: bigint,
    @CurrentUser() user: AuthUser,
    @Body() dto: SendMessageDto,
  ) {
    return this.rooms.send(id, user, dto.content);
  }
}
