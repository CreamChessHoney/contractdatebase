import {
  Controller,
  Get,
  Header,
  ServiceUnavailableException,
} from '@nestjs/common';
import { RuntimeRedis } from './common/runtime-redis';
import { PrismaService } from './prisma/prisma.service';
import { BrokerControl } from './mqtt/broker-control';
import { MqttService } from './mqtt/mqtt.service';

// Share concurrent probes and keep diagnostics and connection details private.
function probe(check: () => Promise<unknown>) {
  let checking: Promise<void> | undefined;
  return async () => {
    let timer: NodeJS.Timeout | undefined;
    try {
      checking ??= check()
        .then(() => undefined)
        .finally(() => {
          checking = undefined;
        });
      await Promise.race([
        checking,
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('timeout')), 3500);
        }),
      ]);
      return { status: 'ok' };
    } catch {
      throw new ServiceUnavailableException({ status: 'unavailable' });
    } finally {
      clearTimeout(timer);
    }
  };
}

@Controller('health')
export class HealthController {
  constructor(
    private readonly db: PrismaService,
    private readonly redis: RuntimeRedis,
    private readonly control: BrokerControl,
    private readonly mqtt: MqttService,
  ) {}

  @Get('live')
  live() {
    return { status: 'ok' };
  }

  private readonly storage = probe(() =>
    Promise.all([
      this.db.user.findFirst({ select: { id: true } }),
      // This also checks the Redis 7 command used for subscription deadlines.
      this.redis.run((c) => c.pexpiretime(this.redis.key('probe'))),
    ]),
  );

  @Get('ready')
  @Header('Cache-Control', 'no-store')
  ready() {
    return this.storage();
  }

  private readonly broker = probe(async () => {
    if (!this.control.enabled) throw new Error('disabled');
    const [[response]] = await Promise.all([
      this.control.request([{ command: 'listClients', count: 1 }]),
      this.mqtt.checkConnection(),
    ]);
    if (!response.data?.clients) throw new Error('unavailable');
  });

  // HTTP history and writes remain available even when real-time delivery is down.
  @Get('mqtt')
  @Header('Cache-Control', 'no-store')
  realtime() {
    return this.broker();
  }
}
