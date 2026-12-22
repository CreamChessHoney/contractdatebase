import { ForbiddenException } from '@nestjs/common';
import { scope, scopedArgs } from './track';

describe('인증 요청의 트랙 격리', () => {
  it('동시 요청마다 다른 조건을 붙이고 기존 unique, AND 필터를 유지한다', async () => {
    const args = { where: { id: 1n, AND: { nickname: '홍길동' } } };
    await Promise.all(
      (['ADULT', 'HIGH_SCHOOL'] as const).map((track) =>
        scope.run(track, async () => {
          await Promise.resolve();
          expect(scopedArgs('User', 'findUnique', args)).toEqual({
            where: { id: 1n, AND: [{ nickname: '홍길동' }, { track }] },
          });
        }),
      ),
    );
    expect(scopedArgs('User', 'findUnique', args)).toBe(args);
  });

  it.each([
    'count',
    'aggregate',
    'groupBy',
    'findMany',
    'updateMany',
    'deleteMany',
  ])(
    '%s에서 호출자가 다른 트랙을 지정해도 조회 범위가 커지지 않는다',
    (operation) => {
      scope.run('ADULT', () => {
        const args = { where: { track: 'HIGH_SCHOOL', AND: [{ id: 1n }] } };
        expect(scopedArgs('User', operation, args)).toEqual({
          where: {
            track: 'HIGH_SCHOOL',
            AND: [{ id: 1n }, { track: 'ADULT' }],
          },
        });
      });
    },
  );

  it('트랙 기준이 없는 모델은 거절한다', () => {
    expect(() =>
      scope.run('ADULT', () => scopedArgs('NewModel', 'findMany', {})),
    ).toThrow(ForbiddenException);
  });

  it('조건을 붙일 수 없는 생성 시점의 관계 조회를 거절한다', () => {
    expect(() =>
      scope.run('ADULT', () =>
        scopedArgs('Ticket', 'create', { include: { host: true } }),
      ),
    ).toThrow(ForbiddenException);
    const args = { data: { reason: 'test' }, select: { id: true } };
    expect(
      scope.run('ADULT', () => scopedArgs('Report', 'create', args)),
    ).toEqual(args);
  });

  it('메시지의 발신자와 방 참여자도 같은 트랙이어야 한다', () => {
    const args = scope.run('ADULT', () =>
      scopedArgs('ChatMessage', 'findMany', {}),
    );
    expect(args).toMatchObject({
      where: {
        AND: [
          {
            room: {
              ticket: { track: 'ADULT' },
              host: { track: 'ADULT' },
              guest: { track: 'ADULT' },
            },
            OR: [{ senderId: null }, { sender: { track: 'ADULT' } }],
          },
        ],
      },
    });
  });
});
