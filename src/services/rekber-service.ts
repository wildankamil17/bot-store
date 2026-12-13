import type { GuildSettingsRepository } from '../repositories/guild-settings-repository.js';
import type {
  RekberFeePayer,
  RekberRepository,
  RekberTicketRecord,
} from '../repositories/rekber-repository.js';
import {
  AuthorizationError,
  ConflictError,
  NotFoundError,
  ValidationError,
} from '../utils/errors.js';
import { formatIdr } from '../utils/format.js';
import type { AuditService } from './audit-service.js';
import type { ActorContext, PermissionService } from './permission-service.js';

export interface RekberFeeTier {
  maxAmountIdr: number;
  feeIdr: number;
}

const DEFAULT_FEE_TIERS: readonly RekberFeeTier[] = [
  { maxAmountIdr: 50_000, feeIdr: 3_000 },
  { maxAmountIdr: 100_000, feeIdr: 5_000 },
  { maxAmountIdr: 500_000, feeIdr: 10_000 },
  { maxAmountIdr: 1_000_000, feeIdr: 15_000 },
];

export function parseRekberFeeTiers(raw: string | null | undefined): RekberFeeTier[] {
  if (!raw || raw.trim() === '') {
    return [...DEFAULT_FEE_TIERS];
  }
  const parsed: RekberFeeTier[] = [];
  for (const part of raw.split(',')) {
    const [maxStr = '', feeStr = ''] = part.split(':').map((v) => v?.trim() ?? '');
    const maxAmountIdr = Number.parseInt(maxStr, 10);
    const feeIdr = Number.parseInt(feeStr, 10);
    if (
      Number.isSafeInteger(maxAmountIdr) &&
      maxAmountIdr > 0 &&
      Number.isSafeInteger(feeIdr) &&
      feeIdr >= 0
    ) {
      parsed.push({ maxAmountIdr, feeIdr });
    }
  }
  if (parsed.length === 0) {
    return [...DEFAULT_FEE_TIERS];
  }
  return parsed.sort((a, b) => a.maxAmountIdr - b.maxAmountIdr);
}

export function calculateRekberFee(
  amountIdr: number,
  tiers: readonly RekberFeeTier[] = DEFAULT_FEE_TIERS,
): number {
  const safeAmount = Math.max(0, Math.trunc(amountIdr));
  for (const tier of tiers) {
    if (safeAmount <= tier.maxAmountIdr) {
      return tier.feeIdr;
    }
  }
  // Above highest tier: 2% rounded up to nearest Rp1.000
  const twoPercent = Math.ceil((safeAmount * 0.02) / 1000) * 1000;
  const highestTierFee = tiers[tiers.length - 1]?.feeIdr ?? 15_000;
  return Math.max(highestTierFee, twoPercent);
}

export function computeRekberTotals(
  amountIdr: number,
  feeIdr: number,
  feePayer: RekberFeePayer,
): {
  buyerTransfersIdr: number;
  sellerReceivesIdr: number;
  buyerFeeIdr: number;
  sellerFeeIdr: number;
} {
  if (feePayer === 'BUYER') {
    return {
      buyerTransfersIdr: amountIdr + feeIdr,
      sellerReceivesIdr: amountIdr,
      buyerFeeIdr: feeIdr,
      sellerFeeIdr: 0,
    };
  }
  if (feePayer === 'SELLER') {
    return {
      buyerTransfersIdr: amountIdr,
      sellerReceivesIdr: Math.max(0, amountIdr - feeIdr),
      buyerFeeIdr: 0,
      sellerFeeIdr: feeIdr,
    };
  }
  const buyerFeeIdr = Math.ceil(feeIdr / 2);
  const sellerFeeIdr = Math.floor(feeIdr / 2);
  return {
    buyerTransfersIdr: amountIdr + buyerFeeIdr,
    sellerReceivesIdr: Math.max(0, amountIdr - sellerFeeIdr),
    buyerFeeIdr,
    sellerFeeIdr,
  };
}

function slugPart(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '')
    .slice(0, 12);
}

