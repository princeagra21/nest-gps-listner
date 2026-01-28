import { Injectable, Logger } from '@nestjs/common';
import { CacheService } from '../cache/cache.service';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class CommandsService {
    private readonly logger = new Logger(CommandsService.name);
    private readonly COMMAND_QUEUE_KEY_PREFIX: string;

    constructor(
        private readonly prisma: PrismaService,
        private readonly connectionManager: CacheService,
        private readonly configService: ConfigService,
    ) {
        this.COMMAND_QUEUE_KEY_PREFIX = this.configService.get('app.rediskeys.commandQueuePrefix') as string;
    }

    // 👇 Central place to access Redis
    private get redisClient() {
        return this.connectionManager.getRedisClient();
    }

    async getDeviceCommands(imei: string): Promise<Array<{ id: number, command: string }>> {
        const key = `${this.COMMAND_QUEUE_KEY_PREFIX}${imei}`;
        const commands = await this.redisClient.lrange(key, 0, -1);
        this.logger.debug(`Fetched ${commands.length} commands for IMEI ${imei}`);
        return commands.map((cmd) => {
            const parsed = JSON.parse(cmd);
            return { id: parseInt(parsed.id), command: parsed.command };
        });
    }

    async removeDeviceCommand(imei: string, commandId: number): Promise<void> {
        const key = `${this.COMMAND_QUEUE_KEY_PREFIX}${imei}`;

        // Get all commands to find the one with matching ID
        const commands = await this.redisClient.lrange(key, 0, -1);
        const commandToRemove = commands.find(cmd => {
            const parsed = JSON.parse(cmd);
            return parseInt(parsed.id) === commandId;
        });

        // Remove the full JSON string from Redis
        if (commandToRemove) {
            await this.redisClient.lrem(key, 1, commandToRemove);
        }

        // Delete from database
        await this.prisma.commandQueue.delete({
            where: {
                id: commandId,
            },
        });
    }
}