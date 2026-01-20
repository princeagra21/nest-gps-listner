import { Module } from '@nestjs/common';
import { CommandsService } from './commands.service';
import { CacheModule } from '../cache/cache.module';
import { PrismaModule } from '../prisma/prisma.module';

@Module({
  imports: [CacheModule, PrismaModule],
  providers: [CommandsService],
  exports: [CommandsService]
})

export class CommandsModule {}