export class RekberService {
  private readonly rekberRepo: RekberRepository;
  private readonly settingsRepo: GuildSettingsRepository;
  private readonly permissionService: PermissionService;
  private readonly auditService: AuditService;
  private readonly feeTiers: readonly RekberFeeTier[];

  public constructor(params: {
    rekberRepo: RekberRepository;
    settingsRepo: GuildSettingsRepository;
    permissionService: PermissionService;
    auditService: AuditService;
    feeTiers?: readonly RekberFeeTier[];
  }) {
    this.rekberRepo = params.rekberRepo;
    this.settingsRepo = params.settingsRepo;
    this.permissionService = params.permissionService;
    this.auditService = params.auditService;
    this.feeTiers =
      params.feeTiers && params.feeTiers.length > 0 ? params.feeTiers : DEFAULT_FEE_TIERS;
  }

  public getFeeTiers(): readonly RekberFeeTier[] {
    return this.feeTiers;
  }

  public calculateFee(amountIdr: number): number {
    return calculateRekberFee(amountIdr, this.feeTiers);
  }

  public assertAdmin(actor: ActorContext): void {
    const settings = actor.guildId ? this.settingsRepo.findByGuildId(actor.guildId) : null;
    this.permissionService.assertAccess(actor, 'ADMIN', settings);
  }

  public assertStaff(actor: ActorContext): void {
    const settings = actor.guildId ? this.settingsRepo.findByGuildId(actor.guildId) : null;
    this.permissionService.assertAccess(actor, 'STAFF', settings);
  }

  public listRecent(actor: ActorContext, limit = 15): RekberTicketRecord[] {
    this.assertStaff(actor);
    return this.rekberRepo.listRecent(actor.guildId as string, limit);
  }

  public findById(id: number): RekberTicketRecord | null {
    return this.rekberRepo.findById(id);
  }

  public createTicket(
    actor: ActorContext,
    input: {
      buyerDiscordId: string;
      sellerDiscordId: string;
      buyerUsername?: string;
      sellerUsername?: string;
      itemSummary: string;
      amountIdr: number;
      feePayer: RekberFeePayer;
    },
  ): RekberTicketRecord {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const guildId = actor.guildId as string;

    if (input.buyerDiscordId === input.sellerDiscordId) {
      throw new ValidationError(
        'Buyer and seller cannot be the same Discord user',
        'Pembeli dan penjual tidak boleh akun Discord yang sama.',
      );
    }

    const itemSummary = input.itemSummary.trim();
    if (itemSummary.length < 3 || itemSummary.length > 200) {
      throw new ValidationError(
        'Invalid rekber item summary length',
        'Deskripsi barang/jasa wajib diisi antara **3** sampai **200** karakter.',
      );
    }

    if (
      !Number.isSafeInteger(input.amountIdr) ||
      input.amountIdr < 1_000 ||
      input.amountIdr > 100_000_000
    ) {
      throw new ValidationError(
        `Invalid rekber amount: ${input.amountIdr}`,
        'Nominal transaksi harus antara **Rp1.000** sampai **Rp100.000.000**.',
      );
    }

    const openCount = this.rekberRepo.countOpenForUser(guildId, actor.userId);
    if (openCount >= 3) {
      throw new ConflictError(
        `User ${actor.userId} already has ${openCount} open rekber tickets`,
        'Kamu masih memiliki **3 tiket rekber aktif**. Selesaikan atau tutup salah satu dulu sebelum membuka yang baru.',
      );
    }

    const feeIdr = calculateRekberFee(input.amountIdr, this.feeTiers);
    const buyerSlug = slugPart(input.buyerUsername ?? input.buyerDiscordId.slice(-4)) || 'buyer';
    const sellerSlug =
      slugPart(input.sellerUsername ?? input.sellerDiscordId.slice(-4)) || 'seller';
    const baseCode = `rk-${buyerSlug}-${sellerSlug}`.slice(0, 32);

    let rekberCode = baseCode;
    let suffix = 2;
    while (this.rekberRepo.findByCode(rekberCode)) {
      rekberCode = `${baseCode.slice(0, 28)}-${suffix}`;
      suffix += 1;
    }

    const created = this.rekberRepo.create({
      rekberCode,
      guildId,
      creatorDiscordId: actor.userId,
      buyerDiscordId: input.buyerDiscordId,
      sellerDiscordId: input.sellerDiscordId,
      itemSummary,
      amountIdr: input.amountIdr,
      feeIdr,
      feePayer: input.feePayer,
    });

    this.auditService.record({
      actorId: actor.userId,
      action: 'REKBER_CREATED',
      entityType: 'rekber_ticket',
      entityId: String(created.id),
      metadata: {
        rekberCode: created.rekberCode,
        buyerDiscordId: created.buyerDiscordId,
        sellerDiscordId: created.sellerDiscordId,
        amountIdr: created.amountIdr,
        feeIdr: created.feeIdr,
        feePayer: created.feePayer,
      },
    });

    return created;
  }

