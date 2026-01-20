import { Socket } from 'net';
import { Logger } from '@nestjs/common';
import {
  IProtocolDecoder,
  DecodedPacket,
  DeviceData,
  PacketType
} from './decoder.interface';
import { CommonService } from '@/modules/common/common.service';
import { SocketWithMeta } from '@/types/socket-meta';
import { DeviceStatusPayload } from '@/types/devicestatus';
import { CommandsService } from '@/modules/commands/commands.service';

export abstract class BaseDecoder implements IProtocolDecoder {
  protected logger: Logger;
  private readonly commonService: CommonService;
  private readonly commandService: CommandsService;
  abstract readonly protocolName: string;

  /**
   * Whether this protocol requires device validation from database
   * Set to false to bypass database validation and work in standalone mode
   */
  readonly requiresDeviceValidation: boolean = true;

  constructor(
    logger: Logger,
    commonService: CommonService,
    commandService: CommandsService,
  ) {
    this.logger = logger;
    this.commonService = commonService;
    this.commandService = commandService;
  }

  /**
   * Decode incoming data buffer - must be implemented by child classes
   */
  abstract decode(buffer: Buffer, socket: Socket): DecodedPacket | null;

  /**
   * Generate acknowledgment packet - must be implemented by child classes
   */
  abstract generateAck(packet: DecodedPacket): Buffer | null;

  /**
   * Transform decoded packet to standard device data format
   */
  abstract transformToDeviceData(packet: DecodedPacket): DeviceData | null;

  /**
   * Process parsed data - must be implemented by child classes
   */
  abstract processData(socket: Socket, parsedData: any, port: number): Promise<void>;

  /**
   * Check if buffer contains a complete packet
   */
  abstract hasCompletePacket(buffer: Buffer): boolean;

  /**
   * Get the length of the next packet in buffer
   */
  abstract getPacketLength(buffer: Buffer): number;

  /**
   * Validate IMEI format
   */
  protected validateImei(imei: string): boolean {
    return /^\d{15}$/.test(imei);
  }

  /**
   * Convert hex string to IMEI
   */
  protected hexToImei(hex: string): string {
    return hex.replace(/^0+/, '');
  }

  /**
   * Calculate CRC16 checksum
   */
  protected calculateCrc16(buffer: Buffer, start: number, end: number): number {
    let crc = 0xffff;
    for (let i = start; i < end; i++) {
      crc ^= buffer[i] << 8;
      for (let j = 0; j < 8; j++) {
        if (crc & 0x8000) {
          crc = (crc << 1) ^ 0x1021;
        } else {
          crc = crc << 1;
        }
      }
    }
    return crc & 0xffff;
  }

  /**
   * Convert GPS coordinates from protocol format to decimal degrees
   */
  protected parseCoordinate(value: number, hemisphere: string): number {
    const degrees = Math.floor(value / 100);
    const minutes = value - degrees * 100;
    let coordinate = degrees + minutes / 60;

    if (hemisphere === 'S' || hemisphere === 'W') {
      coordinate = -coordinate;
    }

    return coordinate;
  }

  /**
   * Validate GPS coordinates
   */
  protected isValidCoordinate(lat: number, lon: number): boolean {
    return lat >= -90 && lat <= 90 && lon >= -180 && lon <= 180 &&
      (lat !== 0 || lon !== 0);
  }

  /**
   * Convert BCD (Binary Coded Decimal) to number
   */
  protected bcdToNumber(buffer: Buffer, start: number, length: number): number {
    let result = 0;
    for (let i = 0; i < length; i++) {
      const byte = buffer[start + i];
      result = result * 100 + ((byte >> 4) * 10) + (byte & 0x0f);
    }
    return result;
  }

  /**
   * Log decoding error
   */
  protected logError(message: string, buffer: Buffer, error?: Error): void {
    this.logger.error(message, error?.stack, {
      protocol: this.protocolName,
      bufferHex: buffer.toString('hex'),
      bufferLength: buffer.length,
    });
  }

  /**
   * Log successful decode
   */
  protected logDecode(packet: DecodedPacket): void {
    this.logger.debug(
      `Protocol: ${this.protocolName}, Type: ${packet.type}, IMEI: ${packet.imei}`
    );
  }

  protected async validateIMEI(imei: string, socket: SocketWithMeta): Promise<boolean> {
    if (imei && !socket.meta.isAuthorized) {
      let isValidIMEI = await this.commonService.validateImei(imei);

      // For new IMEIs, add to Redis set, just for debugging purpose
      if (!isValidIMEI) {
        this.commonService.addDeviceImei(imei);
        isValidIMEI = true;
      }

      if (isValidIMEI) {
        socket.meta.imei = imei;
        socket.meta.isAuthorized = true;
      } else {
        this.logger.warn(`Unknown IMEI, Closing connection...`);
        socket.destroy();
        return false;
      }
    }

    return socket.meta.isAuthorized;
  }

  protected async updateDeviceLiveStatus(payload: DeviceStatusPayload): Promise<void> {
    await this.commonService.updateDeviceLiveStatus(payload);
  }


  protected async sendPendingCommands(
    deviceData: any,
    socket: SocketWithMeta,
    encodeCommand: (command: string, serialNumber?: number) => Buffer | null
  ): Promise<void> {
    try {
      const commands = await this.commandService.getDeviceCommands(deviceData.imei);

      if (commands.length === 0) {
        this.logger.debug(`No pending commands for IMEI: ${deviceData.imei}`);
        return;
      }

      for (const cmd of commands) {
        try {
          this.logger.log(`Sending Command: ${cmd.command}`);

          const commandBuffer = encodeCommand(cmd.command);

          if (!commandBuffer) {
            this.logger.warn(`Failed to encode command: ${cmd.command}`);
            continue;
          }

          await new Promise<void>((resolve, reject) => {
            socket.write(commandBuffer, (error) => {
              if (error) {
                this.logger.error('Failed to send command to device', error.message);
                reject(error);
              } else {
                this.logger.log(`✅ Command sent to device: ${cmd.command}`);
                resolve();
              }
            });
          });

          // Remove command after successful send
          await this.commandService.removeDeviceCommand(deviceData.imei, cmd.id);
        } catch (error) {
          this.logger.error('Error sending command', (error as Error).stack);
        }
      }
    } catch (error) {
      this.logger.error('Error retrieving pending commands', (error as Error).stack);
    }
  }
}
