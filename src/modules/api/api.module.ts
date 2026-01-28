import { Module } from '@nestjs/common';
import { ApiController } from './api.controller';
import { ApiService } from './api.service';
import { TcpServerModule } from '../tcp-server/tcp-server.module';
import { CacheModule } from '../cache/cache.module';
import { CommonModule } from '../common/common.module';

@Module({
  imports: [
    TcpServerModule,
    CacheModule,    
    CommonModule,
  ],
  controllers: [ApiController],
  providers: [ApiService],
  exports: [ApiService],
})
export class ApiModule {}
