import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import type { Client } from 'discord.js';
import type { Logger } from 'pino';
import { backupDatabase } from '../../database/connection.js';
import type { CatalogRepository } from '../../repositories/catalog-repository.js';
import type { GuildSettingsRepository } from '../../repositories/guild-settings-repository.js';
import type { InventoryRepository } from '../../repositories/inventory-repository.js';
import type { OrderRepository } from '../../repositories/order-repository.js';
import type { PaymentRepository } from '../../repositories/payment-repository.js';
import type { ReportRepository } from '../../repositories/report-repository.js';
import type { AuditService } from '../../services/audit-service.js';
import type { CatalogService } from '../../services/catalog-service.js';
import type { InventoryService } from '../../services/inventory-service.js';
import type { PaymentService } from '../../services/payment-service.js';
import type { ActorContext } from '../../services/permission-service.js';
import type { ReportService } from '../../services/report-service.js';
import type { RobloxPayoutService } from '../../services/roblox-payout-service.js';
import type { VouchService } from '../../services/vouch-service.js';
import { AppError } from '../../utils/errors.js';
import { syncCustomerVipTier, type VipTierConfig } from '../loyalty/vip-tiers.js';
import type { DeliveryMode, OrderStatus } from '../orders/order-state-machine.js';
import type { SalesFeedConfig } from '../orders/receipt-and-feed.js';
import type { StorefrontPanelRefresher } from '../panels/panel-refresher.js';
import {
  notifyPaymentApprovedOutcome,
  notifyPaymentRejected,
} from '../payments/channel-notifier.js';

const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = path.join(MODULE_DIR, 'public');
const LOGO_FILE_PATH = path.resolve(process.cwd(), 'assets', 'static.png');

const MAX_BODY_BYTES = 1_048_576; // 1 MB max for batch stock code upload
const WIB_OFFSET_MS = 7 * 60 * 60 * 1000;

export interface DashboardServerOptions {
  db: DatabaseSync;
  client: Client;
  logger: Logger;
  guildId: string;
  botOwnerIds: readonly string[];
  port: number;
  enabled: boolean;
  authToken?: string | null;
  backupDir: string;
  startedAtMs: number;
  payoutCheckChannelId: string | null;
  welcomeChannelId: string | null;
  paymentProofLogChannelId: string | null;
  vipTiers: readonly VipTierConfig[];
  vipReplaceLowerRoles: boolean;
  salesFeed: SalesFeedConfig;
  settingsRepo: GuildSettingsRepository;
  catalogRepo: CatalogRepository;
  inventoryRepo: InventoryRepository;
  orderRepo: OrderRepository;
  paymentRepo: PaymentRepository;
  reportRepo: ReportRepository;
  catalogService: CatalogService;
  paymentService: PaymentService;
  inventoryService: InventoryService;
  reportService: ReportService;
  vouchService: VouchService;
  robloxPayoutService: RobloxPayoutService;
  auditService: AuditService;
  panelRefresher: StorefrontPanelRefresher;
}

interface DailyRevenuePoint {
  dateKey: string;
  label: string;
  revenueIdr: number;
  paidCount: number;
}

const PAID_STATUSES: ReadonlySet<string> = new Set([
  'PAID',
  'PAID_NEEDS_STOCK',
  'PROCESSING',
  'DELIVERED',
  'COMPLETED',
]);

function getWibDateKey(date: Date): string {
  const wib = new Date(date.getTime() + WIB_OFFSET_MS);
  const year = wib.getUTCFullYear();
  const month = String(wib.getUTCMonth() + 1).padStart(2, '0');
  const day = String(wib.getUTCDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function getWibShortLabel(date: Date): string {
  const wib = new Date(date.getTime() + WIB_OFFSET_MS);
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'Mei',
    'Jun',
    'Jul',
    'Agu',
    'Sep',
    'Okt',
    'Nov',
    'Des',
  ];
  const day = String(wib.getUTCDate()).padStart(2, '0');
  const month = months[wib.getUTCMonth()] ?? '';
  return `${day} ${month}`;
}

function resolveRangeSinceUtc(range: string | null): string | undefined {
  const now = new Date();
  if (range === 'today') {
    const wib = new Date(now.getTime() + WIB_OFFSET_MS);
    const startOfWibDayUtc =
      Date.UTC(wib.getUTCFullYear(), wib.getUTCMonth(), wib.getUTCDate(), 0, 0, 0) - WIB_OFFSET_MS;
    return new Date(startOfWibDayUtc).toISOString();
  }
  if (range === '7d') {
    return new Date(now.getTime() - 7 * 86_400_000).toISOString();
  }
  if (range === '30d') {
    return new Date(now.getTime() - 30 * 86_400_000).toISOString();
  }
  return undefined;
}

function escapeCsvCell(value: unknown): string {
  const str = value === null || value === undefined ? '' : String(value);
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;

    req.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        reject(new Error('PAYLOAD_TOO_LARGE'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });

    req.on('end', () => {
      if (chunks.length === 0) {
        resolve({});
        return;
      }
      try {
        const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          resolve(parsed as Record<string, unknown>);
        } else {
          reject(new Error('INVALID_JSON'));
        }
      } catch {
        reject(new Error('INVALID_JSON'));
      }
    });

    req.on('error', reject);
  });
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  });
  res.end(json);
}

