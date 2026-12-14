import type { EmbedBuilder } from 'discord.js';
import type { StoreInfoChannelEntry } from '../../modules/ai/ai-cs-responder.js';
import type { VipTierConfig } from '../../modules/loyalty/vip-tiers.js';
import type { SalesFeedConfig } from '../../modules/orders/receipt-and-feed.js';
import type { GuildSettings } from '../../repositories/guild-settings-repository.js';
import type { SystemHealthSnapshot } from '../../services/health-service.js';
import type { GuildConfigSummary } from '../../services/setup-service.js';
import { STORE_BRAND, formatIdr, formatUptime, formatWib } from '../../utils/format.js';
import { createStoreEmbed, createSuccessEmbed } from './base-embed.js';

function formatChannelMention(channelId: string | null): string {
  return channelId ? `<#${channelId}>` : 'Belum diatur';
}

function formatRoleMention(roleId: string | null): string {
  return roleId ? `<@&${roleId}>` : 'Belum diatur';
}

export function buildSetupSuccessEmbed(settings: GuildSettings): EmbedBuilder {
  return createSuccessEmbed(
    `${STORE_BRAND.name} — Konfigurasi Server Tersimpan`,
    'Pengaturan dasar toko berhasil disimpan ke database dan akan tetap aktif setelah bot restart.',
  ).addFields(
    {
      name: 'Channel Toko & Operasional',
      value: [
        `• Katalog Toko: ${formatChannelMention(settings.shopChannelId)}`,
        `• Notifikasi Order: ${formatChannelMention(settings.orderChannelId)}`,
        `• Audit Log: ${formatChannelMention(settings.logChannelId)}`,
        `• Kategori Ticket: ${formatChannelMention(settings.ticketCategoryId)}`,
        `• Channel Vouch: ${formatChannelMention(settings.vouchChannelId)}`,
        `• Channel Status: ${formatChannelMention(settings.statusChannelId)}`,
        `• Channel Promo: ${formatChannelMention(settings.promoChannelId)}`,
        `• Kategori Support: ${formatChannelMention(settings.supportCategoryId)}`,
      ].join('\n'),
      inline: false,
    },
    {
      name: 'Hak Akses Role',
      value: [
        `• Staff: ${formatRoleMention(settings.staffRoleId)}`,
        `• Admin: ${formatRoleMention(settings.adminRoleId)}`,
        `• Owner / Super Admin: ${settings.ownerRoleId ? `<@&${settings.ownerRoleId}>` : 'Discord Server Owner'}`,
      ].join('\n'),
      inline: false,
    },
    {
      name: 'Pengaturan Lainnya',
      value: [
        `• Batas Waktu Pembayaran: **${settings.paymentExpiryMinutes} menit**`,
        `• Warna Brand: \`${settings.brandColorHex ?? STORE_BRAND.defaultColorHex}\``,
        `• Status Toko: **${settings.storeIsOpen ? 'BUKA (OPEN)' : 'TUTUP (CLOSED)'}**`,
        `• Jam Operasional: ${settings.operationalHoursText ?? 'Default (08:00 – 23:00 WIB)'}`,
        `• Diperbarui: ${formatWib(settings.updatedAt)}`,
      ].join('\n'),
      inline: false,
    },
  );
}

