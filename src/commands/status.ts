import { EmbedBuilder, MessageFlags, SlashCommandBuilder } from 'discord.js';
import { extractActorContext, safeReply } from '../interactions/reply.js';
import { buildConfigEmbed, buildStatusEmbed } from '../ui/embeds/system-embeds.js';
import { formatIdr, formatWib, STORE_BRAND } from '../utils/format.js';
import type { SlashCommand } from './types.js';

export const statusCommand: SlashCommand = {
  data: new SlashCommandBuilder()
    .setName('status')
    .setDescription('Cek kesehatan bot, SQLite, dan konfigurasi aktif .env (khusus Admin)'),

  async execute(interaction, context) {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });

    const actor = extractActorContext(interaction);
    const uptimeSeconds = (Date.now() - context.startedAtMs) / 1000;
    const wsPing = Number.isFinite(context.client.ws.ping)
      ? Math.round(context.client.ws.ping)
      : null;

    const snapshot = context.healthService.getSystemStatus(actor, {
      discordWsPingMs: wsPing,
      uptimeSeconds,
    });
    const configSummary = context.setupService.getConfigSummary(actor);

    const bridge = context.websiteBridge.getStatusSummary();
    const bridgeEmbed = new EmbedBuilder()
      .setColor(bridge.connected ? 0xa5e34a : bridge.enabled ? 0xb45309 : 0x64748b)
      .setTitle('Website Bridge (tokoacil.web.id)')
      .setDescription(
        !bridge.enabled
          ? 'Status: **Nonaktif** (Isi `WEBSITE_BRIDGE_URL` & `WEBSITE_BRIDGE_SECRET` di `.env`).'
          : bridge.connected
            ? `Status: **Terhubung Real-Time** ke \`${bridge.websiteUrl}\``
            : `Status: **Menunggu / Terputus** (${bridge.lastError ?? 'Menunggu sinkronisasi awal'})`,
      )
      .addFields(
        {
          name: 'Sinkronisasi Terakhir',
          value: bridge.lastSyncAt ? formatWib(bridge.lastSyncAt) : 'Belum pernah',
          inline: true,
        },
        {
          name: 'Toko Web & Tarif Robux',
          value: bridge.storeSnapshot
            ? `${bridge.storeSnapshot.storeOpen ? 'BUKA' : 'TUTUP'} · Rp${bridge.storeSnapshot.robuxRateUsn}/R$`
            : '-',
          inline: true,
        },
        {
          name: 'Omzet Web Hari Ini',
          value: bridge.storeSnapshot
            ? `${formatIdr(bridge.storeSnapshot.todayRevenueIdr)} (${bridge.storeSnapshot.todayOrders} order)`
            : '-',
          inline: true,
        },
        {
          name: 'Stok Brankas Kode Web',
          value: bridge.storeSnapshot
            ? `${bridge.storeSnapshot.vaultTotalAvailable} kode siap kirim · ${bridge.storeSnapshot.waitingVerificationCount} bukti menunggu`
            : '-',
          inline: false,
        },
      )
      .setFooter({ text: STORE_BRAND.footerText })
      .setTimestamp(new Date());

    await safeReply(interaction, {
      embeds: [
        buildStatusEmbed(snapshot),
        buildConfigEmbed(
          configSummary,
          context.vipTiers,
          context.aiCsResponder.getStatusSummary(),
          context.salesFeed,
        ),
        bridgeEmbed,
      ],
      ephemeral: true,
    });
  },
};
