import 'dotenv/config';
import { REST, Routes } from 'discord.js';
import { serializeCommandsForDiscord } from '../commands/registry.js';
import { loadBotEnv } from '../config/env.js';
import { createLogger } from '../utils/logger.js';

async function deployGuildCommands(): Promise<void> {
  const env = loadBotEnv();
  const logger = createLogger(env.LOG_LEVEL);
  const body = serializeCommandsForDiscord();

  const rest = new REST({ version: '10' }).setToken(env.DISCORD_TOKEN);

  logger.info(
    {
      clientId: env.DISCORD_CLIENT_ID,
      guildId: env.DISCORD_GUILD_ID,
      commandCount: body.length,
      commands: body.map((cmd) => cmd.name),
    },
    'Deploying guild slash commands to Discord',
  );

  const response = (await rest.put(
    Routes.applicationGuildCommands(env.DISCORD_CLIENT_ID, env.DISCORD_GUILD_ID),
    { body },
  )) as unknown[];

  logger.info(
    {
      guildId: env.DISCORD_GUILD_ID,
      registeredCount: Array.isArray(response) ? response.length : body.length,
    },
    'Guild slash commands deployed successfully',
  );
}

void deployGuildCommands().catch((error: unknown) => {
  console.error(
    'Failed to deploy slash commands:',
    error instanceof Error ? error.message : 'Unknown error',
  );
  process.exit(1);
});
