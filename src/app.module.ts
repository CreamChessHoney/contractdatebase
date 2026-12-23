import { Module } from '@nestjs/common';
import { ConfigModule, ConfigService } from '@nestjs/config';
import { JwtModule } from '@nestjs/jwt';
import { AppController } from './app.controller';
import { HealthController } from './health.controller';
import { AppService } from './app.service';
import { MatchingModule } from './applications/matching.module';
import { AuthModule } from './auth/auth.module';
import { jwtSeconds } from './auth/jwt-duration';
import { ChatRoomsModule } from './chat-rooms/chat-rooms.module';
import { MqttModule } from './mqtt/mqtt.module';
import { PrismaModule } from './prisma/prisma.module';
import { SessionModule } from './session/session.module';
import { ReportsModule } from './reports/reports.module';
import { TicketsModule } from './tickets/tickets.module';
import { UsersModule } from './users/users.module';

@Module({
  imports: [
    ConfigModule.forRoot({ isGlobal: true }),
    JwtModule.registerAsync({
      global: true,
      inject: [ConfigService],
      useFactory: (config: ConfigService) => ({
        secret: config.getOrThrow('JWT_SECRET'),
        signOptions: {
          expiresIn: jwtSeconds(config.get<string>('JWT_EXPIRES_IN')),
        },
      }),
    }),
    PrismaModule,
    MqttModule,
    SessionModule,
    MatchingModule,
    ChatRoomsModule,
    AuthModule,
    UsersModule,
    ReportsModule,
    TicketsModule,
  ],
  controllers: [AppController, HealthController],
  providers: [AppService],
})
export class AppModule {}
