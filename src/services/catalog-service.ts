import type { DatabaseSync } from 'node:sqlite';
import { withTransaction } from '../database/connection.js';
import type { DeliveryMode, StockPolicy } from '../modules/orders/order-state-machine.js';
import type {
  CatalogRepository,
  CategoryRecord,
  ProductRecord,
  ProductVariantRecord,
} from '../repositories/catalog-repository.js';
import type { GuildSettingsRepository } from '../repositories/guild-settings-repository.js';
import { NotFoundError, ValidationError } from '../utils/errors.js';
import type { AuditService } from './audit-service.js';
import type { ActorContext, PermissionService } from './permission-service.js';

export interface ProductAvailabilityView {
  product: ProductRecord;
  categoryName: string;
  variants: readonly VariantAvailabilityView[];
  availableStock: number | null;
  isPurchasable: boolean;
}

export interface VariantAvailabilityView {
  variant: ProductVariantRecord;
  effectivePrice: number;
  availableStock: number | null;
  isPurchasable: boolean;
}

export interface ActiveCatalogView {
  categories: readonly CategoryRecord[];
  productsByCategory: ReadonlyMap<number, readonly ProductAvailabilityView[]>;
  brandColorHex: string | null;
}

function validateNonEmptyText(value: string, label: string, maxLength: number): string {
  const trimmed = value.trim();
  if (trimmed.length === 0) {
    throw new ValidationError(`${label} cannot be empty`, `Field **${label}** wajib diisi.`);
  }
  if (trimmed.length > maxLength) {
    throw new ValidationError(
      `${label} exceeds ${maxLength} chars`,
      `Field **${label}** maksimal ${maxLength} karakter.`,
    );
  }
  return trimmed;
}

function validateIdrPrice(price: number, label: string): number {
  if (!Number.isSafeInteger(price) || price < 0) {
    throw new ValidationError(
      `Invalid IDR integer for ${label}: ${price}`,
      `Nilai **${label}** harus berupa bilangan bulat Rupiah (minimal 0).`,
    );
  }
  return price;
}

function validateOptionalHttpUrl(url: string | null | undefined, label: string): string | null {
  if (!url || url.trim() === '') {
    return null;
  }
  const trimmed = url.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new ValidationError(
      `Invalid URL for ${label}`,
      `URL **${label}** tidak valid. Gunakan tautan \`https://...\` yang benar.`,
    );
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new ValidationError(
      `Unsupported protocol for ${label}`,
      `URL **${label}** harus menggunakan protokol \`https://\` atau \`http://\`.`,
    );
  }
  return parsed.toString();
}

export class CatalogService {
  private readonly db: DatabaseSync;
  private readonly catalogRepo: CatalogRepository;
  private readonly settingsRepo: GuildSettingsRepository;
  private readonly permissionService: PermissionService;
  private readonly auditService: AuditService;

  public constructor(params: {
    db: DatabaseSync;
    catalogRepo: CatalogRepository;
    settingsRepo: GuildSettingsRepository;
    permissionService: PermissionService;
    auditService: AuditService;
  }) {
    this.db = params.db;
    this.catalogRepo = params.catalogRepo;
    this.settingsRepo = params.settingsRepo;
    this.permissionService = params.permissionService;
    this.auditService = params.auditService;
  }

  public createCategory(
    actor: ActorContext,
    input: { name: string; sortOrder?: number },
  ): CategoryRecord {
    this.assertAdmin(actor);
    const name = validateNonEmptyText(input.name, 'Nama Kategori', 60);
    const sortOrder = input.sortOrder ?? 0;
    if (!Number.isSafeInteger(sortOrder)) {
      throw new ValidationError(
        'Invalid category sortOrder',
        'Urutan kategori harus berupa bilangan bulat.',
      );
    }

    if (this.catalogRepo.findCategoryByName(name)) {
      throw new ValidationError(
        `Duplicate category name: ${name}`,
        `Kategori dengan nama **${name}** sudah ada. Gunakan nama lain.`,
      );
    }

    return withTransaction(this.db, () => {
      const created = this.catalogRepo.createCategory({ name, sortOrder });
      this.auditService.record({
        actorId: actor.userId,
        action: 'CATEGORY_CREATED',
        entityType: 'category',
        entityId: String(created.id),
        metadata: { name: created.name, sortOrder: created.sortOrder },
      });
      return created;
    });
  }

