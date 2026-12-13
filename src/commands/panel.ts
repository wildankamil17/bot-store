import { ChannelType, MessageFlags, SlashCommandBuilder, type TextChannel } from 'discord.js';
import { respondProductAutocomplete } from '../interactions/autocomplete.js';
import { extractActorContext, safeReply } from '../interactions/reply.js';
import {
  buildCustomOrderCreateModal,
  refreshCustomOrderPanelMessage,
  saveCustomPanelDraft,
} from '../modules/orders/custom-order-panel.js';
import type { GuildSettingsRepository } from '../repositories/guild-settings-repository.js';
import {
  buildPaymentInfoPanel,
  buildPricelistPanel,
  buildQuickOrderPanel,
  buildStoreStatusPanel,
  buildSupportAreaPanel,
  buildTopSpendersPanel,
  type ComponentsV2Payload,
} from '../ui/components-v2/storefront-panels.js';
import { createSuccessEmbed } from '../ui/embeds/base-embed.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import type { SlashCommand } from './types.js';

async function resolveTargetTextChannel(
  interaction: Parameters<SlashCommand['execute']>[0],
  explicitChannelId: string | null | undefined,
  fallbackChannelId: string | null | undefined,
): Promise<TextChannel> {
  const targetId = explicitChannelId ?? fallbackChannelId ?? interaction.channelId;
  const fetched = await interaction.client.channels.fetch(targetId).catch(() => null);
  if (!fetched || fetched.type !== ChannelType.GuildText) {
    throw new ValidationError(
      `Target channel ${targetId} is not a guild text channel`,
      'Channel tujuan harus berupa text channel server yang dapat diakses bot.',
    );
  }
  return fetched as TextChannel;
}

async function sendPanelToChannel(
  channel: TextChannel,
  payload: ComponentsV2Payload,
): Promise<string> {
  const sent = await channel.send({
    flags: payload.flags,
    components: payload.components,
    files: payload.files,
  });
  return sent.id;
}

