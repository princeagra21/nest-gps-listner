import { Injectable, Logger } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { DeviceData } from '../protocols/base/decoder.interface';



@Injectable()
export class ForwarderService {
  private readonly logger = new Logger(ForwarderService.name);
  private forwardUrl: string;
  private readonly TIMEOUT = 5000; // 5 seconds timeout

  constructor(
    private httpService: HttpService,
    private configService: ConfigService,
  ) {
    this.forwardUrl = this.configService.get<string>('app.forward.url')!;
    this.logger.debug(`➡️ Forward URL: ${this.forwardUrl}`);
  }

  forwardData(deviceData: DeviceData): void {
    this.httpService.post(this.forwardUrl, deviceData, {
        headers: {
          'Content-Type': 'application/json',
          'Accept': 'application/json',
        },
        timeout: this.TIMEOUT,
      }).subscribe({
      next: (response) => {
        this.logger.debug(`✅ Forwarded successfully. IMEI ${deviceData.imei}, Status: ${response.status}`);
      },
      error: (err) => {
        this.logger.error(`❌ Failed to forward data. IMEI ${deviceData.imei}`, err);
      }
    });
  }
}
