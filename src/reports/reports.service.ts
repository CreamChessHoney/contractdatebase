import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class ReportsService {
  constructor(private readonly prisma: PrismaService) {}

  async create(roomId: bigint, reporterId: bigint, reason: string) {
    const room = await this.prisma.chatRoom.findUnique({
      where: { id: roomId },
      select: { hostId: true, guestId: true },
    });
    if (!room) throw new NotFoundException('채팅방을 찾을 수 없습니다');
    if (reporterId !== room.hostId && reporterId !== room.guestId) {
      throw new ForbiddenException('채팅방 참여자만 신고할 수 있습니다');
    }

    const targetId = reporterId === room.hostId ? room.guestId : room.hostId;
    try {
      const report = await this.prisma.report.create({
        data: { roomId, reporterId, targetId, reason },
        select: { id: true, createdAt: true },
      });
      return { id: report.id.toString(), createdAt: report.createdAt };
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('이미 신고한 채팅방입니다');
      }
      throw error;
    }
  }
}
