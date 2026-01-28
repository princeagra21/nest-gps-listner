import { Injectable, Logger } from '@nestjs/common';
import { Socket } from 'net';
import { BaseDecoder } from '../base/base-decoder.abstract';
import { PacketType, DeviceData, LocationData, LBSData, BatteryInfo } from '../base/decoder.interface';
import { GT06MessageType, GT06_START_BIT, GT06_START_BIT_LONG } from './gt06.types';
import { SocketWithMeta } from '@/types/socket-meta';
import { CommonService } from '@/modules/common/common.service';
import { CommandsService } from '@/modules/commands/commands.service';

@Injectable()
export class GT06Service extends BaseDecoder {
  readonly protocolName = 'GT06';
  readonly requiresDeviceValidation = true;

  private static readonly MIN_PACKET_LENGTH = 10;
  private static readonly MAX_PACKET_LENGTH = 1024;
  private static readonly SERIAL_NUMBER_LENGTH = 2;

  constructor(
    commonService: CommonService,
    commandService: CommandsService,
  ) {
    const logger = new Logger(GT06Service.name);
    super(logger, commonService, commandService);
  }

  /**
   * Check if buffer contains a complete GT06 packet
   */
  hasCompletePacket(buffer: Buffer): boolean {
    if (buffer.length < GT06Service.MIN_PACKET_LENGTH) {
      return false;
    }

    const startBit = buffer.readUInt16BE(0);
    if (startBit !== GT06_START_BIT && startBit !== GT06_START_BIT_LONG) {
      return false;
    }

    const packetLength = this.getPacketLength(buffer);
    return packetLength > 0 && buffer.length >= packetLength;
  }

  /**
   * Get the length of the next packet in buffer
   */
  getPacketLength(buffer: Buffer): number {
    if (buffer.length < 3) {
      return 0;
    }

    const startBit = buffer.readUInt16BE(0);
    if (startBit === GT06_START_BIT) {
      // Short packet: 0x7878 + length (1 byte) + data + serial (2) + crc (2) + 0x0D0A
      const length = buffer[2];
      return length + 5; // start(2) + length(1) + payload + stop(2)
    } else if (startBit === GT06_START_BIT_LONG) {
      // Long packet: 0x7979 + length (2 bytes) + data + serial (2) + crc (2) + 0x0D0A
      if (buffer.length < 4) return 0;
      const length = buffer.readUInt16BE(2);
      return length + 6; // start(2) + length(2) + payload + stop(2)
    }

    return 0;
  }

  /**
   * Decode GT06 protocol packet
   */
  async decode(buffer: Buffer, socket: SocketWithMeta): Promise<DeviceData | null> {
    try {
      // ─── Header ──────────────────────────────────────────────
      const startBit = buffer.readUInt16BE(0);
      const isLongPacket = startBit === GT06_START_BIT_LONG;

      let offset = 2; // skip start bit

      const payloadLength = isLongPacket
        ? buffer.readUInt16BE(offset++)
        : buffer[offset++];

      if (isLongPacket) offset++;

      const type = buffer[offset++];

      // ─── Login packet ─────────────────────────────────────────
      if (type === GT06MessageType.LOGIN) {
        const data = this.decodeLogin(buffer, offset);
        const authorized = await this.validateIMEI(
          data.imei!,
          socket,
        );

        if (!authorized) return null;
      }

      const imei = socket.meta?.imei;
      if (!imei) return null;

      // ─── Decode by type ───────────────────────────────────────
      let data: DeviceData = {
        protocol: this.protocolName,
        type: PacketType.UNKNOWN,
        imei,
        raw: buffer.toString('hex'),
        timestamp: new Date(),
      };

      switch (type) {
        case GT06MessageType.HEARTBEAT:
          data.type = PacketType.HEARTBEAT;
          this.decodeHeartbeat(buffer, offset, data);
          break;

        case GT06MessageType.LOCATION:
        case GT06MessageType.LOCATION_2:
        case GT06MessageType.GPS_LBS_1:
        case GT06MessageType.GPS_LBS_2:
          data.type = PacketType.LOCATION;
          this.decodeLocation(buffer, offset, type, data);
          break;

        case GT06MessageType.ALARM:
        case GT06MessageType.GPS_LBS_STATUS_1:
        case GT06MessageType.GPS_LBS_STATUS_2:
          data.type = PacketType.ALARM;
          this.decodeAlarm(buffer, offset, data);
          break;

        case GT06MessageType.STATUS:
          data.type = PacketType.STATUS;
          this.decodeStatus(buffer, offset, data);
          break;

        default:
          this.logger.warn(
            `Unknown GT06 protocol number: 0x${type.toString(16)}`,
          );
      }

      this.logDecoded(data);

      // ─── Serial number (ACK) ──────────────────────────────────
      const serialNumber = buffer.readUInt16BE(buffer.length - 6);
      this.sendAck(type, serialNumber, socket);

      return data;
    } catch (error) {
      this.logError('Failed to decode GT06 packet', buffer, error as Error);
      return null;
    }
  }

