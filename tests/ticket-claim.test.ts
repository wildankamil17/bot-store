import { afterEach, describe, expect, it } from 'vitest';
import { serializeCommandsForDiscord } from '../src/commands/registry.js';
import { openDatabase } from '../src/database/connection.js';
import { runMigrations } from '../src/database/migrator.js';
import { buildSupportTicketWelcomeEmbed } from '../src/modules/tickets/discord-support-adapter.js';
import { AuditLogRepository } from '../src/repositories/audit-log-repository.js';
import { CatalogRepository } from '../src/repositories/catalog-repository.js';
import { GuildSettingsRepository } from '../src/repositories/guild-settings-repository.js';
import { OrderRepository } from '../src/repositories/order-repository.js';
import { SupportTicketRepository } from '../src/repositories/support-ticket-repository.js';
import { TicketRepository } from '../src/repositories/ticket-repository.js';
import { AuditService } from '../src/services/audit-service.js';
import { PermissionService, type ActorContext } from '../src/services/permission-service.js';
import { SupportTicketService } from '../src/services/support-ticket-service.js';
import { TicketService } from '../src/services/ticket-service.js';
import { buildTicketActionRows } from '../src/ui/components/store-components.js';
import { buildSupportTicketCloseRows } from '../src/ui/components-v2/storefront-panels.js';
import { buildTicketWelcomeEmbed } from '../src/ui/embeds/store-embeds.js';
import { AuthorizationError, ConflictError } from '../src/utils/errors.js';
import { createLogger } from '../src/utils/logger.js';

const GUILD_ID = '1434811118190333974';
const STAFF_ROLE_ID = '800000000000000001';
const ADMIN_ROLE_ID = '800000000000000002';
const BUYER_ID = '111111111111111111';
const STAFF_A = '222222222222222222';
const STAFF_B = '333333333333333333';
const ADMIN_ID = '444444444444444444';

function makeActor(userId: string, roleIds: string[] = []): ActorContext {
  return {
    userId,
    username: `u_${userId.slice(-3)}`,
    guildId: GUILD_ID,
    guildOwnerId: null,
    roleIds,
  };
}

