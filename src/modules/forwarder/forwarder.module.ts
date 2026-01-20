import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { ForwarderService } from './forwarder.service';

@Module({
  imports: [HttpModule],
  providers: [ForwarderService],
  exports: [ForwarderService],
})
export class ForwarderModule {}
