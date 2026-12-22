import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { PrismaClientKnownRequestError } from '@prisma/client/runtime/client';
import { Test } from '@nestjs/testing';
import { PrismaService } from '../prisma/prisma.service';
import { ReportsService } from './reports.service';

jest.mock('../prisma/prisma.service', () => ({ PrismaService: class {} }));
jest.mock('../generated/prisma/client', () => ({
  Prisma: { PrismaClientKnownRequestError },
}));

describe('ReportsService', () => {
  const findUnique = jest.fn();
  const create = jest.fn();
  let service: ReportsService;

  beforeEach(async () => {
    jest.clearAllMocks();
    findUnique.mockResolvedValue({ hostId: 10n, guestId: 20n });
    create.mockResolvedValue({ id: 42n, createdAt: new Date() });
    const module = await Test.createTestingModule({
      providers: [
        ReportsService,
        {
          provide: PrismaService,
          useValue: { chatRoom: { findUnique }, report: { create } },
        },
      ],
    }).compile();
    service = module.get(ReportsService);
  });

  it.each([
    [10n, 20n],
    [20n, 10n],
  ])('신고자 %s의 상대방을 %s로 지정한다', async (reporterId, targetId) => {
    await service.create(1n, reporterId, '욕설');
    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { roomId: 1n, reporterId, targetId, reason: '욕설' },
      }),
    );
  });

  it('같은 방에서 중복 신고하면 409로 거절한다', async () => {
    create.mockRejectedValueOnce(
      new PrismaClientKnownRequestError('Duplicate', {
        code: 'P2002',
        clientVersion: 'test',
      }),
    );
    await expect(service.create(1n, 10n, '욕설')).rejects.toThrow(
      ConflictException,
    );
  });

  it('참여자가 아니면 신고를 저장하지 않는다', async () => {
    await expect(service.create(1n, 30n, '욕설')).rejects.toThrow(
      ForbiddenException,
    );
    expect(create).not.toHaveBeenCalled();
  });

  it('없는 방에는 신고를 저장하지 않는다', async () => {
    findUnique.mockResolvedValueOnce(null);
    await expect(service.create(2n, 10n, '욕설')).rejects.toThrow(
      NotFoundException,
    );
    expect(create).not.toHaveBeenCalled();
  });
});
