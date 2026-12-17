import { afterEach, describe, expect, it } from 'vitest';
import { serializeCommandsForDiscord } from '../src/commands/registry.js';
import { openDatabase } from '../src/database/connection.js';
import { runMigrations } from '../src/database/migrator.js';
import type { VipTierConfig } from '../src/modules/loyalty/vip-tiers.js';
import { AuditLogRepository } from '../src/repositories/audit-log-repository.js';
import { CatalogRepository } from '../src/repositories/catalog-repository.js';
import { DeliveryRepository } from '../src/repositories/delivery-repository.js';
import { GuildSettingsRepository } from '../src/repositories/guild-settings-repository.js';
import { OrderRepository } from '../src/repositories/order-repository.js';
import { ReportRepository } from '../src/repositories/report-repository.js';
import { RestockSubscriptionRepository } from '../src/repositories/restock-subscription-repository.js';
import { VouchRepository } from '../src/repositories/vouch-repository.js';
import { AuditService } from '../src/services/audit-service.js';
import { CustomerProfileService } from '../src/services/customer-profile-service.js';
import { PermissionService, type ActorContext } from '../src/services/permission-service.js';
import {
  buildCustomerOrderDetailCard,
  buildCustomerProfileCard,
  buildCustomerRestockManageCard,
  buildVipProgressBar,
} from '../src/ui/components-v2/customer-profile-panels.js';
import { AuthorizationError } from '../src/utils/errors.js';
import { createLogger } from '../src/utils/logger.js';

const GUILD_ID = '1434811118190333974';
const BUYER_A = '111111111111111111';
const BUYER_B = '222222222222222222';

const VIP_TIERS: VipTierConfig[] = [
  { name: 'Silver', minSpentIdr: 100_000, roleId: '900000000000000001' },
  { name: 'Gold', minSpentIdr: 300_000, roleId: '900000000000000002' },
];

function makeActor(userId: string): ActorContext {
  return {
    userId,
    username: `user_${userId.slice(-3)}`,
    guildId: GUILD_ID,
    guildOwnerId: null,
    roleIds: [],
  };
}

