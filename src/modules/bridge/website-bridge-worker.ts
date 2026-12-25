import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import {
  ActionRowBuilder,
  AttachmentBuilder,
  ButtonBuilder,
  ButtonStyle,
  ChannelType,
  EmbedBuilder,
  type Client,
  type TextChannel,
} from 'discord.js';
import type { Logger } from 'pino';
import { buildCustomId } from '../../interactions/custom-id.js';
import type { GuildSettingsRepository } from '../../repositories/guild-settings-repository.js';
import type { StorefrontPanelRefresher } from '../panels/panel-refresher.js';
import { formatIdr, formatWib, STORE_BRAND } from '../../utils/format.js';
import {
  WebsiteBridgeClient,
  type DiscordOrderSyncItem,
  type WebsiteBridgeEvent,
  type WebsiteOrderSummary,
  type WebsiteStoreSnapshot,
} from './website-bridge-client.js';

interface PersistedBridgeState {
  initialized: boolean;
  lastEventId: number;
  syncedDiscordOrders: Record<string, string>;
}

export interface WebsiteBridgeStatusSummary {
  enabled: boolean;
  websiteUrl: string | null;
  connected: boolean;
  lastSyncAt: string | null;
  lastError: string | null;
  lastEventId: number;
  storeSnapshot: WebsiteStoreSnapshot | null;
}

interface SqliteDiscordOrderRow {
  order_code: string;
  created_at: string;
  product_snapshot: string;
  variant_snapshot: string | null;
  quantity: number;
  unit_price: number;
  total_price: number;
  delivery_mode: string;
  status: string;
  customer_discord_id: string;
  payment_method_name: string | null;
}

export class WebsiteBridgeWorker {
  public readonly client: WebsiteBridgeClient | null;
  private readonly discord: Client;
  private readonly db: DatabaseSync;
  private readonly logger: Logger;
  private readonly guildId: string;
  private readonly settingsRepo: GuildSettingsRepository;
  private readonly panelRefresher: StorefrontPanelRefresher;
  private readonly statePath: string;
  private readonly pollIntervalMs: number;
  private readonly syncDiscordOrders: boolean;
  private readonly salesFeedChannelId: string | null;
  private readonly paymentProofLogChannelId: string | null;

  private timer: NodeJS.Timeout | null = null;
  private isPolling = false;
  private lastDiscordSyncMs = 0;
  private state: PersistedBridgeState;
  private lastSyncAt: string | null = null;
  private lastError: string | null = null;
  private lastStoreSnapshot: WebsiteStoreSnapshot | null = null;

  public constructor(params: {
    websiteUrl?: string;
    bridgeSecret?: string;
    pollSeconds?: number;
    syncDiscordOrders?: boolean;
    botVersion: string;
    guildId: string;
    databasePath: string;
    discord: Client;
    db: DatabaseSync;
    logger: Logger;
    settingsRepo: GuildSettingsRepository;
    panelRefresher: StorefrontPanelRefresher;
    salesFeedChannelId: string | null;
    paymentProofLogChannelId: string | null;
  }) {
    this.discord = params.discord;
    this.db = params.db;
    this.logger = params.logger;
    this.guildId = params.guildId;
    this.settingsRepo = params.settingsRepo;
    this.panelRefresher = params.panelRefresher;
    this.pollIntervalMs = Math.max(5, Math.min(120, params.pollSeconds ?? 8)) * 1000;
    this.syncDiscordOrders = params.syncDiscordOrders ?? true;
    this.salesFeedChannelId = params.salesFeedChannelId;
    this.paymentProofLogChannelId = params.paymentProofLogChannelId;
    this.statePath = resolve(dirname(params.databasePath), 'website-bridge-state.json');

    this.client =
      params.websiteUrl && params.bridgeSecret
        ? new WebsiteBridgeClient({
            baseUrl: params.websiteUrl,
            secret: params.bridgeSecret,
            botVersion: params.botVersion,
            guildId: params.guildId,
          })
        : null;

    this.state = this.loadState();
  }

  public isEnabled(): boolean {
    return this.client !== null;
  }

