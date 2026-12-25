import { createHash, createHmac } from 'node:crypto';

export interface WebsiteBridgeEventPayload {
  orderId?: string;
  productSlug?: string;
  productName?: string;
  variantLabel?: string;
  quantity?: number;
  totalIdr?: number;
  paymentMethodLabel?: string;
  status?: string;
  prevStatus?: string;
  proofFileName?: string | null;
  maskedCustomer?: string;
  usernames?: string[];
  isAutoCode?: boolean;
  isOffHoursQueue?: boolean;
  autoDispensedCount?: number;
  actorLabel?: string;
  storeOpen?: boolean;
  robuxRateUsn?: number;
  giftInGameRateIdr?: number;
  operationalHours?: string;
}

export interface WebsiteBridgeEvent {
  id: number;
  type:
    | 'ORDER_CREATED'
    | 'PAYMENT_PROOF_UPLOADED'
    | 'ORDER_STATUS_CHANGED'
    | 'STORE_SYNC_UPDATED';
  createdAt: string;
  payload: WebsiteBridgeEventPayload;
}

export interface WebsiteStoreSnapshot {
  storeOpen: boolean;
  robuxRateUsn: number;
  giftInGameRateIdr: number;
  operationalHours: string;
  todayOrders: number;
  todayRevenueIdr: number;
  waitingVerificationCount: number;
  pendingProcessingCount: number;
  vaultTotalAvailable: number;
  vaultSummary: { key: string; available: number }[];
}

export interface WebsiteBridgeSyncResponse {
  ok: true;
  serverTime: string;
  latestEventId: number;
  events: WebsiteBridgeEvent[];
  store: WebsiteStoreSnapshot;
}

export interface WebsiteOrderSummary {
  orderId: string;
  createdAt: string;
  updatedAt: string;
  productSlug: string;
  productName: string;
  variantId: string | null;
  variantLabel: string;
  quantity: number;
  usernames: string[];
  maskedCustomer: string;
  gameName: string | null;
  itemNote: string | null;
  deliveryMode: string;
  paymentMethodLabel: string;
  totalIdr: number;
  status: string;
  proofFileName: string | null;
  hasProofImage: boolean;
  hasRedeemCode: boolean;
  isAutoCode: boolean;
  isOffHoursQueue: boolean;
  adminNote: string | null;
  timeline: { status: string; note: string; createdAt: string }[];
}

export interface WebsiteOrderActionResult {
  ok: true;
  orderId: string;
  prevStatus: string;
  status: string;
  autoDispensedCount: number;
  autoDispensedMasked: string[];
  autoDispenseShortage: number | null;
  hasRedeemCode: boolean;
}

export interface DiscordOrderSyncItem {
  orderCode: string;
  createdAt?: string;
  productName: string;
  variantLabel?: string;
  quantity: number;
  unitPriceIdr: number;
  totalIdr: number;
  deliveryMode: 'AUTO' | 'MANUAL';
  status: 'PAID' | 'PROCESSING' | 'DELIVERED' | 'COMPLETED' | 'REFUNDED';
  customerMasked?: string;
  paymentMethodLabel?: string;
}

export class WebsiteBridgeClient {
  private readonly baseUrl: string;
  private readonly secret: string;
  private readonly botVersion: string;
  private readonly guildId: string;

