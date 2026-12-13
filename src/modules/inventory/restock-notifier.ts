import type { Client, EmbedBuilder } from 'discord.js';
import type { Logger } from 'pino';
import type { CatalogRepository } from '../../repositories/catalog-repository.js';
import type { GuildSettingsRepository } from '../../repositories/guild-settings-repository.js';
import type { InventoryRepository } from '../../repositories/inventory-repository.js';
import type { RestockSubscriptionRepository } from '../../repositories/restock-subscription-repository.js';
import type { ActorContext, PermissionService } from '../../services/permission-service.js';
import { createSuccessEmbed } from '../../ui/embeds/base-embed.js';
import { NotFoundError, ValidationError } from '../../utils/errors.js';
import { STORE_BRAND, formatIdr } from '../../utils/format.js';
import { GUILD_EMOJIS } from '../../utils/guild-emojis.js';

export interface RestockToggleResult {
  subscribed: boolean;
  productName: string;
  variantName: string | null;
  effectivePrice: number;
}

export interface RestockNotificationResult {
  totalSubscribers: number;
  notifiedCount: number;
  failedDmCount: number;
}

export function formatRestockNotifySummary(result: RestockNotificationResult | null): string {
  if (!result || result.totalSubscribers === 0) {
    return '';
  }
  const failedNote =
    result.failedDmCount > 0 ? ` _(${result.failedDmCount} gagal karena DM tertutup)_` : '';
  return `\n🔔 Notifikasi restock terkirim via DM ke **${result.notifiedCount}/${result.totalSubscribers}** pembeli yang menunggu.${failedNote}`;
}

export function buildRestockAlertDmEmbed(params: {
  productName: string;
  variantName: string | null;
  effectivePrice: number;
  availableStock: number;
  shopChannelId: string | null;
}): EmbedBuilder {
  const displayName = params.variantName
    ? `${params.productName} (${params.variantName})`
    : params.productName;
  const orderHint = params.shopChannelId
    ? `Langsung checkout di <#${params.shopChannelId}> sebelum kehabisan lagi!`
    : `Langsung buka channel Order **${STORE_BRAND.name}** sebelum kehabisan lagi!`;

  return createSuccessEmbed(
    `Stok Ready Lagi — ${displayName}`,
    [
      `${GUILD_EMOJIS.alert.tag} Halo! Produk yang kamu tunggu di **${STORE_BRAND.name}** baru aja di-restock:`,
      '',
      `${GUILD_EMOJIS.cart.tag} **Produk:** ${displayName}`,
      `${GUILD_EMOJIS.payments.tag} **Harga:** **${formatIdr(params.effectivePrice)}**`,
      `${GUILD_EMOJIS.approved.tag} **Stok Tersedia:** **${params.availableStock} unit**`,
      '',
      `${GUILD_EMOJIS.arrowGreen.tag} ${orderHint}`,
    ].join('\n'),
  );
}

export class RestockNotifier {
  private readonly client: Client;
  private readonly logger: Logger;
  private readonly restockRepo: RestockSubscriptionRepository;
  private readonly catalogRepo: CatalogRepository;
  private readonly inventoryRepo: InventoryRepository;
  private readonly settingsRepo: GuildSettingsRepository;
  private readonly permissionService: PermissionService;

  public constructor(params: {
    client: Client;
    logger: Logger;
    restockRepo: RestockSubscriptionRepository;
    catalogRepo: CatalogRepository;
    inventoryRepo: InventoryRepository;
    settingsRepo: GuildSettingsRepository;
    permissionService: PermissionService;
  }) {
    this.client = params.client;
    this.logger = params.logger;
    this.restockRepo = params.restockRepo;
    this.catalogRepo = params.catalogRepo;
    this.inventoryRepo = params.inventoryRepo;
    this.settingsRepo = params.settingsRepo;
    this.permissionService = params.permissionService;
  }