export function buildConfigEmbed(
  summary: GuildConfigSummary,
  vipTiers: readonly VipTierConfig[] = [],
  aiCsStatus?: {
    aiEnabled: boolean;
    modelName: string;
    dedicatedChannelId: string | null;
    storeInfoChannels?: readonly StoreInfoChannelEntry[];
  },
  salesFeed?: SalesFeedConfig,
): EmbedBuilder {
  const settings = summary.settings;
  const statusLine = summary.isConfigured
    ? 'Lengkap dan siap digunakan (sinkron otomatis dari `.env`).'
    : `Belum lengkap. Field yang belum diatur: \`${summary.missingFields.join(', ')}\`. Lengkapi ID channel/role di file \`.env\` lalu restart bot.`;

  const embed = createStoreEmbed({
    title: `${STORE_BRAND.name} — Konfigurasi Aktif`,
    description: `**Status Setup:** ${statusLine}`,
    brandColorHex: settings?.brandColorHex,
  });

  if (!settings) {
    return embed.addFields({
      name: 'Langkah Berikutnya',
      value:
        'Isi `ORDER_PANEL_CHANNEL_ID`, `PAYMENT_APPROVAL_CHANNEL_ID`, `ORDER_LOG_CHANNEL_ID`, `TICKET_CATEGORY_ID`, `STAFF_ROLE_ID`, dan `ADMIN_ROLE_ID` di file `.env` lalu restart bot.',
    });
  }

  return embed.addFields(
    {
      name: 'Channel Khusus Admin / Staff',
      value: [
        `• Approve / Konfirmasi Bayar (\`PAYMENT_APPROVAL_CHANNEL_ID\`): ${formatChannelMention(settings.orderChannelId)}`,
        `• Log Order & Arsip Ticket (\`ORDER_LOG_CHANNEL_ID\`): ${formatChannelMention(settings.logChannelId)}`,
      ].join('\n'),
      inline: false,
    },
    {
      name: 'Channel Publik & Kategori Ticket',
      value: [
        `• Panel Order / Katalog (\`ORDER_PANEL_CHANNEL_ID\`): ${formatChannelMention(settings.shopChannelId)}`,
        `• Testimoni / Vouch (\`VOUCH_CHANNEL_ID\`): ${formatChannelMention(settings.vouchChannelId)}`,
        `• Status Toko OPEN/CLOSED (\`STATUS_CHANNEL_ID\`): ${formatChannelMention(settings.statusChannelId)}`,
        `• Info Promo (\`PROMO_CHANNEL_ID\`): ${formatChannelMention(settings.promoChannelId)}`,
        `• Kategori Ticket Order (\`TICKET_CATEGORY_ID\`): ${formatChannelMention(settings.ticketCategoryId)}`,
        `• Kategori Ticket Support (\`SUPPORT_CATEGORY_ID\`): ${formatChannelMention(settings.supportCategoryId)}`,
      ].join('\n'),
      inline: false,
    },
    {
      name: 'Role & Kebijakan',
      value: [
        `• Staff: ${formatRoleMention(settings.staffRoleId)}`,
        `• Admin: ${formatRoleMention(settings.adminRoleId)}`,
        `• Owner Role: ${settings.ownerRoleId ? `<@&${settings.ownerRoleId}>` : 'Discord Server Owner'}`,
        `• Batas Waktu Pembayaran: **${settings.paymentExpiryMinutes} menit**`,
        `• Warna Brand: \`${settings.brandColorHex ?? STORE_BRAND.defaultColorHex}\``,
        `• Status Toko: **${settings.storeIsOpen ? 'BUKA (OPEN)' : 'TUTUP (CLOSED)'}**`,
        `• Jam Operasional: ${settings.operationalHoursText ?? 'Default (08:00 – 23:00 WIB)'}`,
        `• Tier Member / VIP: ${
          vipTiers.length > 0
            ? vipTiers.map((t) => `**${t.name}** (≥ ${formatIdr(t.minSpentIdr)})`).join(' → ')
            : 'Belum diatur (`VIP_TIERS` di `.env`)'
        }`,
        `• AI CS Auto-Jawab: ${
          aiCsStatus?.aiEnabled
            ? `**Aktif** (\`${aiCsStatus.modelName}\`)`
            : '**Mode FAQ Lokal** (`GEMINI_API_KEY` opsional di `.env`)'
        }${aiCsStatus?.dedicatedChannelId ? ` • Channel CS: <#${aiCsStatus.dedicatedChannelId}>` : ' • Trigger: `@mention` bot'}`,
        `• Store Information AI CS: ${
          aiCsStatus?.storeInfoChannels && aiCsStatus.storeInfoChannels.length > 0
            ? aiCsStatus.storeInfoChannels
                .map((entry) => `**${entry.label}** (<#${entry.channelId}>)`)
                .join(' • ')
            : 'Belum diatur (`ROBUX_VILOG_CHANNEL_ID`, `ROBUX_VISEND_CHANNEL_ID`, `GIFT_ITEM_GAME_CHANNEL_ID`, `LIMITED_ITEM_CHANNEL_ID`, `REDFINGER_CHANNEL_ID` di `.env`)'
        }`,
        `• Live Feed Terjual (\`SALES_FEED_CHANNEL_ID\`): ${
          salesFeed?.channelId
            ? `<#${salesFeed.channelId}> _(${salesFeed.anonymizeBuyer ? 'Buyer Anonim' : 'Tampilkan Buyer'})_`
            : 'Nonaktif (opsional di `.env`)'
        }`,
        '• Struk / Invoice Resmi: **Aktif Otomatis** (Ticket + DM Pembeli)',
      ].join('\n'),
      inline: false,
    },
    {
      name: 'Terakhir Diperbarui',
      value: formatWib(settings.updatedAt),
      inline: false,
    },
  );
}

export function buildStatusEmbed(snapshot: SystemHealthSnapshot): EmbedBuilder {
  const pingDisplay =
    snapshot.discordWsPingMs !== null && snapshot.discordWsPingMs >= 0
      ? `${snapshot.discordWsPingMs} ms`
      : 'Menunggu heartbeat';

  const dbStatus = snapshot.database.ok ? 'Sehat' : 'Bermasalah';
  const setupStatus = snapshot.isStoreConfigured
    ? 'Terkonfigurasi'
    : 'Belum lengkap (isi file `.env`)';

  return createStoreEmbed({
    title: `${STORE_BRAND.name} — Status Sistem`,
    description: `Pemeriksaan kesehatan bot dan database pada ${formatWib(snapshot.checkedAtUtc)}.`,
  }).addFields(
    {
      name: 'Aplikasi & Discord',
      value: [
        `• Versi Aplikasi: \`v${snapshot.appVersion}\``,
        `• Runtime Node.js: \`${snapshot.nodeVersion}\``,
        `• Latensi Gateway: **${pingDisplay}**`,
        `• Uptime: **${formatUptime(snapshot.uptimeSeconds)}**`,
        `• Status Setup Toko: **${setupStatus}**`,
      ].join('\n'),
      inline: false,
    },
    {
      name: 'Database SQLite',
      value: [
        `• Status Koneksi: **${dbStatus}**`,
        `• Versi SQLite: \`${snapshot.database.sqliteVersion}\``,
        `• Journal Mode: \`${snapshot.database.journalMode}\``,
        `• Foreign Keys: \`${snapshot.database.foreignKeysEnabled ? 'ON' : 'OFF'}\``,
        `• Migrasi: **${snapshot.appliedMigrationsCount}** terpasang, **${snapshot.pendingMigrationsCount}** tertunda`,
      ].join('\n'),
      inline: false,
    },
  );
}
