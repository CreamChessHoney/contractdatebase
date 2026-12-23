import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { AuthUser } from '../auth/jwt-auth.guard';
import type { Ticket } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SessionQueue } from '../session/session-queue';
import {
  assertBeforeCheckInDeadline,
  eventEnd,
  matchSchedule,
  RETENTION,
} from '../session/time';
import type { CreateTicketDto, TicketQueryDto } from './dto/ticket.dto';

function serialize(ticket: Ticket) {
  return {
    ...ticket,
    id: String(ticket.id),
    hostId: String(ticket.hostId),
    eventDate: ticket.eventDate.toISOString().slice(0, 10),
  };
}

@Injectable()
export class TicketsService {
  constructor(
    private readonly db: PrismaService,
    private readonly queue: SessionQueue,
  ) {}

  async create(user: AuthUser, dto: CreateTicketDto) {
    const host = await this.db.user.findUnique({
      where: { id: user.userId, track: user.track },
      select: { id: true, track: true },
    });
    if (!host) throw new ForbiddenException('방장 정보를 확인해 주세요');
    const eventDate = new Date(dto.eventDate);
    const { dueAt } = matchSchedule(eventDate, dto.timeRange, host.track);
    return this.db.$transaction(async (tx) => {
      const ticket = await tx.ticket.create({
        data: {
          hostId: host.id,
          track: host.track,
          region: dto.region,
          placeName: dto.placeName,
          eventDate,
          timeRange: dto.timeRange,
          story: dto.story,
          costLabel: dto.costLabel,
          skinshipRule:
            host.track === 'HIGH_SCHOOL' ? 'NONE' : dto.skinshipRule,
          callingRule: dto.callingRule,
          isUrgent: dto.isUrgent,
          preQuestions: dto.preQuestions,
        },
      });
      assertBeforeCheckInDeadline(dueAt);
      return serialize(ticket);
    });
  }

  async list(
    { track }: AuthUser,
    { status, region, eventDate }: TicketQueryDto,
  ) {
    const rows = await this.db.ticket.findMany({
      where: {
        track,
        status,
        region,
        eventDate: eventDate ? new Date(eventDate) : undefined,
      },
      orderBy: { id: 'desc' },
    });
    return rows.map(serialize);
  }

  async detail({ track }: AuthUser, id: bigint) {
    const row = await this.db.ticket.findUnique({
      where: { id, track },
      include: { _count: { select: { applications: true } } },
    });
    if (!row) throw new NotFoundException('티켓을 찾을 수 없습니다');
    const { _count, ...ticket } = row;
    return { ...serialize(ticket), applicationCount: _count.applications };
  }

  async cancel({ userId: hostId, track }: AuthUser, id: bigint) {
    const rooms = await this.db.$transaction(
      async (tx) => {
        const ticket = await tx.ticket.findUnique({
          where: { id, track },
          select: { hostId: true, eventDate: true },
        });
        if (!ticket) throw new NotFoundException('티켓을 찾을 수 없습니다');
        if (ticket.hostId !== hostId)
          throw new ForbiddenException('방장만 취소할 수 있습니다');

        // Match #36's lock order: claim OPEN before touching applications or rooms.
        const claim = await tx.ticket.updateMany({
          where: { id, hostId, track, status: 'OPEN' },
          data: { status: 'CANCELED' },
        });
        if (!claim.count)
          throw new ConflictException('모집이 종료된 티켓입니다');
        await tx.application.updateMany({
          where: { ticketId: id, status: { in: ['PENDING', 'CHATTING'] } },
          data: { status: 'CLOSED' },
        });
        const where = { ticketId: id, sessionState: 'PRE_CHAT' } as const;
        const pending = await tx.chatRoom.findMany({
          where,
          select: { id: true },
        });
        const expiresAt = eventEnd(ticket.eventDate, track);
        await tx.chatRoom.updateMany({
          where,
          data: {
            sessionState: 'CLOSED',
            expiresAt,
            dueAt: new Date(expiresAt.getTime() + RETENTION),
          },
        });
        return pending;
      },
      { isolationLevel: 'ReadCommitted' },
    );

    await Promise.all(rooms.map((room) => this.queue.schedule(room.id)));
    return { id: String(id), status: 'CANCELED' };
  }
}