  public getStatusSummary(): WebsiteBridgeStatusSummary {
    return {
      enabled: this.client !== null,
      websiteUrl: this.client?.getBaseUrl() ?? null,
      connected: this.lastSyncAt !== null && this.lastError === null,
      lastSyncAt: this.lastSyncAt,
      lastError: this.lastError,
      lastEventId: this.state.lastEventId,
      storeSnapshot: this.lastStoreSnapshot,
    };
  }

  public async lookupWebsiteOrder(orderId: string): Promise<WebsiteOrderSummary | null> {
    if (!this.client) return null;
    return this.client.fetchOrder(orderId);
  }

  public start(): void {
    if (!this.client) {
      this.logger.info(
        'Website Bridge nonaktif (isi WEBSITE_BRIDGE_URL dan WEBSITE_BRIDGE_SECRET di .env untuk menyatukan dengan tokoacil.web.id)',
      );
      return;
    }
    if (this.timer) return;

    this.logger.info(
      {
        websiteUrl: this.client.getBaseUrl(),
        pollIntervalMs: this.pollIntervalMs,
        syncDiscordOrders: this.syncDiscordOrders,
      },
      'Website Bridge worker dimulai',
    );

    // Run first poll shortly after Discord client ready
    setTimeout(() => {
      void this.tick();
    }, 3_000);

    this.timer = setInterval(() => {
      void this.tick();
    }, this.pollIntervalMs);
  }

  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }

  private loadState(): PersistedBridgeState {
    try {
      if (existsSync(this.statePath)) {
        const parsed = JSON.parse(readFileSync(this.statePath, 'utf8')) as Partial<PersistedBridgeState>;
        return {
          initialized: Boolean(parsed.initialized),
          lastEventId: typeof parsed.lastEventId === 'number' ? parsed.lastEventId : 0,
          syncedDiscordOrders:
            parsed.syncedDiscordOrders && typeof parsed.syncedDiscordOrders === 'object'
              ? parsed.syncedDiscordOrders
              : {},
        };
      }
    } catch {
      // fall through to clean default
    }
    return {
      initialized: false,
      lastEventId: 0,
      syncedDiscordOrders: {},
    };
  }

  private saveState(): void {
    try {
      mkdirSync(dirname(this.statePath), { recursive: true });
      writeFileSync(this.statePath, JSON.stringify(this.state, null, 2), 'utf8');
    } catch (error) {
      this.logger.warn({ err: error }, 'Gagal menyimpan state Website Bridge');
    }
  }

  private async tick(): Promise<void> {
    if (!this.client || this.isPolling || !this.discord.isReady()) {
      return;
    }
    this.isPolling = true;

    try {
      const sync = await this.client.pullSync(this.state.lastEventId);
      this.lastSyncAt = new Date().toISOString();
      this.lastError = null;
      this.lastStoreSnapshot = sync.store;

      // Apply live store open status & operational hours sync on every poll if changed
      await this.applyStoreSnapshotSync(sync.store);

      if (!this.state.initialized) {
        // First time connecting: avoid spamming old history, only process events from the last 10 minutes
        const tenMinAgoMs = Date.now() - 10 * 60 * 1000;
        const freshEvents = sync.events.filter(
          (ev) => Date.parse(ev.createdAt) >= tenMinAgoMs,
        );
        for (const ev of freshEvents) {
          await this.handleEvent(ev);
        }
        this.state.initialized = true;
        this.state.lastEventId = sync.latestEventId;
        this.saveState();
      } else if (sync.events.length > 0) {
        for (const ev of sync.events) {
          await this.handleEvent(ev);
          if (ev.id > this.state.lastEventId) {
            this.state.lastEventId = ev.id;
          }
        }
        this.saveState();
      } else if (sync.latestEventId > this.state.lastEventId) {
        this.state.lastEventId = sync.latestEventId;
        this.saveState();
      }

      // Push paid/completed Discord Bot orders into Website D1 every 45 seconds for combined omzet
      if (this.syncDiscordOrders && Date.now() - this.lastDiscordSyncMs >= 45_000) {
        this.lastDiscordSyncMs = Date.now();
        await this.syncCompletedDiscordOrdersToWebsite();
      }
    } catch (error) {
      this.lastError = error instanceof Error ? error.message : String(error);
      this.logger.warn({ err: error }, 'Polling Website Bridge sementara gagal');
    } finally {
      this.isPolling = false;
    }
  }

  private async fetchTextChannel(channelId: string | null | undefined): Promise<TextChannel | null> {
    if (!channelId) return null;
    try {
      const ch = await this.discord.channels.fetch(channelId);
      if (ch && ch.type === ChannelType.GuildText) {
        return ch as TextChannel;
      }
    } catch {
      return null;
    }
    return null;
  }

  private async applyStoreSnapshotSync(store: WebsiteStoreSnapshot): Promise<void> {
    const settings = this.settingsRepo.findByGuildId(this.guildId);
    if (!settings) return;

    const openChanged = settings.storeIsOpen !== store.storeOpen;
    const hoursChanged =
      Boolean(store.operationalHours) &&
      settings.operationalHoursText !== store.operationalHours;

    if (!openChanged && !hoursChanged) return;

    this.settingsRepo.upsert({
      guildId: settings.guildId,
      shopChannelId: settings.shopChannelId,
      orderChannelId: settings.orderChannelId,
      logChannelId: settings.logChannelId,
      ticketCategoryId: settings.ticketCategoryId,
      staffRoleId: settings.staffRoleId,
      adminRoleId: settings.adminRoleId,
      ownerRoleId: settings.ownerRoleId,
      paymentExpiryMinutes: settings.paymentExpiryMinutes,
      brandColorHex: settings.brandColorHex,
      vouchChannelId: settings.vouchChannelId,
      statusChannelId: settings.statusChannelId,
      promoChannelId: settings.promoChannelId,
      supportCategoryId: settings.supportCategoryId,
      storeGroupId: settings.storeGroupId,
      operationalHoursText: store.operationalHours || settings.operationalHoursText,
      logoUrl: settings.logoUrl,
      bannerUrl: settings.bannerUrl,
      storeIsOpen: store.storeOpen,
    });

    await this.panelRefresher
      .refresh(this.guildId, ['STATUS', 'ORDER', 'PRICELIST'])
      .catch(() => undefined);

    this.logger.info(
      { storeOpen: store.storeOpen, operationalHours: store.operationalHours },
      'Status toko & jam operasional Discord disinkronkan dari Website',
    );
  }

  private async handleEvent(ev: WebsiteBridgeEvent): Promise<void> {
    const settings = this.settingsRepo.findByGuildId(this.guildId);
    const p = ev.payload;

    if (ev.type === 'ORDER_CREATED' && p.orderId) {
      const targetChannel = await this.fetchTextChannel(
        settings?.logChannelId ?? settings?.orderChannelId,
      );
      if (!targetChannel) return;

      const embed = new EmbedBuilder()
        .setColor(0xa5e34a)
        .setTitle(`Order Website Baru - ${p.orderId}`)
        .setDescription(
          `Pesanan baru masuk melalui **tokoacil.web.id**${p.isOffHoursQueue ? ' (Antrean Malam WIB)' : ''}.`,
        )
        .addFields(
          { name: 'Produk', value: `${p.productName ?? '-'}\n${p.variantLabel ?? '-'}`, inline: true },
          { name: 'Total Bayar', value: formatIdr(p.totalIdr ?? 0), inline: true },
          { name: 'Metode', value: p.paymentMethodLabel ?? '-', inline: true },
          {
            name: 'Pembeli / Target',
            value:
              p.usernames && p.usernames.length > 0
                ? `${p.maskedCustomer ?? 'Web Buyer'} · Roblox: \`${p.usernames.join(', ')}\``
                : (p.maskedCustomer ?? 'Web Buyer'),
            inline: false,
          },
        )
        .setFooter({ text: `${STORE_BRAND.name} Website Bridge` })
        .setTimestamp(new Date(ev.createdAt));

      await targetChannel.send({ embeds: [embed] });
      return;
    }

    if (ev.type === 'PAYMENT_PROOF_UPLOADED' && p.orderId) {
      const approvalChannel = await this.fetchTextChannel(
        settings?.orderChannelId ?? settings?.logChannelId,
      );
      if (!approvalChannel) return;

      const proofFile = this.client
        ? await this.client.fetchOrderProof(p.orderId).catch(() => null)
        : null;

      const attachmentName = proofFile
        ? `bukti-${p.orderId.toLowerCase()}.${proofFile.ext}`
        : null;
      const files =
        proofFile && attachmentName
          ? [new AttachmentBuilder(proofFile.buffer, { name: attachmentName })]
          : [];

      const adminPing = settings?.adminRoleId ? `<@&${settings.adminRoleId}>` : '';
      const embed = new EmbedBuilder()
        .setColor(0xff6b9d)
        .setTitle(`Bukti Pembayaran Website - ${p.orderId}`)
        .setDescription(
          `Pembeli mengunggah bukti transfer di **tokoacil.web.id**. Silakan cek nominal & verifikasi langsung lewat tombol di bawah.${
            p.isAutoCode
              ? '\n\n**Produk Kode Otomatis:** Klik **Verifikasi Paid** untuk otomatis merilis kode dari Brankas Website!'
              : ''
          }`,
        )
        .addFields(
          { name: 'Produk', value: `${p.productName ?? '-'}\n${p.variantLabel ?? '-'} (x${p.quantity ?? 1})`, inline: true },
          { name: 'Total Tagihan', value: `**${formatIdr(p.totalIdr ?? 0)}**`, inline: true },
          { name: 'Metode Bayar', value: p.paymentMethodLabel ?? '-', inline: true },
          {
            name: 'Pembeli / Target',
            value:
              p.usernames && p.usernames.length > 0
                ? `${p.maskedCustomer ?? 'Web Buyer'} · Roblox: \`${p.usernames.join(', ')}\``
                : (p.maskedCustomer ?? 'Web Buyer'),
            inline: true,
          },
          { name: 'File Bukti', value: p.proofFileName ?? 'Lampiran Gambar', inline: true },
          { name: 'Panel Admin Web', value: `${this.client?.getBaseUrl() ?? 'https://tokoacil.web.id'}/admin`, inline: true },
        )
        .setFooter({ text: `${STORE_BRAND.name} Website Bridge · Khusus Admin/Owner` })
        .setTimestamp(new Date(ev.createdAt));

      if (attachmentName) {
        embed.setImage(`attachment://${attachmentName}`);
      }

      const actionRow = new ActionRowBuilder<ButtonBuilder>().addComponents(
        new ButtonBuilder()
          .setCustomId(
            buildCustomId({ domain: 'webord', action: 'approve', entityId: p.orderId }),
          )
          .setLabel(p.isAutoCode ? 'Verifikasi Paid & Rilis Kode' : 'Verifikasi Paid')
          .setStyle(ButtonStyle.Success),
        new ButtonBuilder()
          .setCustomId(
            buildCustomId({ domain: 'webord', action: 'complete', entityId: p.orderId }),
          )
          .setLabel('Tandai Completed')
          .setStyle(ButtonStyle.Primary),
        new ButtonBuilder()
          .setCustomId(
            buildCustomId({ domain: 'webord', action: 'reject', entityId: p.orderId }),
          )
          .setLabel('Tolak Bukti')
          .setStyle(ButtonStyle.Danger),
      );

      await approvalChannel.send({
        content: adminPing ? `${adminPing} Bukti pembayaran website baru masuk!` : undefined,
        embeds: [embed],
        components: [actionRow],
        files,
      });

      // Optional archive mirror to payment proof log channel
      if (
        this.paymentProofLogChannelId &&
        this.paymentProofLogChannelId !== approvalChannel.id
      ) {
        const logCh = await this.fetchTextChannel(this.paymentProofLogChannelId);
        if (logCh) {
          const mirrorFiles =
            proofFile && attachmentName
              ? [new AttachmentBuilder(proofFile.buffer, { name: attachmentName })]
              : [];
          await logCh
            .send({
              embeds: [embed],
              files: mirrorFiles,
            })
            .catch(() => undefined);
        }
      }
      return;
    }

    if (ev.type === 'ORDER_STATUS_CHANGED' && p.orderId) {
      if (p.status === 'Completed' && this.salesFeedChannelId) {
        const feedCh = await this.fetchTextChannel(this.salesFeedChannelId);
        if (feedCh) {
          const feedEmbed = new EmbedBuilder()
            .setColor(0xa5e34a)
            .setTitle('Transaksi Website Selesai!')
            .setDescription(
              `Pesanan baru saja selesai diproses melalui **tokoacil.web.id**. Terima kasih sudah belanja di **TOKO ACIL**!`,
            )
            .addFields(
              { name: 'Produk', value: `${p.productName ?? '-'} (${p.variantLabel ?? '-'})`, inline: true },
              { name: 'Nominal', value: formatIdr(p.totalIdr ?? 0), inline: true },
              { name: 'Pembeli', value: p.maskedCustomer ?? 'Pembeli Web', inline: true },
            )
            .setFooter({ text: `Order ID: ${p.orderId} · ${formatWib(ev.createdAt)}` });
          await feedCh.send({ embeds: [feedEmbed] }).catch(() => undefined);
        }
      }

      const logCh = await this.fetchTextChannel(settings?.logChannelId);
      if (logCh) {
        const statusEmbed = new EmbedBuilder()
          .setColor(p.status === 'Completed' ? 0x15803d : p.status === 'Failed' ? 0xb91c1c : 0xc28b2e)
          .setTitle(`Update Status Website - ${p.orderId}`)
          .setDescription(
            `Status berubah: **${p.prevStatus ?? '-'}** -> **${p.status ?? '-'}**\nDiproses oleh: ${p.actorLabel ?? 'Admin'}${
              p.autoDispensedCount && p.autoDispensedCount > 0
                ? `\nKode otomatis dirilis dari Brankas: **${p.autoDispensedCount} kode**`
                : ''
            }`,
          )
          .setFooter({ text: `${STORE_BRAND.name} Website Bridge` })
          .setTimestamp(new Date(ev.createdAt));
        await logCh.send({ embeds: [statusEmbed] }).catch(() => undefined);
      }
    }
  }

  private async syncCompletedDiscordOrdersToWebsite(): Promise<void> {
    if (!this.client) return;

    const rows = this.db
      .prepare(
        `
        SELECT
          o.order_code,
          o.created_at,
          o.product_snapshot,
          o.variant_snapshot,
          o.quantity,
          o.unit_price,
          o.total_price,
          o.delivery_mode,
          o.status,
          o.customer_discord_id,
          pm.name AS payment_method_name
        FROM orders o
        LEFT JOIN payment_methods pm ON pm.id = o.payment_method_id
        WHERE o.guild_id = ?
          AND o.status IN ('PAID', 'PROCESSING', 'DELIVERED', 'COMPLETED', 'REFUNDED')
        ORDER BY o.updated_at DESC
        LIMIT 40
        `,
      )
      .all(this.guildId) as unknown as SqliteDiscordOrderRow[];

    const toPush: DiscordOrderSyncItem[] = [];
    for (const row of rows) {
      if (this.state.syncedDiscordOrders[row.order_code] === row.status) {
        continue;
      }
      const maskedDiscord =
        row.customer_discord_id.length >= 6
          ? `Discord #${row.customer_discord_id.slice(-4)}`
          : 'Discord Buyer';

      toPush.push({
        orderCode: row.order_code,
        createdAt: row.created_at,
        productName: row.product_snapshot,
        variantLabel: row.variant_snapshot ?? row.product_snapshot,
        quantity: Math.max(1, Number(row.quantity) || 1),
        unitPriceIdr: Math.max(0, Math.round(Number(row.unit_price) || 0)),
        totalIdr: Math.max(0, Math.round(Number(row.total_price) || 0)),
        deliveryMode: row.delivery_mode === 'AUTO' ? 'AUTO' : 'MANUAL',
        status: row.status as DiscordOrderSyncItem['status'],
        customerMasked: maskedDiscord,
        paymentMethodLabel: row.payment_method_name ?? 'Discord',
      });
    }

    if (toPush.length === 0) return;

    const res = await this.client.pushDiscordOrders(toPush);
    for (const item of toPush) {
      this.state.syncedDiscordOrders[item.orderCode] = item.status;
    }
    this.saveState();

    this.logger.info(
      {
        syncedCount: res.syncedCount,
        createdCount: res.createdCount,
        updatedCount: res.updatedCount,
      },
      'Order Discord berhasil disinkronkan ke Dashboard Website',
    );
  }
}