  public setChannelInfo(
    rekberId: number,
    ticketChannelId: string,
    panelMessageId: string | null,
  ): RekberTicketRecord {
    const updated = this.rekberRepo.setChannelInfo(rekberId, ticketChannelId, panelMessageId);
    if (!updated) {
      throw new NotFoundError(`Rekber ${rekberId} not found`, 'Tiket rekber tidak ditemukan.');
    }
    return updated;
  }

  public claimMiddleman(actor: ActorContext, rekberId: number): RekberTicketRecord {
    this.assertStaff(actor);
    const existing = this.requireActiveTicket(rekberId);
    const updated = this.rekberRepo.claimMiddleman(existing.id, actor.userId);
    if (!updated) {
      throw new NotFoundError(`Rekber ${rekberId} not found`, 'Tiket rekber tidak ditemukan.');
    }

    this.auditService.record({
      actorId: actor.userId,
      action: 'REKBER_CLAIMED',
      entityType: 'rekber_ticket',
      entityId: String(updated.id),
      metadata: { rekberCode: updated.rekberCode, middlemanDiscordId: actor.userId },
    });

    return updated;
  }

  public markFundsHeld(actor: ActorContext, rekberId: number): RekberTicketRecord {
    this.assertStaff(actor);
    const existing = this.requireActiveTicket(rekberId);
    if (existing.status === 'FUNDS_HELD') {
      throw new ConflictError(
        `Rekber ${rekberId} already FUNDS_HELD`,
        'Status dana pada tiket rekber ini sudah ditandai **Dana Dipegang Middleman**.',
      );
    }

    const updated = this.rekberRepo.markFundsHeld(existing.id, actor.userId);
    if (!updated) {
      throw new NotFoundError(`Rekber ${rekberId} not found`, 'Tiket rekber tidak ditemukan.');
    }

    this.auditService.record({
      actorId: actor.userId,
      action: 'REKBER_FUNDS_HELD',
      entityType: 'rekber_ticket',
      entityId: String(updated.id),
      metadata: {
        rekberCode: updated.rekberCode,
        amountIdr: updated.amountIdr,
        feeIdr: updated.feeIdr,
      },
    });

    return updated;
  }

  public confirmParty(
    actor: ActorContext,
    rekberId: number,
    party: 'BUYER' | 'SELLER',
  ): RekberTicketRecord {
    this.permissionService.assertAllowedGuild(actor.guildId);
    const existing = this.requireActiveTicket(rekberId);

    const expectedUserId = party === 'BUYER' ? existing.buyerDiscordId : existing.sellerDiscordId;
    if (actor.userId !== expectedUserId) {
      const roleLabel = party === 'BUYER' ? 'Pembeli' : 'Penjual';
      throw new AuthorizationError(
        `User ${actor.userId} cannot confirm as ${party} on rekber ${rekberId}`,
        `Tombol ini hanya bisa diklik oleh **${roleLabel}** (<@${expectedUserId}>).`,
      );
    }

    if (existing.status !== 'FUNDS_HELD') {
      throw new ConflictError(
        `Rekber ${rekberId} status is ${existing.status}, not FUNDS_HELD`,
        'Tunggu **Middleman** menandai **Dana Sudah Masuk** terlebih dahulu sebelum menekan konfirmasi.',
      );
    }

    if (
      (party === 'BUYER' && existing.buyerConfirmed) ||
      (party === 'SELLER' && existing.sellerConfirmed)
    ) {
      throw new ConflictError(
        `${party} already confirmed rekber ${rekberId}`,
        'Kamu sudah menekan konfirmasi pada transaksi rekber ini.',
      );
    }

    const updated = this.rekberRepo.setPartyConfirmation(existing.id, party);
    if (!updated) {
      throw new NotFoundError(`Rekber ${rekberId} not found`, 'Tiket rekber tidak ditemukan.');
    }

    this.auditService.record({
      actorId: actor.userId,
      action: party === 'BUYER' ? 'REKBER_BUYER_CONFIRMED' : 'REKBER_SELLER_CONFIRMED',
      entityType: 'rekber_ticket',
      entityId: String(updated.id),
      metadata: { rekberCode: updated.rekberCode },
    });

    return updated;
  }