  public ensureCategoryByName(
    actor: ActorContext,
    rawName?: string | null,
  ): { category: CategoryRecord; created: boolean } {
    this.assertAdmin(actor);
    const name = validateNonEmptyText(rawName?.trim() || 'Umum', 'Nama Kategori', 60);
    const existing = this.catalogRepo.findCategoryByName(name);
    if (existing) {
      return { category: existing, created: false };
    }
    const created = this.createCategory(actor, { name, sortOrder: 0 });
    return { category: created, created: true };
  }

  public createProductQuick(
    actor: ActorContext,
    input: {
      name: string;
      price: number;
      categoryName?: string | null;
      deliveryMode?: DeliveryMode;
      description?: string;
      imageUrl?: string | null;
      allowQuantity?: boolean;
    },
  ): { product: ProductRecord; category: CategoryRecord; categoryCreated: boolean } {
    this.assertAdmin(actor);
    const deliveryMode: DeliveryMode = input.deliveryMode ?? 'MANUAL';
    const stockPolicy: StockPolicy = deliveryMode === 'AUTO' ? 'TRACKED' : 'UNLIMITED';
    const { category, created: categoryCreated } = this.ensureCategoryByName(
      actor,
      input.categoryName,
    );

    const product = this.createProduct(actor, {
      categoryId: category.id,
      name: input.name,
      price: input.price,
      deliveryMode,
      stockPolicy,
      description: input.description,
      imageUrl: input.imageUrl,
      allowQuantity: input.allowQuantity,
    });

    return { product, category, categoryCreated };
  }

  public createProductsBulkFromText(
    actor: ActorContext,
    input: {
      rawLines: string;
      defaultCategoryName?: string | null;
      defaultDeliveryMode?: DeliveryMode;
    },
  ): { products: ProductRecord[]; createdCategoryNames: string[] } {
    this.assertAdmin(actor);

    const rawList = input.rawLines
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);

    if (rawList.length === 0) {
      throw new ValidationError(
        'Bulk product list is empty',
        'Daftar produk tidak boleh kosong. Contoh per baris: `Robux 100 | 15000`.',
      );
    }
    if (rawList.length > 25) {
      throw new ValidationError(
        'Bulk product list exceeds 25 lines',
        'Maksimal **25 produk** sekaligus dalam satu kali kirim.',
      );
    }

    const defaultMode: DeliveryMode = input.defaultDeliveryMode ?? 'MANUAL';
    const defaultCategory = input.defaultCategoryName?.trim() || 'Umum';

    const parsedItems: Array<{
      name: string;
      price: number;
      categoryName: string;
      deliveryMode: DeliveryMode;
    }> = [];

    for (let index = 0; index < rawList.length; index += 1) {
      const lineNo = index + 1;
      const parts = rawList[index]!.split('|').map((p) => p.trim());
      if (parts.length < 2) {
        throw new ValidationError(
          `Invalid bulk line ${lineNo}`,
          `Baris **#${lineNo}** tidak sesuai format. Gunakan format \`Nama Produk | Harga\` (opsional \`| Kategori | AUTO/MANUAL\`).`,
        );
      }

      const name = validateNonEmptyText(parts[0] ?? '', `Nama Produk (Baris #${lineNo})`, 80);
      const cleanPriceDigits = (parts[1] ?? '').replace(/^[Rr][Pp]\s*/, '').replace(/[.,\s_]/g, '');
      if (!/^\d+$/.test(cleanPriceDigits)) {
        throw new ValidationError(
          `Invalid price on bulk line ${lineNo}`,
          `Harga pada baris **#${lineNo}** (\`${parts[1]}\`) tidak valid. Contoh: \`15000\` atau \`15.000\`.`,
        );
      }
      const price = validateIdrPrice(
        Number.parseInt(cleanPriceDigits, 10),
        `Harga (Baris #${lineNo})`,
      );
      const categoryName = parts[2] ? parts[2].slice(0, 60) : defaultCategory;

      let deliveryMode: DeliveryMode = defaultMode;
      if (parts[3]) {
        const modeUpper = parts[3].toUpperCase();
        if (modeUpper !== 'AUTO' && modeUpper !== 'MANUAL') {
          throw new ValidationError(
            `Invalid delivery mode on bulk line ${lineNo}`,
            `Tipe pada baris **#${lineNo}** harus \`MANUAL\` atau \`AUTO\`.`,
          );
        }
        deliveryMode = modeUpper;
      }

      parsedItems.push({ name, price, categoryName, deliveryMode });
    }

    const products: ProductRecord[] = [];
    const createdCategoryNames: string[] = [];