function sendStaticFile(res: ServerResponse, filePath: string, contentType: string): void {
  if (!existsSync(filePath)) {
    sendJson(res, 404, { error: 'Asset not found' });
    return;
  }
  const content = readFileSync(filePath);
  res.writeHead(200, {
    'content-type': contentType,
    'cache-control': contentType.startsWith('image/') ? 'public, max-age=3600' : 'no-cache',
    'x-content-type-options': 'nosniff',
  });
  res.end(content);
}

export class LocalDashboardServer {
  private readonly opts: DashboardServerOptions;
  private server: Server | null = null;
  private actualPort: number;

  public constructor(opts: DashboardServerOptions) {
    this.opts = opts;
    this.actualPort = opts.port;
  }

  public get url(): string {
    return `http://127.0.0.1:${this.actualPort}`;
  }

  public async start(): Promise<void> {
    if (!this.opts.enabled || this.server) {
      return;
    }

    const server = createServer((req, res) => {
      void this.handleRequest(req, res).catch((error: unknown) => {
        this.opts.logger.error({ err: error, url: req.url }, 'Unhandled dashboard HTTP error');
        if (!res.headersSent) {
          sendJson(res, 500, { error: 'Terjadi kesalahan internal pada server dashboard.' });
        }
      });
    });

    await new Promise<void>((resolve, reject) => {
      server.once('error', (error: NodeJS.ErrnoException) => {
        if (error.code === 'EADDRINUSE') {
          this.opts.logger.warn(
            { port: this.opts.port },
            'Dashboard port is already in use; skipping local dashboard startup',
          );
          resolve();
          return;
        }
        reject(error);
      });

      server.listen(this.opts.port, '127.0.0.1', () => {
        const address = server.address();
        if (address && typeof address === 'object') {
          this.actualPort = address.port;
        }
        this.server = server;
        this.opts.logger.info(
          { url: this.url, authRequired: Boolean(this.opts.authToken) },
          'TOKO ACIL local admin dashboard is listening',
        );
        resolve();
      });
    });
  }

  public async stop(): Promise<void> {
    if (!this.server) {
      return;
    }
    const srv = this.server;
    this.server = null;
    await new Promise<void>((resolve) => {
      srv.close(() => resolve());
    });
  }

  private buildDashboardActor(): ActorContext {
    const ownerId = this.opts.botOwnerIds[0] ?? 'DASHBOARD_LOCAL_OWNER';
    return {
      userId: ownerId,
      username: 'dashboard-admin',
      guildId: this.opts.guildId,
      guildOwnerId: ownerId,
      roleIds: [],
    };
  }

  private isAuthorized(req: IncomingMessage): boolean {
    const token = this.opts.authToken?.trim();
    if (!token) {
      return true;
    }
    const headerToken = req.headers['x-dashboard-token'];
    if (typeof headerToken === 'string' && headerToken === token) {
      return true;
    }
    const authHeader = req.headers.authorization;
    if (typeof authHeader === 'string' && authHeader === `Bearer ${token}`) {
      return true;
    }
    return false;
  }

  private async handleRequest(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const method = (req.method ?? 'GET').toUpperCase();
    const parsedUrl = new URL(req.url ?? '/', `http://127.0.0.1:${this.actualPort}`);
    const pathname = parsedUrl.pathname;

    // Static assets (never require token so login page can render)
    if (method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      sendStaticFile(res, path.join(PUBLIC_DIR, 'index.html'), 'text/html; charset=utf-8');
      return;
    }
    if (method === 'GET' && pathname === '/styles.css') {
      sendStaticFile(res, path.join(PUBLIC_DIR, 'styles.css'), 'text/css; charset=utf-8');
      return;
    }
    if (method === 'GET' && pathname === '/app.js') {
      sendStaticFile(res, path.join(PUBLIC_DIR, 'app.js'), 'application/javascript; charset=utf-8');
      return;
    }
    if (method === 'GET' && pathname === '/assets/logo.png') {
      sendStaticFile(res, LOGO_FILE_PATH, 'image/png');
      return;
    }

    if (method === 'GET' && pathname === '/api/auth/status') {
      sendJson(res, 200, {
        authRequired: Boolean(this.opts.authToken),
        authorized: this.isAuthorized(req),
      });
      return;
    }

    if (pathname.startsWith('/api/')) {
      if (!this.isAuthorized(req)) {
        sendJson(res, 401, { error: 'Token akses dashboard tidak valid atau belum dimasukkan.' });
        return;
      }

      try {
        await this.routeApi(method, pathname, parsedUrl, req, res);
      } catch (error) {
        if (error instanceof AppError) {
          const status = error.code === 'NOT_FOUND' ? 404 : error.code === 'FORBIDDEN' ? 403 : 400;
          sendJson(res, status, { error: error.userMessage.replace(/\*\*/g, '') });
          return;
        }
        if (error instanceof Error && error.message === 'PAYLOAD_TOO_LARGE') {
          sendJson(res, 413, { error: 'Ukuran data terlalu besar (maksimal 1 MB).' });
          return;
        }
        if (error instanceof Error && error.message === 'INVALID_JSON') {
          sendJson(res, 400, { error: 'Format body JSON tidak valid.' });
          return;
        }
        throw error;
      }
      return;
    }

    sendJson(res, 404, { error: 'Halaman tidak ditemukan.' });
  }

