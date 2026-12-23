import { Global, Module } from '@nestjs/common';
import { MqttService } from './mqtt.service';
import { BrokerControl } from './broker-control';
import { RoomAccess } from './room-access';

@Global()
@Module({
  providers: [MqttService, BrokerControl, RoomAccess],
  exports: [MqttService, RoomAccess, BrokerControl],
})
export class MqttModule {}