  /**
   * Decode LOGIN packet
   */
  private decodeLogin(buffer: Buffer, offset: number): DeviceData {
    const imeiBytes = buffer.slice(offset, offset + 8);
    const imei = imeiBytes.toString('hex');

    // Convert hex IMEI to decimal IMEI (15 digits)
    const imeiDecimal = this.hexToImei(imei);

    const data: DeviceData = {
      protocol: this.protocolName,
      type: PacketType.LOGIN,
      imei: imeiDecimal,
      raw: buffer.toString('hex'),
      timestamp: new Date(),
    };

    return data;
  }

  /**
   * Decode HEARTBEAT packet
   */
  private decodeHeartbeat(buffer: Buffer, offset: number, data: DeviceData): void {
    this.decodeStatus(buffer, offset, data);
  }

  /**
   * Decode LOCATION packet (0x12, 0x22, etc.)
   * Production-standard implementation matching Traccar specification
   * Reference: GT06 Protocol v1.8 & Traccar GT06ProtocolDecoder
   */
  private decodeLocation(buffer: Buffer, offset: number, protocolNumber: number, data: DeviceData): void {
    let currentOffset = offset;

    // Parse date and time (6 bytes: YY MM DD HH MM SS)
    const year = 2000 + buffer[currentOffset];
    const month = buffer[currentOffset + 1];
    const day = buffer[currentOffset + 2];
    const hour = buffer[currentOffset + 3];
    const minute = buffer[currentOffset + 4];
    const second = buffer[currentOffset + 5];
    currentOffset += 6;

    const timestamp = new Date(Date.UTC(year, month - 1, day, hour, minute, second));

    // GPS info byte: upper 4 bits = GPS length, lower 4 bits = satellite count
    const gpsInfo = buffer[currentOffset];
    const gpsLength = (gpsInfo >> 4) & 0x0f; // not used currently
    const satelliteCount = gpsInfo & 0x0f;
    currentOffset += 1;

    // Latitude (4 bytes) - raw value, hemisphere determined by status bits
    const latRaw = buffer.readUInt32BE(currentOffset);
    let latitude = latRaw / 1800000.0; // Convert to decimal degrees (30 * 60 * 1000)
    currentOffset += 4;

    // Longitude (4 bytes) - raw value, hemisphere determined by status bits
    const lonRaw = buffer.readUInt32BE(currentOffset);
    let longitude = lonRaw / 1800000.0;
    currentOffset += 4;

    // Speed (1 byte, km/h)
    const speed = buffer[currentOffset];
    currentOffset += 1;

    // Course and status (2 bytes)
    // Bit 15-14: Reserved
    // Bit 13: GPS Realtime (0=not realtime, 1=realtime)
    // Bit 12: GPS Positioned (0=not fixed, 1=fixed)
    // Bit 11: Longitude hemisphere (0=East, 1=West)
    // Bit 10: Latitude hemisphere (0=South, 1=North)
    // Bit 9-0: Course (0-360 degrees)
    const courseStatus = buffer.readUInt16BE(currentOffset);
    const course = courseStatus & 0x03ff; // Lower 10 bits (0-1023)
    const archive = (courseStatus & 0x2000) == 0; // Bit 13
    const fixed = (courseStatus & 0x1000) !== 0;    // Bit 12 (GPS Positioned)
    const lonWest = (courseStatus & 0x0800) !== 0;     // Bit 11 (1=West)
    const latNorth = (courseStatus & 0x0400) !== 0;    // Bit 10 (1=North)
    currentOffset += 2;

    // Apply hemisphere corrections
    // If bit 10 is 0, latitude is South (negative)
    if (!latNorth) {
      latitude = -latitude;
    }
    // If bit 11 is 1, longitude is West (negative)
    if (lonWest) {
      longitude = -longitude;
    }

    // Location is valid if GPS is fixed and coordinates are reasonable
    const isValid = this.isValidCoordinate(latitude, longitude) && fixed;

    const locationData: LocationData = {
      latitude,
      longitude,
      speed,
      course,
      fixTime: timestamp,
      fixed,
      archive,
      satellites: satelliteCount,
      valid: isValid,
    };

    data.location = locationData;

    // MCC, MNC, LAC, Cell ID (LBS data - 8 bytes total)
    let mcc = 0, mnc = 0, lac = 0, cellId = 0;

    // Calculate how many bytes remain before serial+crc+stop (6 bytes)
    const remainingBytes = buffer.length - currentOffset - 6;

    const lbsData: LBSData = {
      towers: [],
      wifis: [],
    };

    if (remainingBytes >= 8) {
      // MCC (2 bytes) - Mobile Country Code
      mcc = buffer.readUInt16BE(currentOffset);
      currentOffset += 2;

      // MNC (1 byte) - Mobile Network Code
      mnc = buffer[currentOffset];
      currentOffset += 1;

      // LAC (2 bytes) - Location Area Code
      lac = buffer.readUInt16BE(currentOffset);
      currentOffset += 2;

      // Cell ID (3 bytes) - stored as 4 bytes but only 3 are used
      // Read 4 bytes and shift right by 8 bits to get 3-byte value
      const cellIdRaw = buffer.readUInt32BE(currentOffset - 1);
      cellId = cellIdRaw & 0x00ffffff;
      currentOffset += 3;

      lbsData.towers.push({ mcc, mnc, lac, cellId });
    }

    // ACC status (1 byte) - optional, present in extended location packets
    // Bit 0: ACC status (0=off, 1=on)
    let acc = false;
    if (remainingBytes >= 9) {
      const accByte = buffer[currentOffset];
      acc = (accByte & 0x01) !== 0;
      currentOffset += 1;
    }

    if (lbsData.towers.length > 0 || lbsData.wifis.length > 0) {
      data.lbs = lbsData;
    }
  }