  private async routeApi(
    method: string,
    pathname: string,
    parsedUrl: URL,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    if (method === 'GET' && pathname === '/api/overview') {
      this.handleGetOverview(parsedUrl, res);
      return;
    }
    if (method === 'GET' && pathname === '/api/orders/export.csv') {
      this.handleExportOrdersCsv(parsedUrl, res);
      return;
    }
    if (method === 'GET' && pathname === '/api/orders') {
      this.handleListOrders(parsedUrl, res);
      return;
    }
    const orderDetailMatch = /^\/api\/orders\/(\d+)$/.exec(pathname);
    if (method === 'GET' && orderDetailMatch?.[1]) {
      this.handleGetOrderDetail(Number.parseInt(orderDetailMatch[1], 10), res);
      return;
    }
    if (method === 'POST' && pathname === '/api/store/status') {
      await this.handleToggleStoreStatus(req, res);
      return;
    }
    if (method === 'GET' && pathname === '/api/payments/pending') {
      this.handleListPendingPayments(res);
      return;
    }
    const proofProxyMatch = /^\/api\/payments\/proof-proxy\/(\d+)$/.exec(pathname);
    if (method === 'GET' && proofProxyMatch?.[1]) {
      await this.handleProxyPaymentProof(Number.parseInt(proofProxyMatch[1], 10), res);
      return;
    }
    const approveMatch = /^\/api\/payments\/(\d+)\/approve$/.exec(pathname);
    if (method === 'POST' && approveMatch?.[1]) {
      await this.handleApprovePayment(Number.parseInt(approveMatch[1], 10), res);
      return;
    }
    const rejectMatch = /^\/api\/payments\/(\d+)\/reject$/.exec(pathname);
    if (method === 'POST' && rejectMatch?.[1]) {
      await this.handleRejectPayment(Number.parseInt(rejectMatch[1], 10), req, res);
      return;
    }
    if (method === 'GET' && pathname === '/api/stock') {
      this.handleGetStock(res);
      return;
    }
    if (method === 'POST' && pathname === '/api/stock/add') {
      await this.handleAddStock(req, res);
      return;
    }
    if (method === 'POST' && pathname === '/api/products') {
      await this.handleCreateProduct(req, res);
      return;
    }
    const updateProductMatch = /^\/api\/products\/(\d+)$/.exec(pathname);
    if (method === 'PATCH' && updateProductMatch?.[1]) {
      await this.handleUpdateProduct(Number.parseInt(updateProductMatch[1], 10), req, res);
      return;
    }
    if (method === 'GET' && pathname === '/api/roblox') {
      this.handleGetRoblox(res);
      return;
    }
    if (method === 'POST' && pathname === '/api/roblox/groups') {
      await this.handleAddRobloxGroup(req, res);
      return;
    }
    const removeGroupMatch = /^\/api\/roblox\/groups\/(\d+)$/.exec(pathname);
    if (method === 'DELETE' && removeGroupMatch?.[1]) {
      this.handleRemoveRobloxGroup(removeGroupMatch[1], res);
      return;
    }
    if (method === 'POST' && pathname === '/api/roblox/rule') {
      await this.handleUpdateRobloxRule(req, res);
      return;
    }
    if (method === 'GET' && pathname === '/api/system') {
      this.handleGetSystem(res);
      return;
    }
    if (method === 'POST' && pathname === '/api/system/backup') {
      await this.handleRunBackup(res);
      return;
    }

    sendJson(res, 404, { error: 'Endpoint API tidak ditemukan.' });
  }

  private handleGetOverview(parsedUrl: URL, res: ServerResponse): void {
    const range = parsedUrl.searchParams.get('range') ?? '30d';
    const sinceUtc = resolveRangeSinceUtc(range);
    const summary = this.opts.reportRepo.getSummary(this.opts.guildId, sinceUtc);
    const settings = this.opts.settingsRepo.findByGuildId(this.opts.guildId);

    const dailySeries = this.computeDailyRevenueSeries(14);
    const products = this.buildStockOverviewList();
    const recentOrders = this.queryOrders({ limit: 8 });

    const countsByStatus: Record<string, number> = {};
    for (const [status, cnt] of summary.countsByStatus.entries()) {
      countsByStatus[status] = cnt;
    }

    sendJson(res, 200, {
      range,
      store: {
        isOpen: settings?.storeIsOpen ?? true,
        operationalHours: settings?.operationalHoursText ?? 'Setiap hari, 06:00 - 00:00 WIB',
        guildId: this.opts.guildId,
        discordConnected: this.opts.client.isReady(),
        wsPingMs: Number.isFinite(this.opts.client.ws.ping)
          ? Math.round(this.opts.client.ws.ping)
          : null,
        uptimeSeconds: Math.max(0, Math.floor((Date.now() - this.opts.startedAtMs) / 1000)),
      },
      summary: {
        totalOrders: summary.totalOrders,
        paidOrdersCount: summary.paidOrdersCount,
        completedOrdersCount: summary.completedOrdersCount,
        pendingReviewCount: summary.pendingReviewCount,
        needsStockCount: summary.needsStockCount,
        processingCount: summary.processingCount,
        actionableCount:
          summary.pendingReviewCount + summary.needsStockCount + summary.processingCount,
        grossPaidRevenueIdr: summary.grossPaidRevenueIdr,
        refundedTotalIdr: summary.refundedTotalIdr,
        countsByStatus,
      },
      dailySeries,
      stockItems: products,
      recentOrders,
    });
  }

