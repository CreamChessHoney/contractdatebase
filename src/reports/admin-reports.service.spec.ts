import { NotFoundException } from '@nestjs/common';
import type { PrismaService } from '../prisma/prisma.service';
import { AdminReportsService } from './admin-reports.service';

jest.mock('../prisma/prisma.service', () => ({ PrismaService: class {} }));

it('갱신 직후 같은 ID로 접수된 미처리 신고에 성공을 반환하지 않는다', async () => {
  const report = {
    updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    findUnique: jest.fn().mockResolvedValue({ handledAt: null }),
  };
  const service = new AdminReportsService({
    report,
  } as unknown as PrismaService);
  await expect(service.markHandled(1n)).rejects.toThrow(NotFoundException);
});
