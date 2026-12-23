import {
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleDestroy,
  OnModuleInit,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { AccessSessions } from '../auth/access-sessions';
import type { AuthUser } from '../auth/jwt-auth.guard';
import { PrismaService } from '../prisma/prisma.service';
import type { SessionState } from '../generated/prisma/client';
import { BrokerControl } from './broker-control';

const lifetime = 10 * 60_000;
const sweepMs = 15_000;
type Grant = { name: string; roomId: bigint; tag: string; deadline: number };
function parse(name: string): Grant[] {
  const match =
    /^oneul-([1-9]\d{0,18})-([0-9a-f]{64})-(\d{13})-[0-9a-f]{24}$/.exec(name);
  if (!match) return [];
  return [
    {
      name,
      roomId: BigInt(match[1]),
      tag: match[2],
      deadline: Number(match[3]),
    },
  ];
}

@Injectable()
export class RoomAccess implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RoomAccess.name);
  private timer?: NodeJS.Timeout;
  private running?: Promise<void>;
  private readonly expirations = new Map<string, NodeJS.Timeout>();
  constructor(
    private readonly db: PrismaService,
    private readonly sessions: AccessSessions,
    private readonly control: BrokerControl,
  ) {}

  onModuleInit() {
    if (!this.control.enabled) return;
    this.timer = setInterval(() => {
      void this.reconcile();
    }, sweepMs);
    void this.reconcile();
  }
  async onModuleDestroy() {
    clearInterval(this.timer);
    await this.running;
    for (const timer of this.expirations.values()) clearTimeout(timer);
    this.expirations.clear();
  }

  private expireAt(name: string, deadline: number) {
    if (this.expirations.has(name)) return;
    const timer = setTimeout(
      () => {
        this.expirations.delete(name);
        void this.remove([name]).catch(() =>
          this.logger.warn('만료된 권한을 다음 점검에서 정리합니다'),
        );
      },
      Math.max(0, deadline - Date.now()),
    );
    this.expirations.set(name, timer.unref());
  }

  private async checkRoom(roomId: bigint, user: AuthUser) {
    const row = await this.db.chatRoom.findUnique({
      where: { id: roomId, ticket: { track: user.track } },
      select: {
        hostId: true,
        guestId: true,
        sessionState: true,
        ticket: { select: { status: true } },
      },
    });
    if (!row) throw new NotFoundException('채팅방을 찾을 수 없습니다');
    if (user.userId !== row.hostId && user.userId !== row.guestId)
      throw new ForbiddenException();
    if (
      row.sessionState === 'CLOSED' ||
      row.sessionState === 'NO_SHOW' ||
      row.ticket.status === 'CANCELED'
    )
      throw new ConflictException('종료된 채팅방입니다');
  }

  async issue(roomId: bigint, user: AuthUser) {
    await this.checkRoom(roomId, user);
    if (!this.control.enabled)
      throw new ServiceUnavailableException('구독 관리 설정이 필요합니다');
    const { sessionId, expiresAt } = user;
    if (!sessionId || !expiresAt) throw new UnauthorizedException();
    const deadline = Math.min(
      Date.now() + lifetime,
      expiresAt,
      await this.sessions.deadline(sessionId),
    );
    if (deadline <= Date.now()) throw new UnauthorizedException();
    const tag = this.sessions.tag(sessionId);
    const name = [
      'oneul',
      roomId,
      tag,
      deadline,
      randomBytes(12).toString('hex'),
    ].join('-');
    const topic = 'couple/' + roomId + '/chat';
    const sessionTopic = 'couple/' + roomId + '/session';
    const password = randomBytes(32).toString('base64url');
    // Bind a unique client ID and a literal read ACL. Never expose the publisher key.
    try {
      const results = await this.control.request([
        {
          command: 'createRole',
          rolename: name,
          acls: [topic, sessionTopic].flatMap((topic) => [
            { acltype: 'subscribeLiteral', topic, allow: true },
            { acltype: 'publishClientReceive', topic, allow: true },
          ]),
        },
        {
          command: 'createClient',
          username: name,
          clientid: name,
          password,
          roles: [{ rolename: name }],
        },
      ]);
      if (results.some((r) => r.error))
        throw new ServiceUnavailableException('채팅방 구독권 발급 실패');
      // A logout or close may have committed while Mosquitto was provisioning.
      await this.checkRoom(roomId, user);
      if (
        !(await this.sessions.active(sessionId, {
          id: user.userId,
          track: user.track,
        })) ||
        Date.now() >= deadline
      )
        throw new UnauthorizedException();
    } catch (error) {
      await this.remove([name]).catch(() =>
        this.logger.warn('미완료 구독을 다음 점검에서 정리합니다'),
      );
      throw error;
    }
    this.expireAt(name, deadline);
    return {
      clientId: name,
      username: name,
      password,
      topic,
      sessionTopic,
      qos: 1,
      expiresAt: new Date(deadline),
    };
  }

  private async list() {
    const [clients, roles] = await this.control.request([
      { command: 'listClients' },
      { command: 'listRoles' },
    ]);
    if (!clients.data?.clients || !roles.data?.roles)
      throw new ServiceUnavailableException();
    // Include orphan roles if the broker stopped between commands.
    return Array.from(
      new Set([...clients.data.clients, ...roles.data.roles]),
    ).flatMap(parse);
  }

  private async remove(names: string[]) {
    for (let i = 0; i < names.length; i += 50) {
      const page = names.slice(i, i + 50);
      const result = await this.control.request(
        page.flatMap((name) => [
          { command: 'deleteClient', username: name },
          { command: 'deleteRole', rolename: name },
        ]),
      );
      if (
        result.some(
          (r) => r.error && !/not found|does not exist/i.test(r.error),
        )
      )
        throw new ServiceUnavailableException();
      for (const name of page) {
        clearTimeout(this.expirations.get(name));
        this.expirations.delete(name);
      }
    }
  }

  private async revokeMatching(tag?: string, roomId?: bigint) {
    const grants = await this.list();
    await this.remove(
      grants
        .filter(
          (g) => (!roomId || g.roomId === roomId) && (!tag || g.tag === tag),
        )
        .map((g) => g.name),
    );
  }

  async unsubscribe(roomId: bigint, sessionId?: string) {
    if (!sessionId) throw new UnauthorizedException();
    try {
      await this.revokeMatching(this.sessions.tag(sessionId), roomId);
    } catch {
      throw new ServiceUnavailableException('구독 해제를 다시 시도해 주세요');
    }
  }

  // Committed logouts and room closures still succeed during a broker outage.
  async revoke({ sessionId, roomId }: { sessionId?: string; roomId?: bigint }) {
    if (!this.control.enabled || (!sessionId && !roomId)) return;
    try {
      await this.revokeMatching(
        sessionId && this.sessions.tag(sessionId),
        roomId,
      );
    } catch {
      this.logger.warn('구독 회수를 다음 점검에서 다시 시도합니다');
    }
  }

  reconcile() {
    if (!this.control.enabled) return Promise.resolve();
    this.running ??= this.sweep()
      .catch(() => this.logger.warn('구독권 점검을 다시 시도합니다'))
      .finally(() => {
        this.running = undefined;
      });
    return this.running;
  }

  // The manager can fail independently of the publisher. Verify access again
  // before releasing a message, including logouts missed during an outage.
  async beforePublish(roomId: bigint) {
    if (this.control.enabled) await this.sweep(roomId);
  }

  async currentState(
    id: bigint,
    sessionState: SessionState,
    dueAt: Date | null,
  ) {
    const current = await this.db.chatRoom.findUnique({
      where: { id, sessionState, dueAt },
      select: { id: true },
    });
    return !!current && (!dueAt || dueAt.getTime() > Date.now());
  }

  private async sweep(roomId?: bigint) {
    const grants = (await this.list()).filter(
      (g) => roomId === undefined || g.roomId === roomId,
    );
    const now = Date.now();
    await this.remove(
      grants.filter((g) => g.deadline <= now).map((g) => g.name),
    );
    const remaining = grants.filter((g) => g.deadline > now);
    for (const grant of remaining) this.expireAt(grant.name, grant.deadline);
    for (let i = 0; i < remaining.length; i += 100) {
      const page = remaining.slice(i, i + 100);
      const [sessions, rooms] = await Promise.all([
        this.sessions.activeTags(page.map((g) => g.tag)),
        this.db.chatRoom.findMany({
          where: {
            id: { in: page.map((g) => g.roomId) },
            sessionState: { notIn: ['CLOSED', 'NO_SHOW'] },
            ticket: { status: { not: 'CANCELED' } },
          },
          select: { id: true },
        }),
      ]);
      const ids = new Set(rooms.map((r) => r.id));
      await this.remove(
        page
          .filter(
            (g) =>
              g.deadline <= Date.now() ||
              !sessions.has(g.tag) ||
              !ids.has(g.roomId),
          )
          .map((g) => g.name),
      );
    }
  }
}