  private computeDailyRevenueSeries(days: number): DailyRevenuePoint[] {
    const now = new Date();
    const buckets = new Map<string, DailyRevenuePoint>();
    const orderedKeys: string[] = [];

    for (let i = days - 1; i >= 0; i -= 1) {
      const target = new Date(now.getTime() - i * 86_400_000);
      const key = getWibDateKey(target);
      if (!buckets.has(key)) {
        buckets.set(key, {
          dateKey: key,
          label: getWibShortLabel(target),
          revenueIdr: 0,
          paidCount: 0,
        });
        orderedKeys.push(key);
      }
    }

    const lookbackUtc = new Date(now.getTime() - (days + 1) * 86_400_000).toISOString();
    const rows = this.opts.db
      .prepare(
        `SELECT status, total_price, created_at
         FROM orders
         WHERE guild_id = ? AND created_at >= ?`,
      )
      .all(this.opts.guildId, lookbackUtc) as unknown as Array<{
      status: string;
      total_price: number;
      created_at: string;
    }>;

    for (const row of rows) {
      if (!PAID_STATUSES.has(row.status)) {
        continue;
      }
      const createdDate = new Date(row.created_at);
      if (Number.isNaN(createdDate.getTime())) {
        continue;
      }
      const key = getWibDateKey(createdDate);
      const bucket = buckets.get(key);
      if (bucket) {
        bucket.revenueIdr += Number(row.total_price);
        bucket.paidCount += 1;
      }
    }

    return orderedKeys.map((key) => buckets.get(key)!);
  }

  private buildStockOverviewList() {
    const nowIso = new Date().toISOString();
    const categories = this.opts.catalogRepo.listCategories({ activeOnly: false });
    const categoryNameById = new Map(categories.map((c) => [c.id, c.name] as const));
    const products = this.opts.catalogRepo.listProducts({ includeDeleted: false });
    const summaries = this.opts.inventoryRepo.listStockSummary();
    const summaryByProductId = new Map<
      number,
      { available: number; allocated: number; delivered: number; voidCount: number }
    >();

    for (const row of summaries) {
      const existing = summaryByProductId.get(row.productId) ?? {
        available: 0,
        allocated: 0,
        delivered: 0,
        voidCount: 0,
      };
      existing.available += row.availableCount;
      existing.allocated += row.allocatedCount;
      existing.delivered += row.deliveredCount;
      existing.voidCount += row.voidCount;
      summaryByProductId.set(row.productId, existing);
    }

    return products.map((product) => {
      const inv = summaryByProductId.get(product.id) ?? {
        available: 0,
        allocated: 0,
        delivered: 0,
        voidCount: 0,
      };
      const reserved =
        product.deliveryMode === 'AUTO'
          ? this.opts.catalogRepo.countReservedStockQuantity(product.id, null, nowIso)
          : 0;
      const effectiveAvailable =
        product.deliveryMode === 'AUTO' ? Math.max(0, inv.available - reserved) : null;

      return {
        id: product.id,
        categoryId: product.categoryId,
        categoryName: categoryNameById.get(product.categoryId) ?? 'Umum',
        name: product.name,
        description: product.description,
        deliveryMode: product.deliveryMode,
        price: product.price,
        active: product.active,
        allowQuantity: product.allowQuantity,
        availableRaw: inv.available,
        reserved,
        effectiveAvailable,
        allocated: inv.allocated,
        delivered: inv.delivered,
        voidCount: inv.voidCount,
      };
    });
  }