    for (const item of parsedItems) {
      const result = this.createProductQuick(actor, {
        name: item.name,
        price: item.price,
        categoryName: item.categoryName,
        deliveryMode: item.deliveryMode,
      });
      products.push(result.product);
      if (result.categoryCreated) {
        createdCategoryNames.push(result.category.name);
      }
    }

    return { products, createdCategoryNames };
  }

  public listCategories(
    actor: ActorContext,
    options: { activeOnly?: boolean } = {},
  ): CategoryRecord[] {
    this.permissionService.assertAllowedGuild(actor.guildId);
    if (!options.activeOnly) {
      this.assertAdmin(actor);
    }
    return this.catalogRepo.listCategories(options);
  }

  public createProduct(
    actor: ActorContext,
    input: {
      categoryId: number;
      name: string;
      description?: string;
      imageUrl?: string | null;
      price: number;
      deliveryMode: DeliveryMode;
      stockPolicy: StockPolicy;
      allowQuantity?: boolean;
      requiresRobloxCheck?: boolean;
    },
  ): ProductRecord {
    this.assertAdmin(actor);

    const category = this.catalogRepo.findCategoryById(input.categoryId);
    if (!category) {
      throw new NotFoundError(
        `Category ${input.categoryId} not found`,
        `Kategori ID **${input.categoryId}** tidak ditemukan. Periksa daftar kategori dengan \`/produk kategori-daftar\`.`,
      );
    }

    const name = validateNonEmptyText(input.name, 'Nama Produk', 80);
    const description = (input.description ?? '').trim();
    if (description.length > 1000) {
      throw new ValidationError(
        'Product description exceeds 1000 chars',
        'Deskripsi produk maksimal 1000 karakter.',
      );
    }
    const price = validateIdrPrice(input.price, 'Harga Produk');
    const imageUrl = validateOptionalHttpUrl(input.imageUrl, 'Gambar Produk');

    return withTransaction(this.db, () => {
      const created = this.catalogRepo.createProduct({
        categoryId: category.id,
        name,
        description,
        imageUrl,
        price,
        deliveryMode: input.deliveryMode,
        stockPolicy: input.stockPolicy,
        allowQuantity: input.allowQuantity ?? true,
        requiresRobloxCheck: input.requiresRobloxCheck ?? false,
      });

      this.auditService.record({
        actorId: actor.userId,
        action: 'PRODUCT_CREATED',
        entityType: 'product',
        entityId: String(created.id),
        metadata: {
          name: created.name,
          categoryId: created.categoryId,
          price: created.price,
          deliveryMode: created.deliveryMode,
          stockPolicy: created.stockPolicy,
        },
      });

      return created;
    });
  }

  public updateProduct(
    actor: ActorContext,
    productId: number,
    patch: {
      categoryId?: number;
      name?: string;
      description?: string;
      imageUrl?: string | null;
      price?: number;
      deliveryMode?: DeliveryMode;
      stockPolicy?: StockPolicy;
      allowQuantity?: boolean;
      requiresRobloxCheck?: boolean;
      active?: boolean;
    },
  ): ProductRecord {
    this.assertAdmin(actor);

    const existing = this.catalogRepo.findProductById(productId);
    if (!existing || existing.deletedAt !== null) {
      throw new NotFoundError(
        `Product ${productId} not found`,
        `Produk ID **${productId}** tidak ditemukan atau sudah dihapus.`,
      );
    }

    if (patch.categoryId !== undefined && !this.catalogRepo.findCategoryById(patch.categoryId)) {
      throw new NotFoundError(
        `Category ${patch.categoryId} not found`,
        `Kategori ID **${patch.categoryId}** tidak ditemukan.`,
      );
    }

    const sanitizedName =
      patch.name !== undefined ? validateNonEmptyText(patch.name, 'Nama Produk', 80) : undefined;
    const sanitizedDesc = patch.description !== undefined ? patch.description.trim() : undefined;
    if (sanitizedDesc !== undefined && sanitizedDesc.length > 1000) {
      throw new ValidationError(
        'Product description exceeds 1000 chars',
        'Deskripsi produk maksimal 1000 karakter.',
      );
    }
    const sanitizedPrice =
      patch.price !== undefined ? validateIdrPrice(patch.price, 'Harga Produk') : undefined;
    const sanitizedImageUrl =
      patch.imageUrl !== undefined
        ? validateOptionalHttpUrl(patch.imageUrl, 'Gambar Produk')
        : undefined;

    return withTransaction(this.db, () => {
      const updated = this.catalogRepo.updateProduct(productId, {
        categoryId: patch.categoryId,
        name: sanitizedName,
        description: sanitizedDesc,
        imageUrl: sanitizedImageUrl,
        price: sanitizedPrice,
        deliveryMode: patch.deliveryMode,
        stockPolicy: patch.stockPolicy,
        allowQuantity: patch.allowQuantity,
        requiresRobloxCheck: patch.requiresRobloxCheck,
        active: patch.active,
      });

      if (!updated) {
        throw new NotFoundError(
          `Product ${productId} vanished during update`,
          `Produk ID **${productId}** tidak ditemukan.`,
        );
      }

      this.auditService.record({
        actorId: actor.userId,
        action: 'PRODUCT_UPDATED',
        entityType: 'product',
        entityId: String(updated.id),
        metadata: {
          name: updated.name,
          price: updated.price,
          active: updated.active,
          deliveryMode: updated.deliveryMode,
          stockPolicy: updated.stockPolicy,
        },
      });

      return updated;
    });
  }

  public softDeleteProduct(actor: ActorContext, productId: number): ProductRecord {
    this.assertAdmin(actor);
    const existing = this.catalogRepo.findProductById(productId);
    if (!existing || existing.deletedAt !== null) {
      throw new NotFoundError(
        `Product ${productId} not found`,
        `Produk ID **${productId}** tidak ditemukan atau sudah dihapus sebelumnya.`,
      );
    }

    return withTransaction(this.db, () => {
      const deleted = this.catalogRepo.softDeleteProduct(productId);
      if (!deleted) {
        throw new NotFoundError(
          `Product ${productId} not found`,
          `Produk ID **${productId}** tidak ditemukan.`,
        );
      }

      this.auditService.record({
        actorId: actor.userId,
        action: 'PRODUCT_SOFT_DELETED',
        entityType: 'product',
        entityId: String(deleted.id),
        metadata: { name: deleted.name, deletedAt: deleted.deletedAt },
      });

      return deleted;
    });
  }

  public createVariant(
    actor: ActorContext,
    input: { productId: number; name: string; priceOverride?: number | null },
  ): ProductVariantRecord {
    this.assertAdmin(actor);
    const product = this.catalogRepo.findProductById(input.productId);
    if (!product || product.deletedAt !== null) {
      throw new NotFoundError(
        `Product ${input.productId} not found`,
        `Produk ID **${input.productId}** tidak ditemukan.`,
      );
    }

    const name = validateNonEmptyText(input.name, 'Nama Varian', 60);
    const priceOverride =
      input.priceOverride !== undefined && input.priceOverride !== null
        ? validateIdrPrice(input.priceOverride, 'Harga Varian')
        : null;

    const existingVariants = this.catalogRepo.listVariantsByProductId(product.id);
    if (existingVariants.some((v) => v.name.toLowerCase() === name.toLowerCase())) {
      throw new ValidationError(
        `Duplicate variant ${name} on product ${product.id}`,
        `Varian **${name}** sudah ada pada produk **${product.name}**.`,
      );
    }

    return withTransaction(this.db, () => {
      const created = this.catalogRepo.createVariant({
        productId: product.id,
        name,
        priceOverride,
      });

      this.auditService.record({
        actorId: actor.userId,
        action: 'PRODUCT_VARIANT_CREATED',
        entityType: 'product_variant',
        entityId: String(created.id),
        metadata: {
          productId: product.id,
          name: created.name,
          priceOverride: created.priceOverride,
        },
      });

      return created;
    });
  }

  public toggleVariant(
    actor: ActorContext,
    variantId: number,
    active: boolean,
  ): ProductVariantRecord {
    this.assertAdmin(actor);
    const existing = this.catalogRepo.findVariantById(variantId);
    if (!existing) {
      throw new NotFoundError(
        `Variant ${variantId} not found`,
        `Varian ID **${variantId}** tidak ditemukan.`,
      );
    }

    return withTransaction(this.db, () => {
      const updated = this.catalogRepo.updateVariant(variantId, { active });
      if (!updated) {
        throw new NotFoundError(
          `Variant ${variantId} not found`,
          `Varian ID **${variantId}** tidak ditemukan.`,
        );
      }

      this.auditService.record({
        actorId: actor.userId,
        action: 'PRODUCT_VARIANT_UPDATED',
        entityType: 'product_variant',
        entityId: String(updated.id),
        metadata: { productId: updated.productId, active: updated.active },
      });

      return updated;
    });
  }

  public listAllProductsForAdmin(actor: ActorContext): ProductAvailabilityView[] {
    this.assertAdmin(actor);
    const categories = this.catalogRepo.listCategories();
    const categoryNameById = new Map(categories.map((cat) => [cat.id, cat.name]));
    const products = this.catalogRepo.listProducts({ includeDeleted: false });
    const nowUtc = new Date().toISOString();

    return products.map((product) =>
      this.buildProductAvailabilityView(
        product,
        categoryNameById.get(product.categoryId) ?? 'Tanpa Kategori',
        nowUtc,
      ),
    );
  }

  public getActiveCatalog(actor: ActorContext): ActiveCatalogView {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const settings = this.settingsRepo.findByGuildId(actor.guildId as string);
    const categories = this.catalogRepo.listCategories({ activeOnly: true });
    const categoryNameById = new Map(categories.map((cat) => [cat.id, cat.name]));
    const products = this.catalogRepo.listProducts({ activeOnly: true, includeDeleted: false });
    const nowUtc = new Date().toISOString();

    const productsByCategory = new Map<number, ProductAvailabilityView[]>();
    for (const category of categories) {
      productsByCategory.set(category.id, []);
    }

    for (const product of products) {
      const list = productsByCategory.get(product.categoryId);
      if (!list) {
        continue;
      }
      list.push(
        this.buildProductAvailabilityView(
          product,
          categoryNameById.get(product.categoryId) ?? 'Kategori',
          nowUtc,
        ),
      );
    }

    return {
      categories,
      productsByCategory,
      brandColorHex: settings?.brandColorHex ?? null,
    };
  }

  public getProductDetail(actor: ActorContext, productId: number): ProductAvailabilityView {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const product = this.catalogRepo.findProductById(productId);
    if (!product || product.deletedAt !== null || !product.active) {
      throw new NotFoundError(
        `Active product ${productId} not found`,
        'Produk yang dipilih tidak ditemukan atau sedang nonaktif. Silakan pilih produk lain dari katalog.',
      );
    }

    const category = this.catalogRepo.findCategoryById(product.categoryId);
    if (!category || !category.active) {
      throw new NotFoundError(
        `Category for product ${productId} is inactive`,
        'Kategori produk ini sedang tidak aktif. Silakan pilih kategori lain di `/shop`.',
      );
    }

    return this.buildProductAvailabilityView(product, category.name, new Date().toISOString());
  }

  public computeEffectiveAvailableStock(
    product: ProductRecord,
    variantId: number | null,
    nowUtc: string,
  ): number | null {
    if (product.stockPolicy === 'UNLIMITED') {
      return null;
    }

    const available = this.catalogRepo.countAvailableInventory(product.id, variantId);
    const reserved = this.catalogRepo.countReservedStockQuantity(product.id, variantId, nowUtc);
    return Math.max(0, available - reserved);
  }

  private buildProductAvailabilityView(
    product: ProductRecord,
    categoryName: string,
    nowUtc: string,
  ): ProductAvailabilityView {
    const activeVariants = this.catalogRepo.listVariantsByProductId(product.id, {
      activeOnly: true,
    });

    const variantViews: VariantAvailabilityView[] = activeVariants.map((variant) => {
      const stock = this.computeEffectiveAvailableStock(product, variant.id, nowUtc);
      return {
        variant,
        effectivePrice: variant.priceOverride ?? product.price,
        availableStock: stock,
        isPurchasable:
          product.active && product.deletedAt === null && (stock === null || stock > 0),
      };
    });

    if (variantViews.length > 0) {
      const totalStock =
        product.stockPolicy === 'UNLIMITED'
          ? null
          : variantViews.reduce((sum, item) => sum + (item.availableStock ?? 0), 0);

      return {
        product,
        categoryName,
        variants: variantViews,
        availableStock: totalStock,
        isPurchasable: variantViews.some((item) => item.isPurchasable),
      };
    }

    const baseStock = this.computeEffectiveAvailableStock(product, null, nowUtc);
    return {
      product,
      categoryName,
      variants: [],
      availableStock: baseStock,
      isPurchasable:
        product.active && product.deletedAt === null && (baseStock === null || baseStock > 0),
    };
  }

  private assertAdmin(actor: ActorContext): void {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const settings = this.settingsRepo.findByGuildId(actor.guildId as string);
    this.permissionService.assertAccess(actor, 'ADMIN', settings);
  }
}
