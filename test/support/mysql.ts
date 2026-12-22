import { randomUUID } from 'node:crypto';
import type { PrismaService } from '../../src/prisma/prisma.service';

// Integration tests insert their own records. Only run on a dedicated test database.
export const mysql =
  process.env.DATABASE_URL &&
  new URL(process.env.DATABASE_URL).pathname.startsWith('/oneul_test_')
    ? describe
    : describe.skip;

export async function makeTicket(db: PrismaService, guestCount = 1) {
  const key = randomUUID();
  const users = await Promise.all(
    Array.from({ length: guestCount + 1 }, (_, index) =>
      db.user.create({
        data: {
          kakaoId: key + index,
          nickname: 'test',
          gender: index === 0 ? 'M' : 'F',
          track: 'ADULT',
        },
      }),
    ),
  );
  const [host, ...guests] = users;
  const ticket = await db.ticket.create({
    data: {
      hostId: host.id,
      track: host.track,
      region: 'ETC',
      placeName: 'test',
      eventDate: new Date(Date.now() + 2 * 86400000),
      timeRange: '12:00~18:00',
      story: '',
      costLabel: '',
      skinshipRule: 'NONE',
      callingRule: 'POLITE',
      preQuestions: [],
      applications: {
        create: guests.map((guest) => ({
          guestId: guest.id,
          answers: [],
          message: '',
        })),
      },
    },
    include: { applications: { orderBy: { id: 'asc' } } },
  });
  const ticketId = ticket.id;
  const createRoom = async (index = 0) => {
    const application = ticket.applications[index];
    await db.application.update({
      where: { id: application.id },
      data: { status: 'CHATTING' },
    });
    return db.chatRoom.create({
      data: {
        ticketId,
        applicationId: application.id,
        hostId: host.id,
        guestId: application.guestId,
      },
    });
  };
  const cleanup = async () => {
    await db.report.deleteMany({ where: { room: { ticketId } } });
    await db.chatMessage.deleteMany({ where: { room: { ticketId } } });
    await db.chatRoom.deleteMany({ where: { ticketId } });
    await db.application.deleteMany({ where: { ticketId } });
    await db.ticket.delete({ where: { id: ticketId } });
    await db.user.deleteMany({
      where: { id: { in: users.map((user) => user.id) } },
    });
  };
  return { host, guests, ticket, createRoom, cleanup };
}