  private queryOrders(params: { status?: string | null; q?: string | null; limit?: number }) {
    const limit = Math.max(1, Math.min(200, params.limit ?? 100));
    const conditions: string[] = ['guild_id = ?'];
    const values: Array<string | number> = [this.opts.guildId];

    const status = params.status?.trim();
    if (status && status !== 'ALL') {
      if (status === 'ACTIONABLE') {
        conditions.push(`status IN ('PAYMENT_SUBMITTED', 'PAID_NEEDS_STOCK', 'PROCESSING')`);
      } else if (status === 'CLOSED_OTHER') {
        conditions.push(`status IN ('CANCELLED', 'EXPIRED', 'REFUNDED', 'REFUND_REQUESTED')`);
      } else {
        conditions.push('status = ?');
        values.push(status);
      }
    }

    const query = params.q?.trim();
    if (query) {
      conditions.push(
        '(LOWER(order_code) LIKE ? OR LOWER(product_snapshot) LIKE ? OR customer_discord_id LIKE ?)',
      );
      const pattern = `%${query.toLowerCase()}%`;
      values.push(pattern, pattern, `%${query}%`);
    }

    values.push(limit);

    const rows = this.opts.db
      .prepare(
        `SELECT id, order_code, customer_discord_id, roblox_user_id, product_snapshot,
                variant_snapshot, quantity, unit_price, total_price, delivery_mode,
                status, ticket_channel_id, ticket_status, created_at, updated_at, expires_at
         FROM orders
         WHERE ${conditions.join(' AND ')}
         ORDER BY created_at DESC, id DESC
         LIMIT ?`,
      )
      .all(...values) as unknown as Array<{
      id: number;
      order_code: string;
      customer_discord_id: string;
      roblox_user_id: string | null;
      product_snapshot: string;
      variant_snapshot: string | null;
      quantity: number;
      unit_price: number;
      total_price: number;
      delivery_mode: 'AUTO' | 'MANUAL';
      status: OrderStatus;
      ticket_channel_id: string | null;
      ticket_status: string;
      created_at: string;
      updated_at: string;
      expires_at: string;
    }>;

    return rows.map((row) => ({
      id: row.id,
      orderCode: row.order_code,
      customerDiscordId: row.customer_discord_id,
      robloxUserId: row.roblox_user_id,
      productName: row.product_snapshot,
      variantName: row.variant_snapshot,
      quantity: row.quantity,
      unitPrice: row.unit_price,
      totalPrice: row.total_price,
      deliveryMode: row.delivery_mode,
      status: row.status,
      ticketChannelId: row.ticket_channel_id,
      ticketStatus: row.ticket_status,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      expiresAt: row.expires_at,
    }));
  }

  private handleListOrders(parsedUrl: URL, res: ServerResponse): void {
    const status = parsedUrl.searchParams.get('status');
    const q = parsedUrl.searchParams.get('q');
    const limitRaw = parsedUrl.searchParams.get('limit');
    const limit = limitRaw ? Number.parseInt(limitRaw, 10) : 100;

    const orders = this.queryOrders({
      status,
      q,
      limit: Number.isFinite(limit) ? limit : 100,
    });

    sendJson(res, 200, { orders });
  }

  private handleExportOrdersCsv(parsedUrl: URL, res: ServerResponse): void {
    const status = parsedUrl.searchParams.get('status');
    const q = parsedUrl.searchParams.get('q');
    const orders = this.queryOrders({ status, q, limit: 200 });

    const headers = [
      'ID',
      'Kode Order',
      'Tanggal (UTC)',
      'Produk',
      'Varian',
      'Jumlah',
      'Harga Satuan (IDR)',
      'Total (IDR)',
      'Mode',
      'Status',
      'Discord Pembeli',
      'Roblox User',
    ];

    const lines = [
      headers.map(escapeCsvCell).join(','),
      ...orders.map((order) =>
        [
          order.id,
          order.orderCode,
          order.createdAt,
          order.productName,
          order.variantName ?? '',
          order.quantity,
          order.unitPrice,
          order.totalPrice,
          order.deliveryMode,
          order.status,
          order.customerDiscordId,
          order.robloxUserId ?? '',
        ]
          .map(escapeCsvCell)
          .join(','),
      ),
    ];

    const filename = `toko-acil-orders-${getWibDateKey(new Date())}.csv`;
    const csvWithBom = `\uFEFF${lines.join('\r\n')}`;

    res.writeHead(200, {
      'content-type': 'text/csv; charset=utf-8',
      'content-disposition': `attachment; filename="${filename}"`,
      'cache-control': 'no-store',
    });
    res.end(csvWithBom);
  }

  private handleGetOrderDetail(orderId: number, res: ServerResponse): void {
    const order = this.opts.orderRepo.findById(orderId);
    if (!order || order.guildId !== this.opts.guildId) {
      sendJson(res, 404, { error: 'Pesanan tidak ditemukan.' });
      return;
    }

    const history = this.opts.orderRepo.listStatusHistory(order.id);
    const submissions = this.opts.paymentRepo.listSubmissionsByOrderId(order.id);

    sendJson(res, 200, {
      order,
      history,
      submissions: submissions.map((s) => ({
        id: s.id,
        status: s.status,
        attachmentUrl: s.attachmentUrl,
        proofProxyUrl: `/api/payments/proof-proxy/${s.id}`,
        amountClaimed: s.amountClaimed,
        note: s.note,
        reviewedBy: s.reviewedBy,
        reviewedAt: s.reviewedAt,
        rejectionReason: s.rejectionReason,
        createdAt: s.createdAt,
      })),
    });
  }

