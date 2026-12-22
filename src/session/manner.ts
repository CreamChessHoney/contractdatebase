import type {
  ChatRoom,
  Prisma,
  SessionState,
} from '../generated/prisma/client';

const NO_SHOW_PENALTY = 1;
const COMPLETION_REWARD = 0.1;

// Called only after a successful conditional state change in the same transaction.
export async function applyManner(
  tx: Prisma.TransactionClient,
  room: ChatRoom,
  to: SessionState,
) {
  if (to === 'NO_SHOW') {
    // Without one recorded arrival there is no evidence against either individual.
    if (Boolean(room.hostCheckedAt) === Boolean(room.guestCheckedAt)) return;
    const id = room.hostCheckedAt ? room.guestId : room.hostId;
    const user = await tx.user.update({
      where: { id },
      data: { noShowCount: { increment: 1 } },
      select: { mannerScore: true },
    });
    await tx.user.update({
      where: { id },
      data: {
        mannerScore: Math.max(0, user.mannerScore.toNumber() - NO_SHOW_PENALTY),
      },
    });
  }
  if (to === 'CLOSED' && room.sessionState === 'ENDING_PROMPT') {
    await tx.user.updateMany({
      where: {
        id: { in: [room.hostId, room.guestId] },
        mannerScore: { lt: 99.9 },
      },
      data: { mannerScore: { increment: COMPLETION_REWARD } },
    });
  }
}
