import { Module } from '@nestjs/common';
import { TcpServerService } from './tcp-server.service';
import { ProtocolsModule } from '../protocols/protocols.module';
import { CacheModule } from '../cache/cache.module';
import { ForwarderModule } from '../forwarder/forwarder.module';


@Module({
  imports: [
    ProtocolsModule,
    CacheModule,
    ForwarderModule,
  ],
  providers: [TcpServerService],
  exports: [TcpServerService],
})
export class TcpServerModule {}
