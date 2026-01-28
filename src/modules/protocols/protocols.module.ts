import { Module } from '@nestjs/common';
import { GT06Service } from './gt06/gt06.service';
import { TeltonikaService } from './teltonika/teltonika.service';
import { ProtocolFactory } from './protocol.factory';
import { CommonModule } from '../common/common.module';
import { CommandsModule } from '../commands/commands.module';
import { PROTOCOLS_PROVIDER } from './protocols.provider';

@Module({
  imports: [CommonModule, CommandsModule],
  providers: [
    GT06Service, 
    TeltonikaService, 
    ProtocolFactory,
    {
      provide: PROTOCOLS_PROVIDER.GT06,
      useClass: GT06Service,
    },
    {
      provide: PROTOCOLS_PROVIDER.TELTONIKA,
      useClass: TeltonikaService,
    },
  ],
  exports: [ProtocolFactory],
})
export class ProtocolsModule {}