  private async handleToggleStoreStatus(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readJsonBody(req);
    if (typeof body.isOpen !== 'boolean') {
      sendJson(res, 400, { error: 'Nilai isOpen harus boolean.' });
      return;
    }

    const updated = this.opts.settingsRepo.setStoreOpenStatus(this.opts.guildId, body.isOpen);
    if (!updated) {
      sendJson(res, 404, { error: 'Pengaturan guild belum ditemukan di database.' });
      return;
    }

    this.opts.auditService.record({
      actorId: this.buildDashboardActor().userId,
      action: 'DASHBOARD_STORE_STATUS_TOGGLE',
      entityType: 'guild_settings',
      entityId: this.opts.guildId,
      metadata: { isOpen: updated.storeIsOpen },
    });

    if (this.opts.client.isReady()) {
      void this.opts.panelRefresher
        .refresh(this.opts.guildId, ['STATUS', 'ORDER', 'PRICELIST'])
        .catch((error: unknown) => {
          this.opts.logger.warn(
            { err: error },
            'Failed to refresh Discord panels after status toggle',
          );
        });
    }

    sendJson(res, 200, { isOpen: updated.storeIsOpen });
  }

  private handleListPendingPayments(res: ServerResponse): void {
    const orders = this.queryOrders({ status: 'PAYMENT_SUBMITTED', limit: 50 });
    const items = orders.map((order) => {
      const submissions = this.opts.paymentRepo.listSubmissionsByOrderId(order.id);
      const latestPending =
        submissions.find((s) => s.status === 'PENDING') ?? submissions[0] ?? null;

      return {
        order,
        submission: latestPending
          ? {
              id: latestPending.id,
              status: latestPending.status,
              attachmentUrl: latestPending.attachmentUrl,
              proofProxyUrl: `/api/payments/proof-proxy/${latestPending.id}`,
              amountClaimed: latestPending.amountClaimed,
              note: latestPending.note,
              createdAt: latestPending.createdAt,
            }
          : null,
      };
    });

    sendJson(res, 200, { items });
  }

