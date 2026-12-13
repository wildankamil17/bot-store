import { ActivityType, ChannelType, Events, type Client, type TextChannel } from 'discord.js';
import type { CommandContext } from '../commands/types.js';
import type { InteractionRouter } from '../interactions/router.js';
import { buildCustomOrderPanel } from '../modules/orders/custom-order-panel.js';
import { handleTicketPaymentProofMessage } from '../modules/payments/ticket-proof-listener.js';
import type { GuildSettingsRepository } from '../repositories/guild-settings-repository.js';

export interface RegisterEventsParams {
  client: Client;
  router: InteractionRouter;
  context: CommandContext;
  settingsRepo: GuildSettingsRepository;
  targetGuildId: string;
}

export function registerEvents(params: RegisterEventsParams): void {
  const { client, router, context, settingsRepo, targetGuildId } = params;

  client.once(Events.ClientReady, (readyClient) => {
    const guild = readyClient.guilds.cache.get(targetGuildId);

    readyClient.user.setActivity('TOKO ACIL • Trusted Store Since 2022', {
      type: ActivityType.Watching,
    });

    context.logger.info(
      {
        botUserId: readyClient.user.id,
        botTag: readyClient.user.tag,
        targetGuildId,
        targetGuildJoined: Boolean(guild),
      },
      'TOKO ACIL Discord bot is ready',
    );

    if (!guild) {
      context.logger.warn(
        { targetGuildId },
        'Bot is not currently a member of the configured DISCORD_GUILD_ID',
      );
    } else {
      void context.panelRefresher
        .refresh(targetGuildId, [
          'ORDER',
          'PRICELIST',
          'PAYMENT',
          'SUPPORT',
          'STATUS',
          'TOP_SPENDERS',
        ])
        .catch((error) => {
          context.logger.warn({ err: error }, 'Failed to refresh panels on startup');
        });

      void (async () => {
        const settings = settingsRepo.findByGuildId(targetGuildId);
        const customPanels = context.customOrderPanelRepo.listByGuild(targetGuildId);
        for (const panel of customPanels) {
          if (!panel.channelId || !panel.messageId) continue;
          try {
            const ch = await readyClient.channels.fetch(panel.channelId);
            if (!ch || ch.type !== ChannelType.GuildText) continue;
            const msg = await (ch as TextChannel).messages.fetch(panel.messageId);
            const payload = buildCustomOrderPanel({ panel, settings });
            await msg.edit({
              flags: payload.flags,
              components: payload.components,
              files: payload.files,
            });
          } catch (error) {
            context.logger.warn(
              { err: error, customPanelId: panel.id },
              'Failed to auto-refresh custom order panel on startup',
            );
          }
        }
      })();
    }
  });

  client.on(Events.InteractionCreate, (interaction) => {
    void router.route(interaction, context).catch((error: unknown) => {
      context.logger.error(
        { err: error, interactionId: interaction.id },
        'Unexpected error escaped InteractionRouter',
      );
    });
  });

  client.on(Events.MessageCreate, (message) => {
    void (async () => {
      const boostResult = await context.boosterHandler.handleBoostSystemMessage(message);
      if (boostResult.handled || boostResult.deduplicated) {
        return;
      }
      const proofResult = await handleTicketPaymentProofMessage({
        message,
        targetGuildId,
        context,
        settingsRepo,
      });
      if (!proofResult.handled) {
        const payoutResult = await context.robloxPayoutChannelListener.handleMessage(message);
        if (!payoutResult.handled && payoutResult.reason !== 'COOLDOWN') {
          await context.aiCsResponder.handleMessage(message, client.user?.id);
        }
      }
    })().catch((error: unknown) => {
      context.logger.error(
        { err: error, messageId: message.id, channelId: message.channelId },
        'Unexpected error while processing incoming guild message',
      );
    });
  });

  client.on(Events.GuildMemberAdd, (member) => {
    void context.welcomeHandler.handleMemberJoin(member).catch((error: unknown) => {
      context.logger.error(
        { err: error, memberId: member.id, guildId: member.guild.id },
        'Unexpected error while handling GuildMemberAdd welcome & auto-role',
      );
    });
  });

  client.on(Events.GuildMemberUpdate, (oldMember, newMember) => {
    void context.boosterHandler.handleMemberUpdate(oldMember, newMember).catch((error: unknown) => {
      context.logger.error(
        { err: error, memberId: newMember.id, guildId: newMember.guild.id },
        'Unexpected error while handling GuildMemberUpdate booster event',
      );
    });
  });

  client.on(Events.Warn, (warning) => {
    context.logger.warn({ warning }, 'Discord client warning');
  });

  client.on(Events.Error, (error) => {
    context.logger.error({ err: error }, 'Discord client error');
  });

  client.on(Events.ShardDisconnect, (closeEvent, shardId) => {
    context.logger.warn(
      { shardId, code: closeEvent.code, reason: closeEvent.reason },
      'Discord gateway shard disconnected',
    );
  });

  client.on(Events.ShardReconnecting, (shardId) => {
    context.logger.info({ shardId }, 'Discord gateway shard reconnecting');
  });
}
