import { Global, Module } from '@nestjs/common';
import { SessionQueue } from './session-queue';
import { SessionStateService } from './session-state.service';
import { Timers } from './timers';

@Global()
@Module({
  providers: [SessionQueue, SessionStateService, Timers],
  exports: [SessionQueue, SessionStateService],
})
export class SessionModule {}