  private async handleProxyPaymentProof(submissionId: number, res: ServerResponse): Promise<void> {
    const submission = this.opts.paymentRepo.findSubmissionById(submissionId);
    if (!submission) {
      sendJson(res, 404, { error: 'Bukti pembayaran tidak ditemukan.' });
      return;
    }

    const order = this.opts.orderRepo.findById(submission.orderId);
    if (!order || order.guildId !== this.opts.guildId) {
      sendJson(res, 404, { error: 'Bukti pembayaran tidak ditemukan.' });
      return;
    }

    let parsedUrl: URL;
    try {
      parsedUrl = new URL(submission.attachmentUrl);
    } catch {
      sendJson(res, 400, { error: 'URL lampiran tidak valid.' });
      return;
    }

    if (parsedUrl.protocol !== 'https:' && parsedUrl.protocol !== 'http:') {
      sendJson(res, 400, { error: 'Protokol lampiran tidak didukung.' });
      return;
    }

    try {
      const upstream = await fetch(parsedUrl.toString(), {
        signal: AbortSignal.timeout(10_000),
      });
      if (!upstream.ok) {
        sendJson(res, 502, {
          error: `Lampiran tidak dapat diunduh dari server asal (HTTP ${upstream.status}).`,
        });
        return;
      }

      const contentType = upstream.headers.get('content-type') ?? 'application/octet-stream';
      const arrayBuffer = await upstream.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);

      res.writeHead(200, {
        'content-type': contentType,
        'cache-control': 'private, max-age=300',
        'x-content-type-options': 'nosniff',
      });
      res.end(buffer);
    } catch {
      sendJson(res, 502, {
        error:
          'Gagal mengambil gambar bukti transfer dari Discord CDN (mungkin tautan sudah kedaluwarsa).',
      });
    }
  }

  private async handleApprovePayment(orderId: number, res: ServerResponse): Promise<void> {
    const actor = this.buildDashboardActor();
    const result = this.opts.paymentService.approvePayment(actor, { orderId });

    let autoDeliveryDmSent = false;
    if (this.opts.client.isReady()) {
      const notifyOutcome = await notifyPaymentApprovedOutcome({
        client: this.opts.client,
        logger: this.opts.logger,
        settingsRepo: this.opts.settingsRepo,
        inventoryRepo: this.opts.inventoryRepo,
        vouchService: this.opts.vouchService,
        salesFeed: this.opts.salesFeed,
        paymentProofLogChannelId: this.opts.paymentProofLogChannelId,
        staffDiscordId: actor.userId,
        result,
      });
      autoDeliveryDmSent = Boolean(notifyOutcome.autoDeliveryDmSent);

      if (this.opts.vipTiers.length > 0) {
        const totalSpentIdr = this.opts.reportService.getCustomerTotalSpentIdr(
          result.order.guildId,
          result.order.customerDiscordId,
        );
        await syncCustomerVipTier({
          client: this.opts.client,
          logger: this.opts.logger,
          tiers: this.opts.vipTiers,
          replaceLowerRoles: this.opts.vipReplaceLowerRoles,
          guildId: result.order.guildId,
          customerDiscordId: result.order.customerDiscordId,
          totalSpentIdr,
          ticketChannelId: result.order.ticketChannelId,
        });
      }

      void this.opts.panelRefresher
        .refresh(this.opts.guildId, ['ORDER', 'PRICELIST', 'TOP_SPENDERS'])
        .catch((error: unknown) => {
          this.opts.logger.warn(
            { err: error },
            'Failed to refresh panels after dashboard payment approval',
          );
        });
    }

    sendJson(res, 200, {
      orderId: result.order.id,
      orderCode: result.order.orderCode,
      status: result.order.status,
      deliveryKind: result.delivery.kind,
      autoDeliveryDmSent,
    });
  }

  private async handleRejectPayment(
    orderId: number,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const body = await readJsonBody(req);
    const reason = typeof body.reason === 'string' ? body.reason.trim() : '';
    if (!reason) {
      sendJson(res, 400, { error: 'Masukkan alasan penolakan pembayaran terlebih dahulu.' });
      return;
    }

    const actor = this.buildDashboardActor();
    const result = this.opts.paymentService.rejectPayment(actor, { orderId, reason });

    if (this.opts.client.isReady()) {
      await notifyPaymentRejected({
        client: this.opts.client,
        logger: this.opts.logger,
        order: result.order,
        reason,
        paymentProofLogChannelId: this.opts.paymentProofLogChannelId,
        staffDiscordId: actor.userId,
      });
    }

    sendJson(res, 200, {
      orderId: result.order.id,
      orderCode: result.order.orderCode,
      status: result.order.status,
    });
  }

  private handleGetStock(res: ServerResponse): void {
    const items = this.buildStockOverviewList();
    const categories = this.opts.catalogRepo
      .listCategories({ activeOnly: false })
      .map((c) => ({ id: c.id, name: c.name }));
    sendJson(res, 200, { items, categories });
  }

  private async handleCreateProduct(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readJsonBody(req);
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const price = Number(body.price);
    const categoryName = typeof body.categoryName === 'string' ? body.categoryName.trim() : 'Umum';
    const rawMode =
      typeof body.deliveryMode === 'string' ? body.deliveryMode.toUpperCase() : 'AUTO';
    const deliveryMode: DeliveryMode = rawMode === 'MANUAL' ? 'MANUAL' : 'AUTO';
    const description = typeof body.description === 'string' ? body.description.trim() : '';

    if (!name) {
      sendJson(res, 400, { error: 'Nama produk wajib diisi.' });
      return;
    }
    if (!Number.isSafeInteger(price) || price < 0) {
      sendJson(res, 400, { error: 'Harga produk harus berupa angka bulat Rupiah (minimal 0).' });
      return;
    }

    const created = this.opts.catalogService.createProductQuick(this.buildDashboardActor(), {
      name,
      price,
      categoryName: categoryName || 'Umum',
      deliveryMode,
      description,
      allowQuantity: true,
    });

    if (this.opts.client.isReady()) {
      void this.opts.panelRefresher
        .refresh(this.opts.guildId, ['ORDER', 'PRICELIST'])
        .catch((error: unknown) => {
          this.opts.logger.warn(
            { err: error },
            'Failed to refresh panels after dashboard product create',
          );
        });
    }

    sendJson(res, 200, { product: created.product, category: created.category });
  }

  private async handleUpdateProduct(
    productId: number,
    req: IncomingMessage,
    res: ServerResponse,
  ): Promise<void> {
    const body = await readJsonBody(req);
    const patch: {
      name?: string;
      price?: number;
      description?: string;
      active?: boolean;
      deliveryMode?: DeliveryMode;
      stockPolicy?: 'TRACKED' | 'UNLIMITED';
    } = {};

    if (typeof body.name === 'string') {
      patch.name = body.name.trim();
    }
    if (body.price !== undefined) {
      const price = Number(body.price);
      if (!Number.isSafeInteger(price) || price < 0) {
        sendJson(res, 400, { error: 'Harga produk harus berupa angka bulat Rupiah (minimal 0).' });
        return;
      }
      patch.price = price;
    }
    if (typeof body.description === 'string') {
      patch.description = body.description.trim();
    }
    if (typeof body.active === 'boolean') {
      patch.active = body.active;
    }
    if (body.deliveryMode === 'AUTO' || body.deliveryMode === 'MANUAL') {
      patch.deliveryMode = body.deliveryMode;
      patch.stockPolicy = body.deliveryMode === 'AUTO' ? 'TRACKED' : 'UNLIMITED';
    }

    const updated = this.opts.catalogService.updateProduct(
      this.buildDashboardActor(),
      productId,
      patch,
    );

    if (this.opts.client.isReady()) {
      void this.opts.panelRefresher
        .refresh(this.opts.guildId, ['ORDER', 'PRICELIST'])
        .catch((error: unknown) => {
          this.opts.logger.warn(
            { err: error },
            'Failed to refresh panels after dashboard product update',
          );
        });
    }

    sendJson(res, 200, { product: updated });
  }

  private async handleAddStock(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readJsonBody(req);
    const productId = Number(body.productId);
    const rawCodes = typeof body.rawCodes === 'string' ? body.rawCodes : '';

    if (!Number.isInteger(productId) || productId <= 0) {
      sendJson(res, 400, { error: 'Pilih produk kode terlebih dahulu.' });
      return;
    }

    const lines = rawCodes
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0);

    if (lines.length === 0) {
      sendJson(res, 400, { error: 'Masukkan minimal 1 baris kode stok.' });
      return;
    }

    const result = this.opts.inventoryService.addStockUnits(this.buildDashboardActor(), {
      productId,
      variantId: null,
      rawPayloads: lines,
    });

    if (this.opts.client.isReady()) {
      void this.opts.panelRefresher
        .refresh(this.opts.guildId, ['ORDER', 'PRICELIST'])
        .catch((error: unknown) => {
          this.opts.logger.warn(
            { err: error },
            'Failed to refresh panels after dashboard stock upload',
          );
        });
    }

    const remainingRaw = this.opts.inventoryRepo.countAvailable(productId, null);
    const reserved = this.opts.catalogRepo.countReservedStockQuantity(
      productId,
      null,
      new Date().toISOString(),
    );

    sendJson(res, 200, {
      addedCount: result.addedCount,
      skippedDuplicateCount: result.skippedDuplicateCount,
      effectiveAvailable: Math.max(0, remainingRaw - reserved),
    });
  }

  private handleGetRoblox(res: ServerResponse): void {
    const groups = this.opts.robloxPayoutService.listGroups(this.opts.guildId, {
      activeOnly: true,
    });
    const { days: minimumDays } = this.opts.robloxPayoutService.getMinimumDays(this.opts.guildId);

    sendJson(res, 200, {
      groups,
      minimumDays,
      hasOpenCloudApiKey: this.opts.robloxPayoutService.hasOpenCloudApiKey,
      payoutCheckChannelId: this.opts.payoutCheckChannelId,
    });
  }

  private async handleAddRobloxGroup(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readJsonBody(req);
    const groupIdOrUrl = typeof body.groupIdOrUrl === 'string' ? body.groupIdOrUrl.trim() : '';
    const customName = typeof body.customName === 'string' ? body.customName.trim() : undefined;

    if (!groupIdOrUrl) {
      sendJson(res, 400, { error: 'Masukkan ID grup atau link grup Roblox.' });
      return;
    }

    const result = await this.opts.robloxPayoutService.registerGroup(this.buildDashboardActor(), {
      groupIdOrUrl,
      customName: customName || undefined,
    });

    sendJson(res, 200, result);
  }

  private handleRemoveRobloxGroup(robloxGroupId: string, res: ServerResponse): void {
    const removed = this.opts.robloxPayoutService.removeGroup(
      this.buildDashboardActor(),
      robloxGroupId,
    );
    sendJson(res, 200, { removed });
  }

  private async handleUpdateRobloxRule(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const body = await readJsonBody(req);
    const minimumDays = Number(body.minimumDays);
    const saved = this.opts.robloxPayoutService.setMinimumDays(
      this.buildDashboardActor(),
      minimumDays,
    );
    sendJson(res, 200, { minimumDays: saved });
  }

  private handleGetSystem(res: ServerResponse): void {
    const integrityRow = this.opts.db.prepare('PRAGMA integrity_check').get() as
      { integrity_check?: string } | undefined;
    const dbOk = integrityRow?.integrity_check === 'ok';
    const settings = this.opts.settingsRepo.findByGuildId(this.opts.guildId);

    const backupFiles: Array<{ name: string; sizeBytes: number; modifiedAt: string }> = [];
    if (existsSync(this.opts.backupDir)) {
      const entries = readdirSync(this.opts.backupDir)
        .filter((name) => name.endsWith('.sqlite'))
        .map((name) => {
          const full = path.join(this.opts.backupDir, name);
          const stats = statSync(full);
          return {
            name,
            sizeBytes: stats.size,
            modifiedAt: stats.mtime.toISOString(),
          };
        })
        .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt))
        .slice(0, 10);
      backupFiles.push(...entries);
    }

    sendJson(res, 200, {
      databaseOk: dbOk,
      discordConnected: this.opts.client.isReady(),
      wsPingMs: Number.isFinite(this.opts.client.ws.ping)
        ? Math.round(this.opts.client.ws.ping)
        : null,
      uptimeSeconds: Math.max(0, Math.floor((Date.now() - this.opts.startedAtMs) / 1000)),
      channels: {
        orderPanel: settings?.shopChannelId ?? null,
        paymentApproval: settings?.orderChannelId ?? null,
        orderLog: settings?.logChannelId ?? null,
        vouch: settings?.vouchChannelId ?? null,
        status: settings?.statusChannelId ?? null,
        payoutCheck: this.opts.payoutCheckChannelId,
        welcome: this.opts.welcomeChannelId,
      },
      backups: backupFiles,
    });
  }

  private async handleRunBackup(res: ServerResponse): Promise<void> {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const filename = `toko-acil-manual-${stamp}.sqlite`;
    const destinationPath = path.join(this.opts.backupDir, filename);
    await backupDatabase(this.opts.db, destinationPath);
    const stats = statSync(destinationPath);
    sendJson(res, 200, {
      name: filename,
      sizeBytes: stats.size,
      modifiedAt: stats.mtime.toISOString(),
    });
  }
}
