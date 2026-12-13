import { EmbedBuilder, type AttachmentBuilder } from 'discord.js';
import {
  resolveLogoAsset,
  resolveMainBannerAsset,
  resolveThinBannerAsset,
} from '../../utils/brand-assets.js';
import { STORE_BRAND, hexColorToInt } from '../../utils/format.js';

export interface StoreEmbedOptions {
  title: string;
  description?: string;
  brandColorHex?: string | null;
}

export interface BrandMediaSettings {
  logoUrl?: string | null;
  bannerUrl?: string | null;
}

/**
 * Attaches TOKO ACIL logo (author icon + thumbnail) and banner image to an embed,
 * returning the corresponding local AttachmentBuilders (if local assets are used).
 */
export function decorateEmbedWithBrand(
  embed: EmbedBuilder,
  options: {
    settings?: BrandMediaSettings | null;
    banner?: 'main' | 'thin' | 'none';
    logo?: boolean;
  } = {},
): AttachmentBuilder[] {
  const files: AttachmentBuilder[] = [];
  const includeLogo = options.logo ?? true;
  const bannerKind = options.banner ?? 'main';

  if (includeLogo) {
    const logoAsset = resolveLogoAsset(options.settings ?? undefined);
    if (logoAsset) {
      embed.setAuthor({
        name: `${STORE_BRAND.name} • ${STORE_BRAND.tagline}`,
        iconURL: logoAsset.url,
      });
      embed.setThumbnail(logoAsset.url);
      if (logoAsset.file) {
        files.push(logoAsset.file);
      }
    }
  }

  if (bannerKind === 'main') {
    const bannerAsset = resolveMainBannerAsset(options.settings ?? undefined);
    if (bannerAsset) {
      embed.setImage(bannerAsset.url);
      if (bannerAsset.file) {
        files.push(bannerAsset.file);
      }
    }
  } else if (bannerKind === 'thin') {
    const thinAsset = resolveThinBannerAsset();
    if (thinAsset) {
      embed.setImage(thinAsset.url);
      if (thinAsset.file) {
        files.push(thinAsset.file);
      }
    }
  }

  return files;
}

function applyStandardFooter(embed: EmbedBuilder): EmbedBuilder {
  return embed
    .setFooter({
      text: STORE_BRAND.footerText,
    })
    .setTimestamp(new Date());
}

export function createStoreEmbed(options: StoreEmbedOptions): EmbedBuilder {
  const embed = new EmbedBuilder()
    .setColor(hexColorToInt(options.brandColorHex))
    .setTitle(options.title);

  if (options.description) {
    embed.setDescription(options.description);
  }

  return applyStandardFooter(embed);
}

export function createSuccessEmbed(title: string, description?: string): EmbedBuilder {
  const embed = new EmbedBuilder().setColor(STORE_BRAND.successColorInt).setTitle(title);

  if (description) {
    embed.setDescription(description);
  }

  return applyStandardFooter(embed);
}

export function createErrorEmbed(title: string, description: string): EmbedBuilder {
  return applyStandardFooter(
    new EmbedBuilder()
      .setColor(STORE_BRAND.errorColorInt)
      .setTitle(title)
      .setDescription(description),
  );
}