  /**
   * Decode ALARM packet
   */
  private decodeAlarm(buffer: Buffer, offset: number, data: DeviceData): void {
    // Alarm packets typically contain location data + alarm flags
    this.decodeLocation(buffer, offset, GT06MessageType.ALARM, data);
  }

  /**
   * Decode STATUS packet
   */
  private decodeStatus(buffer: Buffer, offset: number, data: DeviceData): void {
    const terminalInfo = buffer[offset];
    const batteryLevel = buffer[offset + 1];
    const gsmSignal = buffer[offset + 2];
    const alarm = buffer[offset + 3];
    const language = buffer[offset + 4];

    const status = {
      terminalInfo,
      alarm,
      language,
    };

    const sensors = {
      gsmSignal,
    };

    const batteryInfo: BatteryInfo = {
      level: batteryLevel,
      voltage: 0,
      charging: false,
    };

    data.status = status;
    data.sensors = sensors;
    data.battery = batteryInfo;
  }

  sendAck(protocolNumber: number, serialNumber: number, socket: SocketWithMeta): void {
    try {
      // Build ACK packet: 0x7878 + length + protocol + serial + crc + 0x0D0A
      const ackBuffer = Buffer.alloc(10);
      let offset = 0;

      // Start bit
      ackBuffer.writeUInt16BE(GT06_START_BIT, offset);
      offset += 2;

      // Length (5 bytes: protocol + serial + crc)
      ackBuffer[offset] = 0x05;
      offset += 1;

      // Protocol number
      ackBuffer[offset] = protocolNumber;
      offset += 1;

      // Serial number
      ackBuffer.writeUInt16BE(serialNumber, offset);
      offset += 2;

      // Calculate CRC
      const crc = this.calculateCrc16(ackBuffer, 2, offset);
      ackBuffer.writeUInt16BE(crc, offset);
      offset += 2;

      // Stop bits
      ackBuffer[offset] = 0x0d;
      ackBuffer[offset + 1] = 0x0a;

      this.logger.debug(`Generated ACK for packet type ${protocolNumber}, Sr. ${serialNumber}, ACK: ${ackBuffer.toString('hex')}`);

      socket.write(ackBuffer);

      this.logger.log(`${socket.remoteAddress} >> ${ackBuffer.toString('hex')}`);
    } catch (error) {
      this.logger.error('Failed to send ACK', (error as Error).stack);
    }
  }