  public toggleSubscription(
    actor: ActorContext,
    input: { productId: number; variantId: number | null },
  ): RestockToggleResult {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const guildId = actor.guildId as string;

    const product = this.catalogRepo.findProductById(input.productId);
    if (!product || product.deletedAt !== null || !product.active) {
      throw new NotFoundError(
        `Product ${input.productId} not found`,
        'Produk tidak ditemukan atau sudah tidak aktif.',
      );
    }

    let variantName: string | null = null;
    let effectivePrice = product.price;

    if (input.variantId !== null) {
      const variant = this.catalogRepo.findVariantById(input.variantId);
      if (!variant || variant.productId !== product.id || !variant.active) {
        throw new NotFoundError(
          `Variant ${input.variantId} not found for product ${product.id}`,
          'Varian produk tidak ditemukan atau sudah tidak aktif.',
        );
      }
      variantName = variant.name;
      effectivePrice = variant.priceOverride ?? product.price;
    }

    const alreadySubscribed = this.restockRepo.isSubscribed({
      guildId,
      userDiscordId: actor.userId,
      productId: product.id,
      variantId: input.variantId,
    });

    if (!alreadySubscribed) {
      if (product.deliveryMode !== 'AUTO') {
        throw new ValidationError(
          `Product ${product.id} is not AUTO delivery`,
          `Produk **${product.name}** diproses secara manual dan sudah selalu tersedia untuk diorder.`,
        );
      }

      const available = this.inventoryRepo.countAvailable(product.id, input.variantId);
      if (available > 0) {
        throw new ValidationError(
          `Product ${product.id} (variant=${input.variantId ?? 'none'}) already has ${available} stock`,
          `Stok **${product.name}${variantName ? ` (${variantName})` : ''}** sebenarnya sudah ready (**${available} unit**)! Kamu bisa langsung order sekarang.`,
        );
      }
    }

    const { subscribed } = this.restockRepo.toggleSubscription({
      guildId,
      userDiscordId: actor.userId,
      productId: product.id,
      variantId: input.variantId,
    });

    return {
      subscribed,
      productName: product.name,
      variantName,
      effectivePrice,
    };
  }

  public listActiveKeysForUser(guildId: string, userDiscordId: string): Set<string> {
    return this.restockRepo.listActiveKeysForUser(guildId, userDiscordId);
  }

  public countPendingByProductVariant(guildId: string): Map<string, number> {
    return this.restockRepo.countPendingByProductVariant(guildId);
  }

  public async notifyRestocked(input: {
    guildId: string;
    productId: number;
    variantId: number | null;
  }): Promise<RestockNotificationResult> {
    const subscribers = this.restockRepo.listPendingSubscribers({
      guildId: input.guildId,
      productId: input.productId,
      variantId: input.variantId,
    });

    if (subscribers.length === 0) {
      return { totalSubscribers: 0, notifiedCount: 0, failedDmCount: 0 };
    }

    const product = this.catalogRepo.findProductById(input.productId);
    if (!product || product.deletedAt !== null) {
      return { totalSubscribers: 0, notifiedCount: 0, failedDmCount: 0 };
    }

    const variant =
      input.variantId !== null ? this.catalogRepo.findVariantById(input.variantId) : null;
    const availableStock = this.inventoryRepo.countAvailable(input.productId, input.variantId);
    if (availableStock <= 0) {
      return { totalSubscribers: subscribers.length, notifiedCount: 0, failedDmCount: 0 };
    }

    const settings = this.settingsRepo.findByGuildId(input.guildId);
    const embed = buildRestockAlertDmEmbed({
      productName: product.name,
      variantName: variant?.name ?? null,
      effectivePrice: variant?.priceOverride ?? product.price,
      availableStock,
      shopChannelId: settings?.shopChannelId ?? null,
    });

    let notifiedCount = 0;
    let failedDmCount = 0;
    const processedIds: number[] = [];

    for (const sub of subscribers) {
      processedIds.push(sub.id);
      try {
        const user = await this.client.users.fetch(sub.userDiscordId);
        await user.send({ embeds: [embed] });
        notifiedCount += 1;
      } catch (error) {
        failedDmCount += 1;
        this.logger.warn(
          { err: error, userId: sub.userDiscordId, productId: input.productId },
          'Failed to deliver restock alert DM (user may have DMs disabled)',
        );
      }
    }

    this.restockRepo.markNotified(processedIds);

    return {
      totalSubscribers: subscribers.length,
      notifiedCount,
      failedDmCount,
    };
  }
}
