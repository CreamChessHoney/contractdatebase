import { AsyncLocalStorage } from 'node:async_hooks';
import {
  CallHandler,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import type { AuthUser } from '../auth/jwt-auth.guard';
import type { Prisma, Track } from '../generated/prisma/client';

export const scope = new AsyncLocalStorage<Track>();

@Injectable()
export class TrackInterceptor implements NestInterceptor {
  intercept(ctx: ExecutionContext, next: CallHandler) {
    const { user } = ctx.switchToHttp().getRequest<{ user?: AuthUser }>();
    // Login, the separately authenticated admin API and background jobs have no user JWT.
    if (!user) return next.handle();
    // Nest executes a cold observable. Bind the subscription, not just its construction.
    return new Observable((subscriber) =>
      scope.run(user.track, () => next.handle().subscribe(subscriber)),
    );
  }
}

type Model = Prisma.ModelName;
type Args = Record<string, unknown>;
type Relations = Record<Model, Record<string, Model>>;

// Prisma query extensions only run for the root model. Scope list projections
// and counts recursively, even when callers use include: { applications: true }.
const lists: Relations = {
  User: {
    tickets: 'Ticket',
    applications: 'Application',
    chatRoomsAsHost: 'ChatRoom',
    chatRoomsAsGuest: 'ChatRoom',
    chatMessages: 'ChatMessage',
    reportsFiled: 'Report',
    reportsReceived: 'Report',
    ledgerEntries: 'Ledger',
  },
  Ticket: { applications: 'Application', chatRooms: 'ChatRoom' },
  ChatRoom: { messages: 'ChatMessage', reports: 'Report', ledger: 'Ledger' },
  Application: {},
  ChatMessage: {},
  Report: {},
  Ledger: {},
};
const singles: Relations = {
  User: {},
  Ticket: { host: 'User' },
  Application: { ticket: 'Ticket', guest: 'User', chatRoom: 'ChatRoom' },
  ChatRoom: {
    ticket: 'Ticket',
    host: 'User',
    guest: 'User',
    application: 'Application',
  },
  ChatMessage: { room: 'ChatRoom', sender: 'User' },
  Report: { room: 'ChatRoom', reporter: 'User', target: 'User' },
  Ledger: { session: 'ChatRoom', user: 'User' },
};

function constraints(track: Track) {
  const user = { track };
  const ticket = { track, host: user };
  const application = { ticket, guest: user };
  const participants = { ticket, host: user, guest: user };
  const room = { ...participants, application };
  return {
    User: user,
    Ticket: ticket,
    // The optional reverse relation can also be read via is/isNot, not only include.
    Application: {
      ...application,
      OR: [{ chatRoom: null }, { chatRoom: { is: participants } }],
    },
    ChatRoom: room,
    ChatMessage: { room, OR: [{ senderId: null }, { sender: user }] },
    Report: { room, reporter: user, target: user },
    Ledger: { session: room, user },
  } satisfies {
    [
      K in Model
    ]: Prisma.TypeMap['model'][K]['operations']['findMany']['args']['where'];
  };
}

function asArgs(value: unknown): Args {
  return value && typeof value === 'object' ? (value as Args) : {};
}

type Filters = ReturnType<typeof constraints>;

// Relation predicates also read rows even when the relation isn't selected.
// "every" quantifies over visible rows only, so ignore out-of-track children.
function predicates(model: Model, input: Args, filters: Filters): Args {
  const result = { ...input };
  for (const [key, value] of Object.entries(input)) {
    if (!value) continue;
    if (['OR', 'AND', 'NOT'].includes(key)) {
      const visit = (item: unknown) => predicates(model, asArgs(item), filters);
      result[key] = Array.isArray(value) ? value.map(visit) : visit(value);
    } else if (lists[model][key]) {
      const child = lists[model][key];
      const tests = { ...asArgs(value) };
      for (const op of ['some', 'none', 'every']) {
        if (!tests[op]) continue;
        const nested = predicates(child, asArgs(tests[op]), filters);
        // An empty OR is false. Prisma can drop it when it is nested under
        // our AND, so retain one always-false branch on every list model.
        if (Array.isArray(nested.OR)) {
          nested.OR = [...(nested.OR as unknown[]), { id: { in: [] } }];
        }
        const visible = { AND: [filters[child], nested] };
        // Prisma drops empty OR branches. Keep the visible predicate even if
        // the caller's filter is empty, so every({}) still matches every row.
        tests[op] =
          op === 'every' ? { OR: [{ NOT: filters[child] }, visible] } : visible;
      }
      result[key] = tests;
    } else if (singles[model][key]) {
      const child = singles[model][key];
      const relation = { ...asArgs(value) };
      if ('is' in relation || 'isNot' in relation) {
        for (const op of ['is', 'isNot']) {
          if (relation[op])
            relation[op] = predicates(child, asArgs(relation[op]), filters);
        }
        result[key] = relation;
      } else result[key] = predicates(child, relation, filters);
    }
  }
  return result;
}

function withFilter(args: Args, model: Model, filters: Filters): Args {
  const where = predicates(model, asArgs(args.where), filters);
  const current = where.AND;
  const and: unknown[] = Array.isArray(current)
    ? current
    : current == null
      ? []
      : [current];
  // Keep unique keys top-level for findUnique/update and intersect caller-supplied filters.
  return { ...args, where: { ...where, AND: [...and, filters[model]] } };
}

// Prisma orders relation counts before applying projection filters. Sorting by
// a to-one scalar is safe, but following it to a list still reads unscoped rows.
function checkOrder(model: Model, order: unknown) {
  if (!order) return;
  for (const clause of Array.isArray(order) ? order : [order]) {
    for (const [field, value] of Object.entries(asArgs(clause))) {
      if (!value) continue;
      if (lists[model][field]) {
        throw new ForbiddenException(
          '관계 건수 정렬은 트랙별 집계가 필요합니다',
        );
      }
      const child = singles[model][field];
      if (child) checkOrder(child, value);
    }
  }
}

function project(model: Model, args: Args, filters: Filters): Args {
  // The anchor row of a Prisma cursor is read outside the scoped WHERE.
  // Use a scalar keyset range in WHERE instead, including in nested lists.
  if (args.cursor != null) {
    throw new ForbiddenException(
      '페이지 조회에는 ID 범위 조건을 사용해 주세요',
    );
  }
  checkOrder(model, args.orderBy);
  const result = { ...args };
  for (const key of ['select', 'include']) {
    if (!args[key]) continue;
    const fields = { ...asArgs(args[key]) };
    for (const [field, value] of Object.entries(fields)) {
      if (!value) continue;
      if (field === '_count') {
        const counts =
          value === true
            ? Object.fromEntries(
                Object.keys(lists[model]).map((k) => [k, true]),
              )
            : { ...asArgs(asArgs(value).select) };
        for (const [name, options] of Object.entries(counts)) {
          const child = lists[model][name];
          if (options && child)
            counts[name] = withFilter(asArgs(options), child, filters);
        }
        fields[field] = { select: counts };
        continue;
      }
      const child = lists[model][field] ?? singles[model][field];
      if (!child) continue;
      const nested = project(child, asArgs(value), filters);
      // Required to-one relations have no where argument. They are constrained on the parent.
      if (
        lists[model][field] ||
        (model === 'Application' && field === 'chatRoom') ||
        (model === 'ChatMessage' && field === 'sender')
      ) {
        fields[field] = withFilter(nested, child, filters);
      } else if (value !== true) {
        fields[field] = nested;
      }
    }
    result[key] = fields;
  }
  return result;
}

export function scopedArgs(
  model: string | undefined,
  operation: string,
  args: Args,
): Args {
  const track = scope.getStore();
  if (!track) return args;
  // Raw SQL and new models have no safe implicit predicate.
  if (!model || !Object.hasOwn(lists, model))
    throw new ForbiddenException('트랙 필터를 적용할 수 없는 조회입니다');
  const filters = constraints(track);
  const name = model as Model;
  if (operation.startsWith('create') || operation === 'upsert') {
    // Fetch relations separately: creation has no WHERE to constrain the new parent.
    const selection = { ...asArgs(args.select), ...asArgs(args.include) };
    if (
      Object.keys(selection).some(
        (key) =>
          selection[key] &&
          (lists[name][key] || singles[name][key] || key === '_count'),
      )
    ) {
      throw new ForbiddenException('생성 후 관계는 별도 조회해 주세요');
    }
    if (operation !== 'upsert') return args;
  }
  return withFilter(project(name, args, filters), name, filters);
}
