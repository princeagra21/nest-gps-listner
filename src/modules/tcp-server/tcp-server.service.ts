import { Injectable, OnModuleInit, OnModuleDestroy, Logger } from '@nestjs/common';
import * as net from 'net';
import { ProtocolFactory } from '../protocols/protocol.factory';
import { ForwarderService } from '../forwarder/forwarder.service';
import { SocketWithMeta } from '../../types/socket-meta';
import { CommonService } from '../common/common.service';
import { ConfigService } from '@nestjs/config';
import { DeviceData, PacketType } from '../protocols/base/decoder.interface';

interface SocketBuffer {
  buffer: Buffer;
  imei?: string;
}

@Injectable()
export class TcpServerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(TcpServerService.name);
  private servers: Map<number, net.Server> = new Map();
  private socketBuffers: Map<SocketWithMeta, SocketBuffer> = new Map();
  private connections = new Map<string, net.Socket>();

  constructor(
    private configService: ConfigService,
    private protocolFactory: ProtocolFactory,
    private readonly commonService: CommonService,
    private readonly dataForwarder: ForwarderService,
  ) { }

  async onModuleInit() {
    const ports = this.protocolFactory.getAllPorts();
    for (const port of ports) {
      await this.startServer(port);
    }
  }

  async onModuleDestroy() {
    await this.stopAllServers();
  }

  /**
   * Start TCP server on specified port
   */
  private async startServer(port: number): Promise<void> {
    const protocol = this.protocolFactory.getProtocolNameByPort(port);

    if (!protocol) {
      this.logger.error(`No protocol configured for port ${port}`);
      return;
    }

    const server = net.createServer((socket) => {
      this.handleConnection(socket as SocketWithMeta, port, protocol);
    });

    // Server configuration for high performance
    server.maxConnections = this.configService.get<number>('app.connection.maxConnectionsPerPort', 50000);

    server.on('error', (error) => {
      this.logger.error(`Server error on port ${port}`, error.stack);
    });

    server.on('close', () => {
      this.logger.log(`Server closed on port ${port}`);
    });

    await new Promise<void>((resolve, reject) => {
      server.listen(port, '0.0.0.0', () => {
        this.logger.log(`✅ ${protocol} protocol listening on port ${port}`);
        resolve();
      });

      server.on('error', reject);
    });

    this.servers.set(port, server);

  }

  /**
   * Handle new socket connection
   */
  private handleConnection(socket: SocketWithMeta, port: number, protocol: string): void {
    const connectionId = this.getConnectionId(socket);
    this.connections.set(connectionId, socket);

    this.logger.debug(`New connection from ${connectionId} on port ${port} for protocol ${protocol}`); // TODO: protocol needs to be verified

    // Initialize buffer for this socket
    this.socketBuffers.set(socket, { buffer: Buffer.alloc(0) });

    // Update metrics
    // metrics.totalConnections.inc({ protocol, port: port.toString() });
    // metrics.activeConnections.inc({ protocol, port: port.toString() });

    this.configureSocket(socket, connectionId);

    // Handle incoming data
    socket.on('data', async (data: Buffer) => {
      try {
        this.handleData(socket, data, port, protocol);
      } catch (error) {
        this.logger.error('Error handling socket data', (error as Error).stack);
      }
    });

    // Handle socket close
    socket.on('close', async (hadError: boolean) => {
      this.handleDisconnection(socket, port, protocol, hadError ? 'error' : 'normal');


    });

    // Handle socket error
    socket.on('error', (error: Error) => {
      this.logger.error(`Socket error for ${connectionId}`, error.message);

    });

    // Handle timeout
    socket.on('timeout', () => {
      this.logger.warn(`Socket timeout for ${connectionId}`);
      socket.destroy();

    });
  }

  private configureSocket(socket: SocketWithMeta, connectionId: string) {
    socket.setKeepAlive(true, this.configService.get<number>('app.connection.keepAliveTimeout', 120000));
    socket.setNoDelay(true);
    socket.setTimeout(this.configService.get<number>('app.connection.socketTimeout', 300000));

    // Initialize socket metadata
    socket.meta = {
      connectionId,
      isAuthorized: false,
      createdAt: new Date(),
    };
  }

  private getConnectionId(socket: SocketWithMeta) {
    const remoteAddress = socket.remoteAddress || 'unknown';
    const remotePort = socket.remotePort || 0;
    const connectionId = `${remoteAddress}:${remotePort}`;
    return connectionId;
  }

  // private async processData(parsedData: { packetsProcessed: number; packetTypes: string[]; deviceData: any[]; } | null, port: number, socket: SocketWithMeta) {
  //   if (parsedData) {
  //     const processFunc = this.protocolFactory.getProcessByPort(port);
  //     if (processFunc) {
  //       await processFunc(socket, parsedData, port);
  //     } else {
  //       this.logger.warn(`No process function found for port ${port}`);
  //     }
  //   }
  // }

  /**
   * Handle incoming data from socket
   * @returns Parsed data information including packet types and device data
   */
  private async handleData(
    socket: SocketWithMeta,
    data: Buffer,
    port: number,
    protocol: string,
  ): Promise<{ packetsProcessed: number; packetTypes: string[]; deviceData: any[] } | null> {
    const socketBuffer = this.socketBuffers.get(socket);
    if (!socketBuffer) return null;

    // Append new data to buffer
    socketBuffer.buffer = Buffer.concat([socketBuffer.buffer, data]);

    this.logger.log(`${socket.remoteAddress} << ${data.toString('hex')}`);

    // Get decoder based on port
    const decoder = this.protocolFactory.getDecoderByPort(port);
    if (!decoder) {
      this.logger.error(`No decoder found for port ${port}`);
      return null;
    };

    const result = {
      packetsProcessed: 0,
      packetTypes: [] as string[],
      deviceData: [] as DeviceData[],
    };

    // Process all complete packets in buffer
    while (decoder.hasCompletePacket(socketBuffer.buffer)) {
      const packetLength = decoder.getPacketLength(socketBuffer.buffer);
      if (packetLength === 0) break;

      const packetData = socketBuffer.buffer.slice(0, packetLength);
      socketBuffer.buffer = socketBuffer.buffer.slice(packetLength);

      try {
        // Decode packet
        const decodedPacket = decoder.decode(packetData, socket);
        if (!decodedPacket) {
          this.logger.log(`Unable to decode packet from ${socket.remoteAddress}`);
          continue;
        }

        // Store IMEI for future packets in both socketBuffer and socket.meta
        if (decodedPacket.imei) {
          socketBuffer.imei = decodedPacket.imei;
          socket.meta.imei = decodedPacket.imei;
        }

        // Update last packet timestamp
        socket.meta.lastPacketAt = new Date();

        // Update result stats
        result.packetsProcessed++;
        result.packetTypes.push(decodedPacket.type);
        // Transform to device data format
        const deviceData = decoder.transformToDeviceData(decodedPacket);
        if (deviceData) {
          result.deviceData.push(deviceData);
        }

        // Send acknowledgment if required
        if (decodedPacket.requiresAck) {
          const ack = decoder.generateAck(decodedPacket);
          if (ack) {
            this.logger.log(`${socket.remoteAddress} >> ${ack.toString('hex')}`);
            socket.write(ack);
          }
        }

      } catch (error) {
        this.logger.error('Error processing packet', (error as Error).stack);
      }
    }

    if (result.packetsProcessed > 0) {
      this.logger.debug(`Processing ${result.packetsProcessed} packets...`);
      decoder.processData(socket, result, port);
    }

    for (const deviceData of result.deviceData) {
      if (
        deviceData.packetType === PacketType.LOCATION ||
        deviceData.packetType === PacketType.ALARM ||
        deviceData.packetType === PacketType.STATUS ||
        deviceData.packetType === PacketType.HEARTBEAT) {
        this.logger.debug(`Forwarding data for IMEI ${deviceData.imei}...`);
        this.dataForwarder.forwardData(deviceData);
      }
    }

    return result;
  }






  /**
   * Handle socket disconnection
   */
  private handleDisconnection(
    socket: SocketWithMeta,
    port: number,
    protocol: string,
    reason: string,
  ): void {

    this.connections.delete(socket.meta.connectionId);
    this.commonService.updateDeviceLiveStatus({
      imei: socket.meta.imei!,
      status: 'DISCONNECTED',
      updatedAt: new Date(),
    });

  }

  /**
   * Stop all servers gracefully
   */
  private async stopAllServers(): Promise<void> {
    this.logger.log('Stopping all TCP servers...');

    const closePromises = Array.from(this.servers.entries()).map(([port, server]) => {
      return new Promise<void>((resolve) => {
        server.close(() => {
          this.logger.log(`Server stopped on port ${port}`);
          resolve();
        });
      });
    });

    await Promise.all(closePromises);
    this.servers.clear();
    this.logger.log('All TCP servers stopped');
  }

  /**
   * Get server statistics
   */
  getServerStats() {
    return {
      activeServers: this.servers.size,
      ports: Array.from(this.servers.keys()),
      activeConnections: this.socketBuffers.size,
    };
  }



  /**
   * Get connection by IMEI
   */
  getConnectionByImei(imei: string): net.Socket | undefined {
    // Find connection where socket.meta.imei matches
    for (const [connectionId, socket] of this.connections.entries()) {
      const socketWithMeta = socket as SocketWithMeta;
      if (socketWithMeta.meta?.imei === imei) {
        return socket;
      }
    }
    return undefined;
  }

  sendCommandbyIMEI(imei: string, command: string): boolean {
    const socket = this.getConnectionByImei(imei);
    if (socket) {

      this.protocolFactory.sendCommand(socket as SocketWithMeta, command);
      return true;
    }
    return false;
  }


}
