import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import configuration from './config/configuration';
import { validationSchema } from './config/validation.schema';
import { LoggerModule } from './modules/logger/logger.module';
import { TcpServerModule } from './modules/tcp-server/tcp-server.module';
import { ApiModule } from './modules/api/api.module';
import { PrismaModule } from './modules/prisma/prisma.module';
import { CommonModule } from './modules/common/common.module';
import { CacheModule } from './modules/cache/cache.module';
import { SyncModule } from './modules/sync/sync.module';
import { CommandsModule } from './modules/commands/commands.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
      load: [configuration],
      validationSchema,
      envFilePath: '.env',
    }),
    LoggerModule, // Global logger module - load first
    PrismaModule,
    CommonModule,
    CacheModule, // Redis connection - must load before SyncModule
    SyncModule,
    TcpServerModule,
    ApiModule,
    CommandsModule,
  ],
})
export class AppModule {}
