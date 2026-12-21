import { Global, Module } from '@nestjs/common';
import { SessionStateService } from './session-state.service';

@Global()
@Module({
  providers: [SessionStateService],
  exports: [SessionStateService],
})
export class SessionModule {}
