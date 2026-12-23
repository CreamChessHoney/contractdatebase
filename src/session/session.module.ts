import { Global, Module } from '@nestjs/common';
import { SessionController } from './session.controller';
import { SessionQueue } from './session-queue';
import { SessionStateService } from './session-state.service';
import { Timers } from './timers';

@Global()
@Module({
  controllers: [SessionController],
  providers: [SessionQueue, SessionStateService, Timers],
  exports: [SessionQueue, SessionStateService],
})
export class SessionModule {}