  /**
   * Process GT06 data - Main orchestration method
   * This is called from tcp-server after decoding
   */
  async processData(
    socket: SocketWithMeta,
    parsedData: { packetsProcessed: number; packetTypes: string[]; deviceData: any[] },
    port: number,
  ): Promise<void> {
    try {

      // Process each device data packet
      for (const deviceData of parsedData.deviceData) {
        if (deviceData) {

          if (deviceData.packetType === PacketType.LOGIN) {
            await this.updateDeviceLiveStatus({
              imei: deviceData.imei,
              status: 'CONNECTED',
              updatedAt: new Date(),
            });
            await this.sendPendingCommands(deviceData, socket, this.encodeCommand.bind(this));
          }
          if (deviceData.packetType === PacketType.HEARTBEAT && socket.meta.isAuthorized) {
            await this.updateDeviceLiveStatus({
              imei: socket.meta.imei!,
              status: 'CONNECTED',
              updatedAt: new Date(),
            });
          }

          if (deviceData.packetType === PacketType.LOCATION && socket.meta.isAuthorized) {
            await this.updateDeviceLiveStatus({
              imei: deviceData.imei,
              status: 'CONNECTED',
              updatedAt: new Date(),
              acc: deviceData.sensors?.acc,
              course: deviceData.location?.course,
              satellites: deviceData.location?.satellites,
              speed: deviceData.location?.speed,
              lat: deviceData.location?.latitude,
              lon: deviceData.location?.longitude
            });

          }



          // Log successful processing
          //   this.logger.log(`📍 GT06 data processed for device ${deviceData.imei}`, {
          //     type: deviceData.packetType,
          //     hasLocation: !!deviceData.location,
          //   });

          // Here you can add additional processing like:
          // - Forwarding to external API
          // - Storing in database
          // - Publishing to message queue
          // These would be injected services
        }
      }
    } catch (error) {
      this.logger.error('Error processing GT06 data', (error as Error).stack);
    }
  }

  /**
   * Encode command to send to GT06 device
   */
  encodeCommand(command: string, serialNumber: number = 1): Buffer | null {
    try {
      // GT06 command format: 0x7878 + length + 0x80 + command + serial + crc + 0x0D0A
      const commandBytes = Buffer.from(command, 'utf8');
      const packetLength = commandBytes.length + 7; // protocol(1) + content length(2) + content + serial(2) + crc(2)

      const buffer = Buffer.alloc(packetLength + 5); // +5 for start(2), length(1), stop(2)
      let offset = 0;

      // Start bit
      buffer.writeUInt16BE(GT06_START_BIT, offset);
      offset += 2;

      // Length
      buffer[offset] = packetLength;
      offset += 1;

      // Protocol number for command
      buffer[offset] = GT06MessageType.COMMAND_INFO;
      offset += 1;

      // Command length
      buffer.writeUInt16BE(commandBytes.length, offset);
      offset += 2;

      // Command content
      commandBytes.copy(buffer, offset);
      offset += commandBytes.length;

      // Serial number
      buffer.writeUInt16BE(serialNumber, offset);
      offset += 2;

      // CRC
      const crc = this.calculateCrc16(buffer, 2, offset);
      buffer.writeUInt16BE(crc, offset);
      offset += 2;

      // Stop bits
      buffer[offset] = 0x0d;
      buffer[offset + 1] = 0x0a;

      this.logger.debug(`Encoded GT06 command: ${command}`, {
        hex: buffer.toString('hex'),
      });

      return buffer;
    } catch (error) {
      this.logger.error('Failed to encode command', (error as Error).stack);
      return null;
    }
  }
}
