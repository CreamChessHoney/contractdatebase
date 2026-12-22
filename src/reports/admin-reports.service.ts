import { Injectable, NotFoundException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class AdminReportsService {
  constructor(private readonly db: PrismaService) {}

  async pending() {
    const rows = await this.db.report.findMany({
      where: { handledAt: null },
      orderBy: { id: 'asc' },
    });
    return rows.map(
      ({ id, roomId, targetId, reporterId, reason, createdAt, handledAt }) => ({
        id: String(id),
        roomId: String(roomId),
        targetId: String(targetId),
        reporterId: String(reporterId),
        reason,
        createdAt,
        handledAt,
      }),
    );
  }

  async markHandled(id: bigint) {
    // 한 명만 최초 처리 시각을 쓰고 나머지 요청도 같은 값을 돌려준다.
    await this.db.report.updateMany({
      where: { id, handledAt: null },
      data: { handledAt: new Date() },
    });
    const row = await this.db.report.findUnique({
      where: { id },
      select: { handledAt: true },
    });
    if (!row?.handledAt) throw new NotFoundException('신고를 찾을 수 없습니다');
    return { id: String(id), handledAt: row.handledAt };
  }
}
