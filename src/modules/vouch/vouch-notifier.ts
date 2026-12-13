import { ChannelType, type Client, type TextChannel } from 'discord.js';
import type { Logger } from 'pino';
import type { GuildSettings } from '../../repositories/guild-settings-repository.js';
import type { OrderRecord } from '../../repositories/order-repository.js';
import type { VouchRecord } from '../../repositories/vouch-repository.js';
import type { VouchService } from '../../services/vouch-service.js';
import { buildVouchCard, buildVouchPromptRows } from '../../ui/components-v2/storefront-panels.js';
import { createStoreEmbed, decorateEmbedWithBrand } from '../../ui/embeds/base-embed.js';
import { STORE_BRAND, formatIdr } from '../../utils/format.js';

export interface AutoVouchDmOutcome {
  attempted: boolean;
  dmSent: boolean;
  reason: 'SENT' | 'ALREADY_SENT' | 'DM_CLOSED_OR_FAILED';
}

export async function sendAutoVouchDmPrompt(params: {
  client: Client;
  logger: Logger;
  vouchService: VouchService;
  order: OrderRecord;
  brandColorHex?: string | null;
}): Promise<AutoVouchDmOutcome> {
  const claimed = params.vouchService.tryClaimAutoVouchPrompt(params.order.id);
  if (!claimed) {
    return { attempted: false, dmSent: false, reason: 'ALREADY_SENT' };
  }

  const productLabel = params.order.variantSnapshot
    ? `${params.order.productSnapshot} — ${params.order.variantSnapshot}`
    : params.order.productSnapshot;

  try {
    const user = await params.client.users.fetch(params.order.customerDiscordId);
    const vouchEmbed = createStoreEmbed({
      title: `Terima Kasih Telah Berbelanja di ${STORE_BRAND.name}!`,
      description: [
        `Pesanan Anda \`${params.order.orderCode}\` telah selesai/terkirim.`,
        '',
        `• **Produk:** ${productLabel}`,
        `• **Total:** ${formatIdr(params.order.totalPrice)}`,
        '',
        'Luangkan waktu sejenak untuk memberikan **vouch / rating (1–5 bintang)** dengan klik tombol di bawah ini. Testimoni Anda sangat berarti bagi kami!',
      ].join('\n'),
      brandColorHex: params.brandColorHex,
    });
    const vouchFiles = decorateEmbedWithBrand(vouchEmbed, { logo: true, banner: 'main' });

    await user.send({
      embeds: [vouchEmbed],
      files: vouchFiles,
      components: buildVouchPromptRows(params.order.id),
    });

    params.logger.info(
      { orderId: params.order.id, orderCode: params.order.orderCode },
      'Sent automatic DM vouch prompt to customer',
    );
    return { attempted: true, dmSent: true, reason: 'SENT' };
  } catch (error) {
    // Gracefully handle Discord error 50007 (Cannot send messages to this user / DMs closed)
    params.logger.warn(
      {
        err: error,
        orderId: params.order.id,
        orderCode: params.order.orderCode,
        customerDiscordId: params.order.customerDiscordId,
      },
      'Could not send automatic DM vouch prompt (customer DMs may be closed); fallback button remains in ticket',
    );
    return { attempted: true, dmSent: false, reason: 'DM_CLOSED_OR_FAILED' };
  }
}

export async function publishVouchCardToChannel(params: {
  client: Client;
  logger: Logger;
  vouchService: VouchService;
  vouch: VouchRecord;
  buyerAvatarUrl?: string | null;
  settings: GuildSettings | null;
}): Promise<{ published: boolean; channelId: string | null; messageId: string | null }> {
  const channelId = params.settings?.vouchChannelId ?? null;
  if (!channelId) {
    return { published: false, channelId: null, messageId: null };
  }

  try {
    const fetched = await params.client.channels.fetch(channelId);
    if (!fetched || fetched.type !== ChannelType.GuildText) {
      return { published: false, channelId, messageId: null };
    }

    const payload = buildVouchCard({
      vouch: params.vouch,
      buyerAvatarUrl: params.buyerAvatarUrl,
      settings: params.settings,
    });

    const sent = await (fetched as TextChannel).send({
      flags: payload.flags,
      components: payload.components,
      files: payload.files,
    });

    params.vouchService.markVouchPublished(params.vouch.id, channelId, sent.id);
    return { published: true, channelId, messageId: sent.id };
  } catch (error) {
    params.logger.warn(
      { err: error, vouchId: params.vouch.id, channelId },
      'Failed to publish vouch card to vouch channel',
    );
    return { published: false, channelId, messageId: null };
  }
}
