import { Socket } from 'net';

export enum PacketType {
  LOGIN = 'LOGIN',
  HEARTBEAT = 'HEARTBEAT',
  LOCATION = 'LOCATION',
  ALARM = 'ALARM',
  STATUS = 'STATUS',
  UNKNOWN = 'UNKNOWN',
}

export interface DeviceData {
  imei: string;
  protocol: string;
  type: PacketType;
  timestamp: Date;
  raw?: string;
  location?: LocationData;
  lbs?: LBSData;
  battery?: BatteryInfo;
  sensors?: Record<string, any>;
  status?: Record<string, any>;
}

export interface BatteryInfo {
  level: number;
  voltage: number;
  charging: boolean;
}
export interface LocationData {
  latitude: number;
  longitude: number;
  altitude?: number;
  speed?: number;
  course?: number;
  satellites?: number;
  hdop?: number;
  pdop?: number;
  fixTime: Date;
  fixed: boolean;
  archive?: boolean;
  valid?: boolean;
}

export interface LBSData {
  towers: CellTowerInfo[];
  wifis: WifiInfo[];
}

export interface CellTowerInfo {
  mcc: number;
  mnc: number;
  lac: number;
  cellId: number;
}

export interface WifiInfo {
  mac: string;
  signalStrength: number;
}

export interface IProtocolDecoder {
  readonly protocolName: string;

  /**
   * Decode incoming data buffer
   */
  decode(buffer: Buffer, socket: Socket): Promise<DeviceData | null>;

  /**
   * Check if buffer contains a complete packet
   */
  hasCompletePacket(buffer: Buffer): boolean;

  /**
   * Get the length of the next packet in buffer
   */
  getPacketLength(buffer: Buffer): number;

  /**
   * Process parsed data
   */
  processData(socket: Socket, parsedData: any, port: number): Promise<void>;
}
