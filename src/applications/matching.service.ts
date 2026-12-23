import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { AuthUser } from '../auth/jwt-auth.guard';
import type { Prisma } from '../generated/prisma/client';
import { MqttService } from '../mqtt/mqtt.service';
import { PrismaService } from '../prisma/prisma.service';
import { SessionQueue } from '../session/session-queue';
import { SessionStateService } from '../session/session-state.service';
import {
  assertBeforeCheckInDeadline,
  matchSchedule,
  RETENTION,
} from '../session/time';

const CHAT_LIMIT = 3;
const transactionOptions = { isolationLevel: 'ReadCommitted' } as const;

@Injectable()
export class MatchingService {
  private readonly logger = new Logger(MatchingService.name);

  constructor(
    private readonly db: PrismaService,
    private readonly sessions: SessionStateService,
    private readonly queue: SessionQueue,
    private readonly mqtt: MqttService,
  ) {}

  private async claim(
    tx: Prisma.TransactionClient,
    id: bigint,
    user: AuthUser,
    next: 'CHATTING' | 'CONFIRMED',
  ) {
    const { userId: hostId, track } = user;
    if (track !== 'HIGH_SCHOOL' && track !== 'ADULT')
      throw new ForbiddenException();
    const row = await tx.application.findUnique({
      where: { id, ticket: { track, host: { track } }, guest: { track } },
      select: {
        ticketId: true,
        guestId: true,
        ticket: { select: { hostId: true, eventDate: true, timeRange: true } },
      },
    });
    if (!row) throw new NotFoundException('지원서를 찾을 수 없습니다');
    if (row.ticket.hostId !== hostId)
      throw new ForbiddenException('방장만 처리할 수 있습니다');
    const { ticketId, guestId } = row;
    if (guestId === hostId)
      throw new ConflictException('본인 지원서는 처리할 수 없습니다');

    // InnoDB takes an exclusive row lock even for OPEN -> OPEN. All decisions
    // acquire the ticket first. READ COMMITTED sees the preceding winner after a wait.
    const accepting = next === 'CHATTING';
    const ticket = await tx.ticket.updateMany({
      where: { id: ticketId, hostId, track, status: 'OPEN' },
      data: { status: accepting ? 'OPEN' : 'MATCHED' },
    });
    if (!ticket.count) throw new ConflictException('모집이 종료된 티켓입니다');
    const result = await tx.application.updateMany({
      where: {
        id,
        ticketId,
        guestId,
        status: accepting ? 'PENDING' : 'CHATTING',
      },
      data: { status: next },
    });
    if (!result.count)
      throw new ConflictException('이미 처리됐거나 잘못된 지원 상태입니다');
    return { participants: { ticketId, guestId, hostId }, ticket: row.ticket };
  }

  accept(id: bigint, user: AuthUser) {
    return this.db.$transaction(async (tx) => {
      const { participants, ticket } = await this.claim(
        tx,
        id,
        user,
        'CHATTING',
      );
      const { dueAt } = matchSchedule(
        ticket.eventDate,
        ticket.timeRange,
        user.track,
      );
      const others = await tx.application.findMany({
        where: {
          ticketId: participants.ticketId,
          status: 'CHATTING',
          id: { not: id },
        },
        select: { guestId: true },
        take: CHAT_LIMIT,
      });
      if (others.length >= CHAT_LIMIT)
        throw new ConflictException('예비 대화는 티켓당 3개까지 가능합니다');
      if (others.some((row) => row.guestId === participants.guestId))
        throw new ConflictException('이미 대화 중인 지원자입니다');
      const room = await tx.chatRoom.create({
        data: { ...participants, applicationId: id },
      });
      assertBeforeCheckInDeadline(dueAt);
      return { roomId: String(room.id), status: 'CHATTING' };
    }, transactionOptions);
  }

  async confirm(id: bigint, user: AuthUser) {
    const { roomId, contractCode, expiresAt, message, others } =
      await this.db.$transaction(async (tx) => {
        const { participants } = await this.claim(tx, id, user, 'CONFIRMED');
        const { ticketId } = participants;
        const where = { applicationId: id, ...participants };
        const room = await tx.chatRoom.findUnique({ where });
        if (!room)
          throw new ConflictException('지원서에 연결된 대화방이 없습니다');

        await tx.application.updateMany({
          where: { ticketId, status: { in: ['PENDING', 'CHATTING'] } },
          data: { status: 'CLOSED' },
        });
        await this.sessions.transition(room.id, 'CONFIRM', tx);
        const { contractCode, expiresAt, dueAt } =
          await tx.chatRoom.findUniqueOrThrow({ where });
        if (!contractCode || !expiresAt || !dueAt)
          throw new ConflictException('계약 발급 실패');

        // Unselected chats are read-only and subject to retention, with no completion reward.
        const siblings = { ticketId, sessionState: 'PRE_CHAT' } as const;
        const others = await tx.chatRoom.findMany({
          where: siblings,
          select: { id: true },
        });
        await tx.chatRoom.updateMany({
          where: siblings,
          data: {
            sessionState: 'CLOSED',
            expiresAt,
            dueAt: new Date(expiresAt.getTime() + RETENTION),
          },
        });
        const message = await tx.chatMessage.create({
          data: {
            roomId: room.id,
            msgType: 'CONTRACT',
            senderId: null,
            content: contractCode,
          },
        });
        assertBeforeCheckInDeadline(dueAt);
        return { roomId: room.id, contractCode, expiresAt, message, others };
      }, transactionOptions);

    await Promise.all(
      [roomId, ...others.map((r) => r.id)].map((room) =>
        this.queue.schedule(room),
      ),
    );
    try {
      await this.mqtt.publish(roomId, {
        type: 'CHAT_MESSAGE',
        roomId: String(roomId),
        messageId: String(message.id),
        createdAt: message.createdAt.toISOString(),
        msgType: 'CONTRACT',
        senderId: null,
        content: message.content,
      });
    } catch {
      this.logger.warn(
        `계약 메시지 ${message.id} 실시간 발행 실패. DB 저장은 완료되었습니다`,
      );
    }
    return {
      roomId: String(roomId),
      status: 'CONFIRMED',
      contractCode,
      expiresAt,
    };
  }
}
