import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import type { AuthUser } from '../auth/jwt-auth.guard';
import type { ChatMessage, Prisma } from '../generated/prisma/client';
import { MqttService } from '../mqtt/mqtt.service';
import { PrismaService } from '../prisma/prisma.service';
import { SessionStateService } from '../session/session-state.service';
import { CHECK_IN_WINDOW } from '../session/time';

const profile = {
  select: {
    id: true,
    nickname: true,
    gender: true,
    isVerified: true,
    mannerScore: true,
  },
} as const;
const select = {
  id: true,
  ticketId: true,
  applicationId: true,
  sessionState: true,
  contractCode: true,
  expiresAt: true,
  dueAt: true,
  hostCheckedAt: true,
  guestCheckedAt: true,
  hostVote: true,
  guestVote: true,
  host: profile,
  guest: profile,
} as const;
type Room = Prisma.ChatRoomGetPayload<{ select: typeof select }>;

function assertMessageDeadline({ sessionState, dueAt, expiresAt }: Room) {
  const now = Date.now();
  if (
    (sessionState === 'MATCHED' && (!dueAt || dueAt.getTime() <= now)) ||
    ((sessionState === 'MATCHED' || sessionState === 'ACTIVE_DATE') &&
      (!expiresAt || expiresAt.getTime() <= now))
  )
    throw new ConflictException('메시지 전송 시간이 지났습니다');
}

function serializeRoom(room: Room, userId: bigint) {
  const { host, guest, id, ticketId, applicationId } = room;
  const partner = host.id === userId ? guest : host;
  const checkInDeadline = room.sessionState === 'MATCHED' ? room.dueAt : null;
  return {
    sessionState: room.sessionState,
    passActive:
      room.sessionState === 'ACTIVE_DATE' &&
      !!room.expiresAt &&
      room.expiresAt.getTime() > Date.now(),
    hasCheckedIn:
      (userId === host.id ? room.hostCheckedAt : room.guestCheckedAt) !== null,
    hasVoted: (userId === host.id ? room.hostVote : room.guestVote) !== 'NONE',
    checkInOpensAt: checkInDeadline
      ? new Date(checkInDeadline.getTime() - CHECK_IN_WINDOW)
      : null,
    checkInDeadline,
    voteDeadline: room.sessionState === 'ENDING_PROMPT' ? room.dueAt : null,
    contractCode: room.contractCode,
    expiresAt: room.expiresAt,
    id: String(id),
    ticketId: String(ticketId),
    applicationId: String(applicationId),
    partner: {
      ...partner,
      id: String(partner.id),
      mannerScore: String(partner.mannerScore),
    },
  };
}

function serializeMessage(row: ChatMessage) {
  return {
    ...row,
    id: String(row.id),
    roomId: String(row.roomId),
    senderId: row.senderId?.toString() ?? null,
  };
}

@Injectable()
export class ChatRoomsService {
  private readonly logger = new Logger(ChatRoomsService.name);
  constructor(
    private readonly db: PrismaService,
    private readonly sessions: SessionStateService,
    private readonly mqtt: MqttService,
  ) {}

  async list({ userId, track }: AuthUser) {
    const rooms = await this.db.chatRoom.findMany({
      where: {
        ticket: { track },
        OR: [{ hostId: userId }, { guestId: userId }],
      },
      select,
      orderBy: { id: 'desc' },
    });
    return rooms.map((room) => serializeRoom(room, userId));
  }

  private async participant(
    db: Prisma.TransactionClient,
    id: bigint,
    { userId, track }: AuthUser,
  ) {
    const room = await db.chatRoom.findUnique({
      where: { id, ticket: { track } },
      select,
    });
    if (!room) throw new NotFoundException('채팅방을 찾을 수 없습니다');
    if (userId !== room.host.id && userId !== room.guest.id)
      throw new ForbiddenException('채팅방 참여자만 접근할 수 있습니다');
    return room;
  }

  async detail(id: bigint, user: AuthUser) {
    return serializeRoom(
      await this.participant(this.db, id, user),
      user.userId,
    );
  }

  async messages(
    roomId: bigint,
    user: AuthUser,
    limit: number,
    cursor?: bigint,
  ) {
    await this.participant(this.db, roomId, user);
    const rows = await this.db.chatMessage.findMany({
      where: { roomId, id: cursor === undefined ? undefined : { lt: cursor } },
      orderBy: { id: 'desc' },
      take: limit + 1,
    });
    const items = rows.slice(0, limit).map(serializeMessage);
    return {
      items,
      nextCursor: rows.length > limit ? items[limit - 1].id : null,
    };
  }

  async send(roomId: bigint, user: AuthUser, content: string) {
    const row = await this.db.$transaction(
      async (tx) => {
        const room = await this.participant(tx, roomId, user);
        const { sessionState } = room;
        if (!this.sessions.canSendMessage(sessionState))
          throw new ConflictException('메시지를 보낼 수 없는 상태입니다');
        // A conditional no-op UPDATE locks the room through INSERT, including after a concurrent close.
        const locked = await tx.chatRoom.updateMany({
          where: {
            id: roomId,
            hostId: room.host.id,
            guestId: room.guest.id,
            sessionState,
            dueAt: room.dueAt,
            expiresAt: room.expiresAt,
            ticket: { status: { not: 'CANCELED' } },
          },
          data: { sessionState },
        });
        if (!locked.count)
          throw new ConflictException('채팅방 상태가 변경되었습니다');
        // The deadline can pass while waiting for the lock or for the INSERT.
        assertMessageDeadline(room);
        const message = await tx.chatMessage.create({
          data: { roomId, senderId: user.userId, content, msgType: 'TEXT' },
        });
        assertMessageDeadline(room);
        return message;
      },
      { isolationLevel: 'ReadCommitted' },
    );
    const message = serializeMessage(row);
    try {
      await this.mqtt.publish(roomId, {
        type: 'CHAT_MESSAGE',
        roomId: message.roomId,
        messageId: message.id,
        content: message.content,
        createdAt: row.createdAt.toISOString(),
        msgType: 'TEXT',
        senderId: String(user.userId),
      });
    } catch {
      this.logger.warn(
        `메시지 ${message.id} 실시간 발행 실패. DB 저장은 완료되었습니다`,
      );
    }
    return message;
  }
}
