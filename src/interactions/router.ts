import type {
  AutocompleteInteraction,
  Interaction,
  MessageComponentInteraction,
  ModalSubmitInteraction,
} from 'discord.js';
import type { CommandContext, SlashCommand } from '../commands/types.js';
import { createErrorEmbed } from '../ui/embeds/base-embed.js';
import { AppError } from '../utils/errors.js';
import { getComponentRouteKey, parseCustomId, type ParsedCustomId } from './custom-id.js';
import { replyWithError, safeReply } from './reply.js';

export type ComponentInteractionHandler = (
  interaction: MessageComponentInteraction,
  parsedId: ParsedCustomId,
  context: CommandContext,
) => Promise<void>;

export type ModalInteractionHandler = (
  interaction: ModalSubmitInteraction,
  parsedId: ParsedCustomId,
  context: CommandContext,
) => Promise<void>;

export interface InteractionRouterOptions {
  commands: readonly SlashCommand[];
  componentHandlers?: ReadonlyMap<string, ComponentInteractionHandler>;
  modalHandlers?: ReadonlyMap<string, ModalInteractionHandler>;
}

export class InteractionRouter {
  private readonly commands: Map<string, SlashCommand>;
  private readonly componentHandlers: Map<string, ComponentInteractionHandler>;
  private readonly modalHandlers: Map<string, ModalInteractionHandler>;

  public constructor(options: InteractionRouterOptions) {
    this.commands = new Map(options.commands.map((command) => [command.data.name, command]));
    this.componentHandlers = new Map(options.componentHandlers ?? []);
    this.modalHandlers = new Map(options.modalHandlers ?? []);
  }

  public async route(interaction: Interaction, context: CommandContext): Promise<void> {
    if (interaction.isAutocomplete()) {
      await this.routeAutocomplete(interaction, context);
      return;
    }

    if (!interaction.isRepliable()) {
      return;
    }

    try {
      if (interaction.isChatInputCommand()) {
        await this.routeCommand(interaction, context);
        return;
      }

      if (interaction.isMessageComponent()) {
        await this.routeComponent(interaction, context);
        return;
      }

      if (interaction.isModalSubmit()) {
        await this.routeModal(interaction, context);
        return;
      }
    } catch (error) {
      if (error instanceof AppError) {
        context.logger.warn(
          {
            code: error.code,
            interactionId: interaction.id,
            userId: interaction.user.id,
            guildId: interaction.guildId,
          },
          error.message,
        );
      } else {
        context.logger.error(
          {
            err: error,
            interactionId: interaction.id,
            userId: interaction.user.id,
            guildId: interaction.guildId,
          },
          'Unhandled error during interaction execution',
        );
      }

      try {
        await replyWithError(interaction, error);
      } catch (replyError) {
        context.logger.error(
          { err: replyError, interactionId: interaction.id },
          'Failed to send error reply for interaction',
        );
      }
    }
  }

  private async routeCommand(
    interaction: Parameters<SlashCommand['execute']>[0],
    context: CommandContext,
  ): Promise<void> {
    const command = this.commands.get(interaction.commandName);
    if (!command) {
      await safeReply(interaction, {
        embeds: [
          createErrorEmbed(
            'Perintah Tidak Dikenali',
            `Perintah \`/${interaction.commandName}\` tidak tersedia di versi bot saat ini. Muat ulang Discord atau hubungi admin TOKO ACIL.`,
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    await command.execute(interaction, context);
  }

  private async routeAutocomplete(
    interaction: AutocompleteInteraction,
    context: CommandContext,
  ): Promise<void> {
    const command = this.commands.get(interaction.commandName);
    if (!command?.autocomplete) {
      await interaction.respond([]).catch(() => undefined);
      return;
    }

    try {
      await command.autocomplete(interaction, context);
    } catch (error) {
      context.logger.warn(
        { err: error, commandName: interaction.commandName },
        'Autocomplete handler failed',
      );
      await interaction.respond([]).catch(() => undefined);
    }
  }

  private async routeComponent(
    interaction: MessageComponentInteraction,
    context: CommandContext,
  ): Promise<void> {
    const parsed = parseCustomId(interaction.customId);
    if (!parsed) {
      await safeReply(interaction, {
        embeds: [
          createErrorEmbed(
            'Komponen Tidak Valid',
            'Tombol atau menu ini tidak lagi dikenali. Silakan buka ulang panel atau jalankan perintah terkait.',
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    const handler = this.componentHandlers.get(getComponentRouteKey(parsed.domain, parsed.action));
    if (!handler) {
      await safeReply(interaction, {
        embeds: [
          createErrorEmbed(
            'Aksi Sudah Tidak Aktif',
            'Komponen ini sudah kedaluwarsa atau belum tersedia. Silakan muat ulang panel toko atau buat permintaan baru.',
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    await handler(interaction, parsed, context);
  }

  private async routeModal(
    interaction: ModalSubmitInteraction,
    context: CommandContext,
  ): Promise<void> {
    const parsed = parseCustomId(interaction.customId);
    if (!parsed) {
      await safeReply(interaction, {
        embeds: [
          createErrorEmbed(
            'Formulir Tidak Valid',
            'Formulir yang Anda kirim tidak dikenali. Silakan buka ulang formulir dari panel atau perintah terkait.',
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    const handler = this.modalHandlers.get(getComponentRouteKey(parsed.domain, parsed.action));
    if (!handler) {
      await safeReply(interaction, {
        embeds: [
          createErrorEmbed(
            'Formulir Kedaluwarsa',
            'Formulir ini sudah tidak aktif. Silakan ulangi proses dari tombol terbaru.',
          ),
        ],
        ephemeral: true,
      });
      return;
    }

    await handler(interaction, parsed, context);
  }
}
