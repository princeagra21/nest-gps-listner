import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { IProtocolDecoder } from './base/decoder.interface';
import { GT06Service } from './gt06/gt06.service';
import { TeltonikaService } from './teltonika/teltonika.service';
import { SocketWithMeta } from '@/types/socket-meta';

@Injectable()
export class ProtocolFactory {
  private readonly logger = new Logger(ProtocolFactory.name);
  private decoderMap: Map<number, IProtocolDecoder> = new Map();
  private protocolNameMap: Map<string, number> = new Map();

  constructor(
    private configService: ConfigService,
    private gt06Service: GT06Service,
    private teltonikaService: TeltonikaService,
  ) {
    this.initializeDecoders();
  }

  /**
   * Initialize decoder mappings based on port configuration
   */
  private initializeDecoders() {
    const protocols = [
      { name: 'GT06', service: this.gt06Service, configKey: 'app.ports.gt06' },
      { name: 'TELTONIKA', service: this.teltonikaService, configKey: 'app.ports.teltonika' },
    ];

    for (const protocol of protocols) {
      const port = this.configService.get<number>(protocol.configKey);
      
      if (port) {
        this.decoderMap.set(port, protocol.service);
        this.protocolNameMap.set(protocol.name, port);
        this.logger.log(`✅ Registered ${protocol.name} on port ${port}`);
      }
    }
  }

  /**
   * Get decoder by port number
   */
  getDecoderByPort(port: number): IProtocolDecoder | null {
    const decoder = this.decoderMap.get(port);
    
    if (!decoder) {
      this.logger.warn(`No decoder registered for port ${port}`);
      return null;
    }

    return decoder;
  }

  /**
   * Get all configured ports
   */
  getAllPorts(): number[] {
    return Array.from(this.decoderMap.keys());
  }

  /**
   * Get protocol name by port
   */
  getProtocolNameByPort(port: number): string | null {
    const decoder = this.decoderMap.get(port);
    return decoder ? decoder.protocolName : null;
  }

  /**
   * Send command to device based on socket port
   * Automatically identifies the protocol and encodes the command accordingly
   * @param socket - Socket with metadata containing port information
   * @param command - Command string to send
   * @returns Promise<boolean> - Success status of command sending
   */
  async sendCommand(socket: SocketWithMeta, command: string): Promise<boolean> {
    try {
      const port = socket.localPort;
      
      if (!port) {
        this.logger.error('Socket port not available for command sending');
        return false;
      }

      // Get the decoder/service for this port
      const decoder = this.decoderMap.get(port);
      
      if (!decoder) {
        this.logger.error(`No protocol service found for port ${port}`);
        return false;
      }

      // Check if the decoder has sendCommand method
      if (typeof (decoder as any).sendCommand !== 'function') {
        this.logger.error(`Protocol ${decoder.protocolName} does not support sendCommand`);
        return false;
      }

      // Call the protocol-specific sendCommand method
      this.logger.log(`Sending command via ${decoder.protocolName} protocol on port ${port}`);
      return await (decoder as any).sendCommand(socket, command);
      
    } catch (error) {
      this.logger.error('Failed to send command', (error as Error).message);
      return false;
    }
  }
}