  public completeRekber(actor: ActorContext, rekberId: number): RekberTicketRecord {
    this.assertStaff(actor);
    const existing = this.requireActiveTicket(rekberId);

    if (existing.status !== 'FUNDS_HELD') {
      throw new ConflictError(
        `Cannot complete rekber ${rekberId} in status ${existing.status}`,
        'Tandai **Dana Sudah Masuk** dulu sebelum menyelesaikan rekber.',
      );
    }

    if (!existing.buyerConfirmed || !existing.sellerConfirmed) {
      const missing: string[] = [];
      if (!existing.buyerConfirmed) missing.push(`Pembeli (<@${existing.buyerDiscordId}>)`);
      if (!existing.sellerConfirmed) missing.push(`Penjual (<@${existing.sellerDiscordId}>)`);
      throw new ConflictError(
        `Rekber ${rekberId} missing confirmations`,
        `Belum bisa diselesaikan karena masih menunggu konfirmasi dari: **${missing.join(' & ')}**.`,
      );
    }

    const updated = this.rekberRepo.markClosed(
      existing.id,
      'COMPLETED',
      `Diselesaikan oleh Middleman (${formatIdr(existing.amountIdr)})`,
    );
    if (!updated) {
      throw new NotFoundError(`Rekber ${rekberId} not found`, 'Tiket rekber tidak ditemukan.');
    }

    this.auditService.record({
      actorId: actor.userId,
      action: 'REKBER_COMPLETED',
      entityType: 'rekber_ticket',
      entityId: String(updated.id),
      metadata: {
        rekberCode: updated.rekberCode,
        amountIdr: updated.amountIdr,
        feeIdr: updated.feeIdr,
      },
    });

    return updated;
  }

  public cancelRekber(actor: ActorContext, rekberId: number, reason?: string): RekberTicketRecord {
    this.assertStaff(actor);
    const existing = this.requireActiveTicket(rekberId);
    const cleanReason = reason?.trim() || 'Dibatalkan oleh Staff / Middleman';

    const updated = this.rekberRepo.markClosed(existing.id, 'CANCELLED', cleanReason);
    if (!updated) {
      throw new NotFoundError(`Rekber ${rekberId} not found`, 'Tiket rekber tidak ditemukan.');
    }

    this.auditService.record({
      actorId: actor.userId,
      action: 'REKBER_CANCELLED',
      entityType: 'rekber_ticket',
      entityId: String(updated.id),
      metadata: { rekberCode: updated.rekberCode, reason: cleanReason },
    });

    return updated;
  }

  private requireActiveTicket(rekberId: number): RekberTicketRecord {
    const existing = this.rekberRepo.findById(rekberId);
    if (!existing) {
      throw new NotFoundError(`Rekber ${rekberId} not found`, 'Tiket rekber tidak ditemukan.');
    }
    if (existing.status === 'COMPLETED' || existing.status === 'CANCELLED') {
      throw new ConflictError(
        `Rekber ${rekberId} is already ${existing.status}`,
        `Transaksi rekber \`${existing.rekberCode}\` sudah berstatus **${existing.status === 'COMPLETED' ? 'SELESAI' : 'DIBATALKAN'}**.`,
      );
    }
    return existing;
  }
}