  public constructor(options: {
    baseUrl: string;
    secret: string;
    botVersion: string;
    guildId: string;
  }) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, '');
    this.secret = options.secret;
    this.botVersion = options.botVersion;
    this.guildId = options.guildId;
  }

  public getBaseUrl(): string {
    return this.baseUrl;
  }

  private signHeaders(method: string, pathname: string, rawBody: string): Record<string, string> {
    const ts = String(Math.floor(Date.now() / 1000));
    const bodyHash = createHash('sha256').update(rawBody, 'utf8').digest('hex');
    const canonical = `${ts}.${method.toUpperCase()}.${pathname}.${bodyHash}`;
    const sig = createHmac('sha256', this.secret).update(canonical, 'utf8').digest('hex');

    return {
      'x-acil-bridge-ts': ts,
      'x-acil-bridge-sig': sig,
      'x-acil-bot-version': this.botVersion,
      'x-acil-guild-id': this.guildId,
    };
  }

  private async requestJson<T>(
    method: 'GET' | 'POST',
    pathWithQuery: string,
    body?: unknown,
  ): Promise<T> {
    const url = new URL(`${this.baseUrl}${pathWithQuery}`);
    const rawBody = body === undefined ? '' : JSON.stringify(body);
    const headers: Record<string, string> = {
      ...this.signHeaders(method, url.pathname, rawBody),
      Accept: 'application/json',
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const res = await fetch(url.toString(), {
      method,
      headers,
      body: body === undefined ? undefined : rawBody,
      signal: AbortSignal.timeout(15_000),
    });

    const text = await res.text();
    let parsed: unknown;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      parsed = null;
    }

    if (!res.ok) {
      const errMsg =
        parsed && typeof parsed === 'object' && 'error' in parsed
          ? String((parsed as { error: unknown }).error)
          : `HTTP ${res.status}`;
      throw new Error(`Website Bridge ${method} ${url.pathname} gagal: ${errMsg}`);
    }

    return parsed as T;
  }

  public async pullSync(afterEventId: number): Promise<WebsiteBridgeSyncResponse> {
    const safeAfter = Math.max(0, Math.floor(afterEventId));
    return this.requestJson<WebsiteBridgeSyncResponse>(
      'GET',
      `/api/internal/bot-bridge/sync?after=${safeAfter}`,
    );
  }

  public async fetchOrder(orderId: string): Promise<WebsiteOrderSummary | null> {
    try {
      const res = await this.requestJson<{ ok: true; order: WebsiteOrderSummary }>(
        'GET',
        `/api/internal/bot-bridge/orders/${encodeURIComponent(orderId.trim().toUpperCase())}`,
      );
      return res.order;
    } catch (error) {
      if (error instanceof Error && error.message.includes('tidak ditemukan')) {
        return null;
      }
      throw error;
    }
  }

  public async fetchOrderProof(
    orderId: string,
  ): Promise<{ buffer: Buffer; mimeType: string; ext: string } | null> {
    const cleanId = orderId.trim().toUpperCase();
    const url = new URL(
      `${this.baseUrl}/api/internal/bot-bridge/orders/${encodeURIComponent(cleanId)}?proof=1`,
    );
    const headers = this.signHeaders('GET', url.pathname, '');
    const res = await fetch(url.toString(), {
      method: 'GET',
      headers,
      signal: AbortSignal.timeout(15_000),
    });

    if (res.status === 404) {
      return null;
    }
    if (!res.ok) {
      throw new Error(`Gagal mengunduh gambar bukti (${res.status})`);
    }

    const mimeType = res.headers.get('content-type') ?? 'image/jpeg';
    const ext = mimeType.includes('png')
      ? 'png'
      : mimeType.includes('webp')
        ? 'webp'
        : 'jpg';
    const arrayBuffer = await res.arrayBuffer();
    return {
      buffer: Buffer.from(arrayBuffer),
      mimeType,
      ext,
    };
  }

  public async performOrderAction(
    orderId: string,
    payload: {
      action: 'APPROVE_PAID' | 'MARK_PROCESSING' | 'MARK_COMPLETED' | 'REJECT_PAYMENT';
      discordActorId: string;
      discordActorTag: string;
      note?: string;
    },
  ): Promise<WebsiteOrderActionResult> {
    return this.requestJson<WebsiteOrderActionResult>(
      'POST',
      `/api/internal/bot-bridge/orders/${encodeURIComponent(orderId.trim().toUpperCase())}/action`,
      payload,
    );
  }

  public async pushDiscordOrders(orders: readonly DiscordOrderSyncItem[]): Promise<{
    ok: true;
    syncedCount: number;
    createdCount: number;
    updatedCount: number;
  }> {
    return this.requestJson(
      'POST',
      '/api/internal/bot-bridge/discord-orders',
      { orders },
    );
  }
}