describe('CustomerProfileService & Profile UI', () => {
  const openDbs: Array<ReturnType<typeof openDatabase>> = [];

  afterEach(() => {
    while (openDbs.length > 0) {
      openDbs.pop()?.close();
    }
  });

  function setupFixture() {
    const db = openDatabase(':memory:');
    openDbs.push(db);
    runMigrations(db);

    const settingsRepo = new GuildSettingsRepository(db);
    const catalogRepo = new CatalogRepository(db);
    const orderRepo = new OrderRepository(db);
    const deliveryRepo = new DeliveryRepository(db);
    const reportRepo = new ReportRepository(db);
    const vouchRepo = new VouchRepository(db);
    const restockRepo = new RestockSubscriptionRepository(db);
    const auditRepo = new AuditLogRepository(db);
    const logger = createLogger('silent');
    const auditService = new AuditService(auditRepo, logger);
    const permissionService = new PermissionService(GUILD_ID, []);

    const profileService = new CustomerProfileService({
      orderRepo,
      deliveryRepo,
      reportRepo,
      vouchRepo,
      restockRepo,
      settingsRepo,
      permissionService,
      auditService,
      vipTiers: VIP_TIERS,
    });

    const category = catalogRepo.createCategory({
      name: 'Redfinger',
      sortOrder: 1,
    });
    const autoProduct = catalogRepo.createProduct({
      categoryId: category.id,
      name: 'Redfinger 30 Hari',
      description: 'Kode Redfinger',
      imageUrl: null,
      price: 120_000,
      deliveryMode: 'AUTO',
      stockPolicy: 'TRACKED',
      allowQuantity: true,
    });
    const variant = catalogRepo.createVariant({
      productId: autoProduct.id,
      name: 'KVIP',
      priceOverride: 150_000,
    });
    const manualProduct = catalogRepo.createProduct({
      categoryId: category.id,
      name: 'Robux Visend',
      description: 'Robux manual',
      imageUrl: null,
      price: 50_000,
      deliveryMode: 'MANUAL',
      stockPolicy: 'UNLIMITED',
      allowQuantity: true,
    });

    const expiresAt = new Date(Date.now() + 3600_000).toISOString();

    // Buyer A: 1 completed AUTO (150k), 1 delivered MANUAL (50k), 1 pending (50k)
    const orderAuto = orderRepo.create({
      orderCode: 'rf30d-a-1',
      guildId: GUILD_ID,
      customerDiscordId: BUYER_A,
      productId: autoProduct.id,
      variantId: variant.id,
      productSnapshot: autoProduct.name,
      variantSnapshot: variant.name,
      quantity: 1,
      unitPrice: 150_000,
      totalPrice: 150_000,
      deliveryMode: 'AUTO',
      status: 'COMPLETED',
      expiresAt,
      actorId: BUYER_A,
    });
    deliveryRepo.create({
      orderId: orderAuto.id,
      deliveryMode: 'AUTO',
      deliveredBy: 'SYSTEM',
      inventoryItemId: null,
      deliveryReference: 'RF-REF-001',
      note: 'Auto delivered',
    });

    const orderManual = orderRepo.create({
      orderCode: 'rbx-a-2',
      guildId: GUILD_ID,
      customerDiscordId: BUYER_A,
      productId: manualProduct.id,
      variantId: null,
      productSnapshot: manualProduct.name,
      variantSnapshot: null,
      quantity: 1,
      unitPrice: 50_000,
      totalPrice: 50_000,
      deliveryMode: 'MANUAL',
      status: 'DELIVERED',
      expiresAt,
      actorId: BUYER_A,
    });
    deliveryRepo.create({
      orderId: orderManual.id,
      deliveryMode: 'MANUAL',
      deliveredBy: '333333333333333333',
      inventoryItemId: null,
      deliveryReference: 'GP-9988',
      note: 'Sent',
    });

    const orderPending = orderRepo.create({
      orderCode: 'rbx-a-3',
      guildId: GUILD_ID,
      customerDiscordId: BUYER_A,
      productId: manualProduct.id,
      variantId: null,
      productSnapshot: manualProduct.name,
      variantSnapshot: null,
      quantity: 1,
      unitPrice: 50_000,
      totalPrice: 50_000,
      deliveryMode: 'MANUAL',
      status: 'PENDING_PAYMENT',
      expiresAt,
      actorId: BUYER_A,
    });

    // Buyer B: 1 completed AUTO (400k) -> ranks #1 above Buyer A (#2)
    orderRepo.create({
      orderCode: 'rf30d-b-1',
      guildId: GUILD_ID,
      customerDiscordId: BUYER_B,
      productId: autoProduct.id,
      variantId: variant.id,
      productSnapshot: autoProduct.name,
      variantSnapshot: variant.name,
      quantity: 2,
      unitPrice: 200_000,
      totalPrice: 400_000,
      deliveryMode: 'AUTO',
      status: 'COMPLETED',
      expiresAt,
      actorId: BUYER_B,
    });

    // Vouch for orderAuto
    vouchRepo.create({
      reviewNumber: 1,
      guildId: GUILD_ID,
      orderId: orderAuto.id,
      customerDiscordId: BUYER_A,
      staffDiscordId: null,
      productSnapshot: 'Redfinger 30 Hari (KVIP)',
      amountIdr: 150_000,
      rating: 5,
      comment: 'Super cepat dan amanah!',
    });

    // Active restock subscription for Buyer A
    restockRepo.toggleSubscription({
      guildId: GUILD_ID,
      userDiscordId: BUYER_A,
      productId: autoProduct.id,
      variantId: variant.id,
    });

    return {
      profileService,
      orderAuto,
      orderManual,
      orderPending,
    };
  }

  it('registers /profil in Discord slash commands', () => {
    const names = serializeCommandsForDiscord().map((cmd) => cmd.name);
    expect(names).toContain('profil');
  });

  it('builds VIP progress bar accurately', () => {
    expect(buildVipProgressBar(200_000, 100_000, 300_000)).toEqual({
      bar: '█████░░░░░',
      percent: 50,
    });
    expect(buildVipProgressBar(0, 0, 100_000)).toEqual({
      bar: '░░░░░░░░░░',
      percent: 0,
    });
  });

  it('aggregates buyer stats, VIP tier, vouches, restocks, and rank accurately', () => {
    const { profileService } = setupFixture();
    const profile = profileService.getCustomerProfile(makeActor(BUYER_A));

    expect(profile.stats.totalSpentIdr).toBe(200_000);
    expect(profile.stats.totalOrdersCount).toBe(3);
    expect(profile.stats.paidOrdersCount).toBe(2);
    expect(profile.stats.completedOrdersCount).toBe(2);
    expect(profile.stats.autoDeliverableOrdersCount).toBe(1);
    expect(profile.stats.spenderRank).toBe(2);
    expect(profile.stats.totalSpendersCount).toBe(2);

    expect(profile.vipProgress.currentTier?.name).toBe('Silver');
    expect(profile.vipProgress.nextTier?.name).toBe('Gold');
    expect(profile.vipProgress.remainingToNextIdr).toBe(100_000);

    expect(profile.vouchSummary.vouchCount).toBe(1);
    expect(profile.vouchSummary.averageRating).toBe(5);
    expect(profile.activeRestocks).toHaveLength(1);
    expect(profile.activeRestocks[0]?.productName).toBe('Redfinger 30 Hari');
    expect(profile.activeRestocks[0]?.variantName).toBe('KVIP');

    const card = buildCustomerProfileCard({
      profile,
      displayName: 'Buyer A',
      avatarUrl: null,
    });
    const serialized = JSON.stringify(card.components.map((c) => c.toJSON()));
    expect(serialized).toContain('PROFIL PEMBELI');
    expect(serialized).toContain('Silver');
    expect(serialized).toContain('Gold');
    expect(serialized).not.toContain('—');
  });

  it('enforces strict owner-only access on owned order detail and computes recovery capabilities', () => {
    const { profileService, orderAuto, orderManual, orderPending } = setupFixture();

    // Buyer B cannot inspect Buyer A's order
    expect(() => profileService.getOwnedOrderDetail(makeActor(BUYER_B), orderAuto.id)).toThrowError(
      AuthorizationError,
    );

    // Completed AUTO order with vouch
    const autoView = profileService.getOwnedOrderDetail(makeActor(BUYER_A), orderAuto.id);
    expect(autoView.canRecoverAutoCode).toBe(true);
    expect(autoView.canViewReceipt).toBe(true);
    expect(autoView.canConfirmReceived).toBe(false);
    expect(autoView.canVouch).toBe(false); // already vouched
    expect(autoView.canClaimWarranty).toBe(true);

    // Delivered MANUAL order without vouch
    const manualView = profileService.getOwnedOrderDetail(makeActor(BUYER_A), orderManual.id);
    expect(manualView.canRecoverAutoCode).toBe(false);
    expect(manualView.canViewReceipt).toBe(true);
    expect(manualView.canConfirmReceived).toBe(true);
    expect(manualView.canVouch).toBe(true);
    expect(manualView.deliveryReference).toBe('GP-9988');

    // Pending order cannot recover code or receipt
    const pendingView = profileService.getOwnedOrderDetail(makeActor(BUYER_A), orderPending.id);
    expect(pendingView.canRecoverAutoCode).toBe(false);
    expect(pendingView.canViewReceipt).toBe(false);
    expect(pendingView.canClaimWarranty).toBe(false);

    const detailCard = buildCustomerOrderDetailCard({ view: autoView });
    const serialized = JSON.stringify(detailCard.components.map((c) => c.toJSON()));
    expect(serialized).toContain('Kirim Ulang Kode ke DM');
    expect(serialized).toContain('Lihat Kode (Privat)');
    expect(serialized).not.toContain('—');
  });

  it('allows owner to cancel their own active restock subscription and blocks others', () => {
    const { profileService } = setupFixture();
    const before = profileService.getCustomerProfile(makeActor(BUYER_A));
    const subId = before.activeRestocks[0]?.id;
    expect(subId).toBeDefined();

    // Buyer B cannot cancel Buyer A's subscription
    expect(profileService.cancelRestockSubscription(makeActor(BUYER_B), subId!)).toBe(false);

    // Buyer A can cancel
    expect(profileService.cancelRestockSubscription(makeActor(BUYER_A), subId!)).toBe(true);

    const after = profileService.getCustomerProfile(makeActor(BUYER_A));
    expect(after.activeRestocks).toHaveLength(0);

    const manageCard = buildCustomerRestockManageCard({
      profile: after,
      noticeText: 'Berhasil dibatalkan.',
    });
    const serialized = JSON.stringify(manageCard.components.map((c) => c.toJSON()));
    expect(serialized).toContain('Berhasil dibatalkan.');
    expect(serialized).not.toContain('—');
  });
});
