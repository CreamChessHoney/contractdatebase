import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { AuthUser } from '../auth/jwt-auth.guard';
import type { Application, Prisma, Track } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { SessionQueue } from '../session/session-queue';
import {
  assertBeforeCheckInDeadline,
  eventEnd,
  matchSchedule,
  RETENTION,
} from '../session/time';
import type { CreateApplicationDto } from './dto/create-application.dto';

const options = { isolationLevel: 'ReadCommitted' } as const;

function serialize(row: Application) {
  return {
    ...row,
    id: String(row.id),
    ticketId: String(row.ticketId),
    guestId: String(row.guestId),
  };
}

// Acquire the same ticket lock as accept, confirm and cancel before changing applications.
async function lockOpen(
  tx: Prisma.TransactionClient,
  id: bigint,
  track: Track,
) {
  const result = await tx.ticket.updateMany({
    where: { id, track, status: 'OPEN' },
    data: { status: 'OPEN' },
  });
  if (!result.count) throw new ConflictException('모집이 종료된 티켓입니다');
}

@Injectable()
export class ApplicationsService {
  constructor(
    private readonly db: PrismaService,
    private readonly queue: SessionQueue,
  ) {}

  submit(
    ticketId: bigint,
    { userId: guestId, track }: AuthUser,
    dto: CreateApplicationDto,
  ) {
    return this.db.$transaction(async (tx) => {
      const ticket = await tx.ticket.findUnique({
        where: { id: ticketId, track },
        select: {
          hostId: true,
          preQuestions: true,
          eventDate: true,
          timeRange: true,
        },
      });
      if (!ticket) throw new NotFoundException('티켓을 찾을 수 없습니다');
      if (ticket.hostId === guestId)
        throw new ForbiddenException('자기 티켓에는 지원할 수 없습니다');
      const guest = await tx.user.findUnique({
        where: { id: guestId, track },
        select: { id: true },
      });
      if (!guest) throw new ForbiddenException('지원자 정보를 확인해 주세요');
      if (
        !Array.isArray(ticket.preQuestions) ||
        ticket.preQuestions.length !== dto.answers.length
      )
        throw new BadRequestException('사전 질문 수와 답변 수가 다릅니다');
      await lockOpen(tx, ticketId, track);
      const { dueAt } = matchSchedule(
        ticket.eventDate,
        ticket.timeRange,
        track,
      );
      const existing = await tx.application.findFirst({
        where: { ticketId, guestId, status: { in: ['PENDING', 'CHATTING'] } },
        select: { id: true },
      });
      if (existing) throw new ConflictException('이미 지원한 티켓입니다');
      const row = await tx.application.create({
        data: { ticketId, guestId, answers: dto.answers, message: dto.message },
      });
      assertBeforeCheckInDeadline(dueAt);
      return serialize(row);
    }, options);
  }

  async list(ticketId: bigint, { userId, track }: AuthUser) {
    const ticket = await this.db.ticket.findUnique({
      where: { id: ticketId, track },
      select: { hostId: true },
    });
    if (!ticket) throw new NotFoundException('티켓을 찾을 수 없습니다');
    if (ticket.hostId !== userId)
      throw new ForbiddenException('방장만 조회할 수 있습니다');
    const rows = await this.db.application.findMany({
      where: { ticketId, ticket: { track }, guest: { track } },
      orderBy: { id: 'desc' },
    });
    return rows.map(serialize);
  }

  async mine({ userId: guestId, track }: AuthUser) {
    const rows = await this.db.application.findMany({
      where: { guestId, ticket: { track }, guest: { track } },
      orderBy: { id: 'desc' },
    });
    return rows.map(serialize);
  }

  async close(id: bigint, { userId, track }: AuthUser) {
    const roomId = await this.db.$transaction(async (tx) => {
      const row = await tx.application.findUnique({
        where: { id, ticket: { track }, guest: { track } },
        select: {
          ticketId: true,
          guestId: true,
          ticket: {
            select: { hostId: true, eventDate: true },
          },
        },
      });
      if (!row) throw new NotFoundException('지원서를 찾을 수 없습니다');
      const { ticketId, guestId, ticket } = row;
      const { hostId } = ticket;
      if (hostId !== userId && guestId !== userId)
        throw new ForbiddenException('참여자만 종료할 수 있습니다');
      await lockOpen(tx, ticketId, track);
      const updated = await tx.application.updateMany({
        where: { id, ticketId, guestId, status: 'CHATTING' },
        data: { status: 'CLOSED' },
      });
      if (!updated.count)
        throw new ConflictException('예비 대화 중인 지원만 종료할 수 있습니다');
      const where = {
        applicationId: id,
        ticketId,
        guestId,
        hostId,
        sessionState: 'PRE_CHAT',
      } as const;
      const room = await tx.chatRoom.findUnique({
        where,
        select: { id: true },
      });
      if (!room) throw new ConflictException('연결된 예비 대화방이 없습니다');
      const expiresAt = eventEnd(ticket.eventDate, track);
      const closed = await tx.chatRoom.updateMany({
        where: { ...where, id: room.id },
        data: {
          sessionState: 'CLOSED',
          expiresAt,
          dueAt: new Date(expiresAt.getTime() + RETENTION),
        },
      });
      if (!closed.count)
        throw new ConflictException('이미 처리된 대화방입니다');
      return room.id;
    }, options);
    await this.queue.schedule(roomId);
    return { id: String(id), roomId: String(roomId), status: 'CLOSED' };
  }
}