describe('Ticket Claim System (Order & Support)', () => {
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
    settingsRepo.upsert({
      guildId: GUILD_ID,
      shopChannelId: null,
      orderChannelId: null,
      logChannelId: null,
      ticketCategoryId: '999000000000000001',
      staffRoleId: STAFF_ROLE_ID,
      adminRoleId: ADMIN_ROLE_ID,
      ownerRoleId: null,
      paymentExpiryMinutes: 30,
      brandColorHex: null,
    });

    const catalogRepo = new CatalogRepository(db);
    const orderRepo = new OrderRepository(db);
    const ticketRepo = new TicketRepository(db);
    const supportRepo = new SupportTicketRepository(db);
    const auditRepo = new AuditLogRepository(db);
    const logger = createLogger('silent');
    const auditService = new AuditService(auditRepo, logger);
    const permissionService = new PermissionService(GUILD_ID, []);

    const ticketService = new TicketService({
      db,
      orderRepo,
      ticketRepo,
      settingsRepo,
      permissionService,
      auditService,
    });

    const supportTicketService = new SupportTicketService({
      db,
      supportRepo,
      settingsRepo,
      permissionService,
      auditService,
    });

    const category = catalogRepo.createCategory({ name: 'Game', sortOrder: 1 });
    const manualProduct = catalogRepo.createProduct({
      categoryId: category.id,
      name: 'Gift Item Game',
      description: 'Manual product',
      imageUrl: null,
      price: 50_000,
      deliveryMode: 'MANUAL',
      stockPolicy: 'UNLIMITED',
      allowQuantity: true,
    });
    const autoProduct = catalogRepo.createProduct({
      categoryId: category.id,
      name: 'Redfinger 7 Hari',
      description: 'Auto product',
      imageUrl: null,
      price: 35_000,
      deliveryMode: 'AUTO',
      stockPolicy: 'TRACKED',
      allowQuantity: true,
    });

    const expiresAt = new Date(Date.now() + 3600_000).toISOString();

    const manualOrder = orderRepo.create({
      orderCode: 'gig-buyer-1',
      guildId: GUILD_ID,
      customerDiscordId: BUYER_ID,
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
      actorId: BUYER_ID,
    });
    ticketRepo.upsertTicket({
      orderId: manualOrder.id,
      channelId: '700000000000000001',
      status: 'OPEN',
    });

    const autoOrder = orderRepo.create({
      orderCode: 'rf7d-buyer-2',
      guildId: GUILD_ID,
      customerDiscordId: BUYER_ID,
      productId: autoProduct.id,
      variantId: null,
      productSnapshot: autoProduct.name,
      variantSnapshot: null,
      quantity: 1,
      unitPrice: 35_000,
      totalPrice: 35_000,
      deliveryMode: 'AUTO',
      status: 'PENDING_PAYMENT',
      expiresAt,
      actorId: BUYER_ID,
    });
    ticketRepo.upsertTicket({
      orderId: autoOrder.id,
      channelId: '700000000000000002',
      status: 'OPEN',
    });

    const supportTicket = supportRepo.create({
      ticketCode: 'sup-buyer',
      guildId: GUILD_ID,
      customerDiscordId: BUYER_ID,
      channelId: '700000000000000003',
      topic: 'Tanya garansi',
    });

    return {
      ticketService,
      supportTicketService,
      manualOrder,
      autoOrder,
      supportTicket,
    };
  }

  it('registers /ticket command with claim, unclaim, antrean, and rekap subcommands', () => {
    const ticketCmd = serializeCommandsForDiscord().find((c) => c.name === 'ticket');
    expect(ticketCmd).toBeDefined();
    const subNames = (ticketCmd?.options ?? []).map((opt) => opt.name);
    expect(subNames).toEqual(expect.arrayContaining(['claim', 'unclaim', 'antrean', 'rekap']));
  });

  it('enforces claim, anti-steal, admin takeover, and unclaim on MANUAL order tickets', () => {
    const { ticketService, manualOrder } = setupFixture();
    const buyer = makeActor(BUYER_ID);
    const staffA = makeActor(STAFF_A, [STAFF_ROLE_ID]);
    const staffB = makeActor(STAFF_B, [STAFF_ROLE_ID]);
    const admin = makeActor(ADMIN_ID, [ADMIN_ROLE_ID]);

    // Buyer cannot claim
    expect(() => ticketService.claimOrderTicket(buyer, manualOrder.id)).toThrowError(
      AuthorizationError,
    );

    // Staff A claims
    const first = ticketService.claimOrderTicket(staffA, manualOrder.id);
    expect(first.takenOver).toBe(false);
    expect(first.ticket.claimedBy).toBe(STAFF_A);
    expect(first.ticket.claimedAt).not.toBeNull();

    // Staff A cannot claim twice
    expect(() => ticketService.claimOrderTicket(staffA, manualOrder.id)).toThrowError(
      ConflictError,
    );

    // Staff B cannot steal or unclaim Staff A's ticket
    expect(() => ticketService.claimOrderTicket(staffB, manualOrder.id)).toThrowError(
      ConflictError,
    );
    expect(() => ticketService.unclaimOrderTicket(staffB, manualOrder.id)).toThrowError(
      AuthorizationError,
    );

    // Admin can take over
    const takeover = ticketService.claimOrderTicket(admin, manualOrder.id);
    expect(takeover.takenOver).toBe(true);
    expect(takeover.previousClaimedBy).toBe(STAFF_A);
    expect(takeover.ticket.claimedBy).toBe(ADMIN_ID);

    // Admin unclaims
    const unclaimed = ticketService.unclaimOrderTicket(admin, manualOrder.id);
    expect(unclaimed.previousClaimedBy).toBe(ADMIN_ID);
    expect(unclaimed.ticket.claimedBy).toBeNull();

    // Now Staff B can claim
    const reclaimed = ticketService.claimOrderTicket(staffB, manualOrder.id);
    expect(reclaimed.ticket.claimedBy).toBe(STAFF_B);
  });

  it('keeps AUTO order tickets strictly isolated from non-admin STAFF (Partner)', () => {
    const { ticketService, autoOrder } = setupFixture();
    const staffA = makeActor(STAFF_A, [STAFF_ROLE_ID]);
    const admin = makeActor(ADMIN_ID, [ADMIN_ROLE_ID]);

    // Partner blocked from claiming AUTO ticket
    expect(() => ticketService.claimOrderTicket(staffA, autoOrder.id)).toThrowError(
      AuthorizationError,
    );

    // Partner queue hides AUTO tickets
    const staffQueue = ticketService.listOpenOrderTicketQueue(staffA);
    expect(staffQueue.includeAuto).toBe(false);
    expect(staffQueue.items.every((item) => item.deliveryMode === 'MANUAL')).toBe(true);

    // Admin queue sees both AUTO and MANUAL and can claim AUTO
    const adminQueue = ticketService.listOpenOrderTicketQueue(admin);
    expect(adminQueue.includeAuto).toBe(true);
    expect(adminQueue.items.some((item) => item.deliveryMode === 'AUTO')).toBe(true);

    const adminClaim = ticketService.claimOrderTicket(admin, autoOrder.id);
    expect(adminClaim.ticket.claimedBy).toBe(ADMIN_ID);
  });

  it('handles claim, anti-steal, takeover, unclaim, and stats on Support tickets', () => {
    const { supportTicketService, supportTicket } = setupFixture();
    const buyer = makeActor(BUYER_ID);
    const staffA = makeActor(STAFF_A, [STAFF_ROLE_ID]);
    const staffB = makeActor(STAFF_B, [STAFF_ROLE_ID]);
    const admin = makeActor(ADMIN_ID, [ADMIN_ROLE_ID]);

    expect(() => supportTicketService.claimSupportTicket(buyer, supportTicket.id)).toThrowError(
      AuthorizationError,
    );

    const claimed = supportTicketService.claimSupportTicket(staffA, supportTicket.id);
    expect(claimed.ticket.claimedBy).toBe(STAFF_A);

    expect(() => supportTicketService.claimSupportTicket(staffB, supportTicket.id)).toThrowError(
      ConflictError,
    );

    const takeover = supportTicketService.claimSupportTicket(admin, supportTicket.id);
    expect(takeover.takenOver).toBe(true);
    expect(takeover.ticket.claimedBy).toBe(ADMIN_ID);

    const stats = supportTicketService.listSupportTicketClaimStats(admin);
    expect(stats).toHaveLength(1);
    expect(stats[0]?.staffDiscordId).toBe(ADMIN_ID);
    expect(stats[0]?.totalClaimed).toBe(1);

    const unclaimed = supportTicketService.unclaimSupportTicket(admin, supportTicket.id);
    expect(unclaimed.ticket.claimedBy).toBeNull();
  });

  it('renders ticket buttons and welcome embeds cleanly for unclaimed and claimed states', () => {
    const { manualOrder } = setupFixture();

    const unclaimedOrderRows = buildTicketActionRows(manualOrder.id);
    expect(unclaimedOrderRows[0]?.components).toHaveLength(4);

    const claimedOrderRows = buildTicketActionRows(manualOrder.id, {
      claimedByDiscordId: STAFF_A,
    });
    expect(claimedOrderRows[0]?.components).toHaveLength(5);

    const orderEmbedJson = JSON.stringify(
      buildTicketWelcomeEmbed(manualOrder, null, { claimedByDiscordId: STAFF_A }).toJSON(),
    );
    expect(orderEmbedJson).toContain(`<@${STAFF_A}>`);

    const unclaimedSupportRows = buildSupportTicketCloseRows(10);
    expect(unclaimedSupportRows[0]?.components).toHaveLength(2);

    const claimedSupportRows = buildSupportTicketCloseRows(10, { claimedByDiscordId: STAFF_A });
    expect(claimedSupportRows[0]?.components).toHaveLength(3);

    const supportEmbedJson = JSON.stringify(
      buildSupportTicketWelcomeEmbed({
        ticketCode: 'sup-test',
        customerDiscordId: BUYER_ID,
        topic: 'Bantuan',
        brandColorHex: null,
        claimedByDiscordId: STAFF_A,
      }).toJSON(),
    );
    expect(supportEmbedJson).toContain(`<@${STAFF_A}>`);
    expect(supportEmbedJson).not.toContain('—');
  });
});