export function createPanelCommand(settingsRepo: GuildSettingsRepository): SlashCommand {
  return {
    data: new SlashCommandBuilder()
      .setName('panel')
      .setDescription('Publikasikan panel permanen TOKO ACIL (khusus Admin)')
      .addSubcommand((sub) =>
        sub
          .setName('status')
          .setDescription('Ubah status toko OPEN/CLOSED dan kirim panel status ber-banner')
          .addBooleanOption((opt) =>
            opt
              .setName('buka')
              .setDescription('true = TOKO ACIL OPEN!, false = TOKO ACIL CLOSED!')
              .setRequired(true),
          )
          .addChannelOption((opt) =>
            opt
              .setName('channel')
              .setDescription('Channel tujuan (default: status_channel atau channel saat ini)')
              .addChannelTypes(ChannelType.GuildText)
              .setRequired(false),
          )
          .addStringOption((opt) =>
            opt
              .setName('catatan')
              .setDescription('Catatan tambahan opsional (misal: info promo / jadwal buka)')
              .setMaxLength(200)
              .setRequired(false),
          ),
      )
      .addSubcommand((sub) =>
        sub
          .setName('kode')
          .setDescription(
            'Publikasikan Panel Produk Kode & Live Stock (dropdown langsung order + auto-refresh stok)',
          )
          .addChannelOption((opt) =>
            opt
              .setName('channel')
              .setDescription('Channel tujuan (default: channel saat ini)')
              .addChannelTypes(ChannelType.GuildText)
              .setRequired(false),
          )
          .addIntegerOption((opt) =>
            opt
              .setName('kategori')
              .setDescription('Opsional: pilih satu kategori tertentu dari daftar')
              .setMinValue(1)
              .setAutocomplete(true)
              .setRequired(false),
          ),
      )
      .addSubcommand((sub) =>
        sub
          .setName('custom')
          .setDescription(
            'Buat Panel Custom (Robux/Pricelist copy-paste + popup order & tombol ON/OFF langsung di panel)',
          )
          .addChannelOption((opt) =>
            opt
              .setName('channel')
              .setDescription('Channel tujuan (default: channel saat ini)')
              .addChannelTypes(ChannelType.GuildText)
              .setRequired(false),
          )
          .addAttachmentOption((opt) =>
            opt
              .setName('gambar')
              .setDescription(
                'Opsional: upload poster/gambar pricelist (default: banner TOKO ACIL)',
              )
              .setRequired(false),
          ),
      )
      .addSubcommand((sub) =>
        sub
          .setName('pricelist')
          .setDescription('Publikasikan panel daftar harga resmi TOKO ACIL')
          .addChannelOption((opt) =>
            opt
              .setName('channel')
              .setDescription('Channel tujuan (default: channel saat ini)')
              .addChannelTypes(ChannelType.GuildText)
              .setRequired(false),
          )
          .addIntegerOption((opt) =>
            opt
              .setName('kategori')
              .setDescription('Opsional: pilih satu kategori tertentu dari daftar')
              .setMinValue(1)
              .setAutocomplete(true)
              .setRequired(false),
          ),
      )
      .addSubcommand((sub) =>
        sub
          .setName('support')
          .setDescription('Publikasikan panel Supporting Area dengan tombol Buka Support')
          .addChannelOption((opt) =>
            opt
              .setName('channel')
              .setDescription('Channel tujuan (default: channel saat ini)')
              .addChannelTypes(ChannelType.GuildText)
              .setRequired(false),
          ),
      )
      .addSubcommand((sub) =>
        sub
          .setName('payment')
          .setDescription('Publikasikan panel Official Payment Methods TOKO ACIL')
          .addChannelOption((opt) =>
            opt
              .setName('channel')
              .setDescription('Channel tujuan (default: channel saat ini)')
              .addChannelTypes(ChannelType.GuildText)
              .setRequired(false),
          ),
      )
      .addSubcommand((sub) =>
        sub
          .setName('top-pembeli')
          .setDescription('Publikasikan panel leaderboard Top 10 Pembeli TOKO ACIL')
          .addChannelOption((opt) =>
            opt
              .setName('channel')
              .setDescription('Channel tujuan (default: channel saat ini)')
              .addChannelTypes(ChannelType.GuildText)
              .setRequired(false),
          ),
      ),

    async autocomplete(interaction, context) {
      await respondProductAutocomplete(interaction, context);
    },

    async execute(interaction, context) {
      const actor = extractActorContext(interaction);
      // Enforce ADMIN gate via getConfigSummary (which asserts allowed guild + ADMIN access).
      const summary = context.setupService.getConfigSummary(actor);
      const settings = summary.settings;
      const subcommand = interaction.options.getSubcommand(true);
      const explicitChannel = interaction.options.getChannel('channel', false);

      if (subcommand === 'custom') {
        const attachment = interaction.options.getAttachment('gambar', false);
        if (attachment) {
          const mime = attachment.contentType?.split(';')[0]?.trim().toLowerCase() ?? '';
          const allowed = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif']);
          if (!allowed.has(mime)) {
            throw new ValidationError(
              `Invalid custom panel image mime: ${mime}`,
              'Lampiran gambar harus berformat **PNG**, **JPG**, **WEBP**, atau **GIF**.',
            );
          }
          if (attachment.size > 8 * 1024 * 1024) {
            throw new ValidationError(
              `Custom panel image too large: ${attachment.size}`,
              'Ukuran gambar maksimal **8 MB**.',
            );
          }
        }

        const draftId = saveCustomPanelDraft({
          guildId: actor.guildId as string,
          authorId: actor.userId,
          channelId: explicitChannel?.id ?? interaction.channelId,
          customImageUrl: attachment?.url ?? null,
          customImageFilename: attachment?.name ?? null,
          createdAtMs: Date.now(),
        });

        await interaction.showModal(buildCustomOrderCreateModal(draftId));
        return;
      }

      await interaction.deferReply({ flags: MessageFlags.Ephemeral });

      if (subcommand === 'status') {
        const isOpen = interaction.options.getBoolean('buka', true);
        const note = interaction.options.getString('catatan', false);
        const updatedSettings = context.setupService.setStoreOpenStatus(actor, isOpen);

        const targetChannel = await resolveTargetTextChannel(
          interaction,
          explicitChannel?.id,
          updatedSettings.statusChannelId,
        );
        const payload = buildStoreStatusPanel({
          settings: updatedSettings,
          isOpen,
          customNote: note,
        });
        const messageId = await sendPanelToChannel(targetChannel, payload);
        if (actor.guildId) {
          context.panelRefresher.track({
            guildId: actor.guildId,
            panelType: 'STATUS',
            channelId: targetChannel.id,
            messageId,
          });
          await context.panelRefresher.refresh(actor.guildId, ['ORDER', 'PRICELIST']);
          const customPanels = context.customOrderPanelRepo.listByGuild(actor.guildId);
          for (const cp of customPanels) {
            await refreshCustomOrderPanelMessage({
              client: context.client,
              logger: context.logger,
              panel: cp,
              settings: updatedSettings,
            });
          }
        }

        await safeReply(interaction, {
          embeds: [
            createSuccessEmbed(
              `Panel Status Toko Dipublikasikan (${isOpen ? 'OPEN' : 'CLOSED'})`,
              `Status toko diperbarui menjadi **${isOpen ? 'BUKA (OPEN)' : 'TUTUP (CLOSED)'}**, panel dikirim ke <#${targetChannel.id}>, dan seluruh panel aktif otomatis disinkronkan.`,
            ),
          ],
          ephemeral: true,
        });
        return;
      }

      if (subcommand === 'pricelist') {
        const categoryId = interaction.options.getInteger('kategori', false);
        const catalog = context.catalogService.getActiveCatalog(actor);
        const categoryFilter = categoryId
          ? (catalog.categories.find((c) => c.id === categoryId) ?? null)
          : null;
        if (categoryId && !categoryFilter) {
          throw new NotFoundError(
            `Active category ${categoryId} not found`,
            `Kategori aktif dengan ID **#${categoryId}** tidak ditemukan.`,
          );
        }

        const targetChannel = await resolveTargetTextChannel(
          interaction,
          explicitChannel?.id,
          settings?.shopChannelId,
        );
        const payload = buildPricelistPanel({ catalog, settings, categoryFilter });
        const messageId = await sendPanelToChannel(targetChannel, payload);
        if (actor.guildId) {
          context.panelRefresher.track({
            guildId: actor.guildId,
            panelType: 'PRICELIST',
            categoryId: categoryFilter?.id ?? null,
            channelId: targetChannel.id,
            messageId,
          });
        }

        await safeReply(interaction, {
          embeds: [
            createSuccessEmbed(
              'Panel Pricelist Dipublikasikan',
              `Daftar harga resmi TOKO ACIL berhasil dikirim ke <#${targetChannel.id}> dan akan otomatis diperbarui saat produk berubah.`,
            ),
          ],
          ephemeral: true,
        });
        return;
      }

      if (subcommand === 'kode') {
        const categoryId = interaction.options.getInteger('kategori', false);
        const catalog = context.catalogService.getActiveCatalog(actor);
        const categoryFilter = categoryId
          ? (catalog.categories.find((c) => c.id === categoryId) ?? null)
          : null;
        if (categoryId && !categoryFilter) {
          throw new NotFoundError(
            `Active category ${categoryId} not found`,
            `Kategori aktif dengan ID **#${categoryId}** tidak ditemukan.`,
          );
        }

        const targetChannel = await resolveTargetTextChannel(
          interaction,
          explicitChannel?.id,
          null,
        );
        const freshSettings = actor.guildId ? settingsRepo.findByGuildId(actor.guildId) : settings;
        const payload = buildQuickOrderPanel({
          catalog,
          settings: freshSettings,
          categoryFilter,
        });
        const messageId = await sendPanelToChannel(targetChannel, payload);
        if (actor.guildId) {
          context.panelRefresher.track({
            guildId: actor.guildId,
            panelType: 'ORDER',
            categoryId: categoryFilter?.id ?? null,
            channelId: targetChannel.id,
            messageId,
          });
        }

        const scopeLabel = categoryFilter
          ? `kategori **${categoryFilter.name}**`
          : '**Semua Produk Kode**';
        await safeReply(interaction, {
          embeds: [
            createSuccessEmbed(
              'Panel Kode & Live Stock Dipublikasikan',
              `Panel kode ${scopeLabel} (live stock auto-refresh + dropdown langsung buka ticket) berhasil dikirim ke <#${targetChannel.id}>.`,
            ),
          ],
          ephemeral: true,
        });
        return;
      }

      if (subcommand === 'support') {
        const targetChannel = await resolveTargetTextChannel(
          interaction,
          explicitChannel?.id,
          null,
        );
        const payload = buildSupportAreaPanel(settings);
        const messageId = await sendPanelToChannel(targetChannel, payload);
        if (actor.guildId) {
          context.panelRefresher.track({
            guildId: actor.guildId,
            panelType: 'SUPPORT',
            channelId: targetChannel.id,
            messageId,
          });
        }

        await safeReply(interaction, {
          embeds: [
            createSuccessEmbed(
              'Panel Supporting Area Dipublikasikan',
              `Panel support dengan tombol **Buka Support** berhasil dikirim ke <#${targetChannel.id}>.`,
            ),
          ],
          ephemeral: true,
        });
        return;
      }

      if (subcommand === 'payment') {
        const methods = context.paymentService.listPaymentMethods(actor, { activeOnly: true });
        const targetChannel = await resolveTargetTextChannel(
          interaction,
          explicitChannel?.id,
          null,
        );
        const payload = buildPaymentInfoPanel({ methods, settings });
        const messageId = await sendPanelToChannel(targetChannel, payload);
        if (actor.guildId) {
          context.panelRefresher.track({
            guildId: actor.guildId,
            panelType: 'PAYMENT',
            channelId: targetChannel.id,
            messageId,
          });
        }

        await safeReply(interaction, {
          embeds: [
            createSuccessEmbed(
              'Panel Metode Pembayaran Dipublikasikan',
              `Panel **Official Payment** (${methods.length} metode aktif) berhasil dikirim ke <#${targetChannel.id}> dan akan otomatis diperbarui saat metode bayar berubah.`,
            ),
          ],
          ephemeral: true,
        });
        return;
      }

      // top-pembeli
      const spenders = context.reportService.getTopSpenders(actor, 10);
      const vouchSummary = actor.guildId ? context.vouchService.getGuildStats(actor.guildId) : null;
      const targetChannel = await resolveTargetTextChannel(interaction, explicitChannel?.id, null);
      const payload = buildTopSpendersPanel({
        spenders,
        settings,
        vouchSummary,
        vipTiers: context.vipTiers,
      });
      const messageId = await sendPanelToChannel(targetChannel, payload);
      if (actor.guildId) {
        context.panelRefresher.track({
          guildId: actor.guildId,
          panelType: 'TOP_SPENDERS',
          channelId: targetChannel.id,
          messageId,
        });
      }

      await safeReply(interaction, {
        embeds: [
          createSuccessEmbed(
            'Panel Top Pembeli Dipublikasikan',
            `Panel leaderboard **Top Pembeli** berhasil dikirim ke <#${targetChannel.id}> dan akan otomatis diperbarui saat ada transaksi/vouch baru.`,
          ),
        ],
        ephemeral: true,
      });
    },
  };
}
