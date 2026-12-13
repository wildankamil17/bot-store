export interface RobloxUserProfile {
  id: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  isBanned: boolean;
  hasVerifiedBadge: boolean;
}

export interface RobloxGroupInfo {
  id: string;
  name: string;
  memberCount: number | null;
  verified: boolean | null;
  publicEntryAllowed: boolean | null;
  source: 'OPEN_CLOUD_V2' | 'PUBLIC_GROUPS_V1';
}

export type OpenCloudMembershipResult =
  | {
      ok: true;
      isMember: true;
      joinedAtUtc: string | null;
      rolePath: string | null;
    }
  | {
      ok: true;
      isMember: false;
      joinedAtUtc: null;
      rolePath: null;
    }
  | {
      ok: false;
      errorCode: 'NO_API_KEY' | 'OPEN_CLOUD_FORBIDDEN' | 'RATE_LIMITED' | 'API_ERROR';
      message: string;
    };

export interface PublicUserGroupMembership {
  groupId: string;
  groupName: string;
  roleName: string;
  roleRank: number;
}

export interface RobloxApiClient {
  readonly hasOpenCloudApiKey: boolean;
  resolveUser(input: string): Promise<RobloxUserProfile | null>;
  fetchGroupInfo(robloxGroupId: string): Promise<RobloxGroupInfo | null>;
  checkGroupMembershipViaOpenCloud(
    robloxGroupId: string,
    robloxUserId: string,
  ): Promise<OpenCloudMembershipResult>;
  fetchUserPublicGroups(robloxUserId: string): Promise<PublicUserGroupMembership[] | null>;
}

const REQUEST_TIMEOUT_MS = 8_000;

/**
 * Extracts a numeric Roblox Group ID from a plain numeric string or a Roblox group/community URL.
 */
export function parseRobloxGroupId(input: string): string | null {
  const trimmed = input.trim();
  if (/^\d{1,15}$/.test(trimmed)) {
    return trimmed;
  }
  const urlMatch = /(?:roblox\.com\/(?:groups|communities)\/)(\d{1,15})/i.exec(trimmed);
  return urlMatch?.[1] ?? null;
}

export function buildRobloxGroupUrl(robloxGroupId: string): string {
  return `https://www.roblox.com/communities/${robloxGroupId}`;
}

export function buildRobloxProfileUrl(robloxUserId: string): string {
  return `https://www.roblox.com/users/${robloxUserId}/profile`;
}

/**
 * Extracts a Roblox username or numeric User ID from a user message in the payout check channel.
 */
export function extractRobloxLookupQuery(
  rawText: string,
): { kind: 'USER_ID' | 'USERNAME'; value: string } | null {
  const trimmed = rawText.trim();
  if (!trimmed || trimmed.length > 120) {
    return null;
  }

  // Profile URL: https://www.roblox.com/users/123456/profile
  const profileUrlMatch =
    /^https?:\/\/(?:www\.)?roblox\.com\/users\/(\d{1,15})(?:\/[^\s]*)?$/i.exec(trimmed);
  if (profileUrlMatch?.[1]) {
    return { kind: 'USER_ID', value: profileUrlMatch[1] };
  }

  // Optional prefix like "cek willnotshine", "username: willnotshine", "@willnotshine"
  const prefixedMatch = /^(?:(?:cek|check|user|username|id)\s*[:=]?\s+)?@?([^\s]+)$/i.exec(trimmed);
  const candidate = prefixedMatch?.[1]?.trim();
  if (!candidate) {
    return null;
  }

  if (/^\d{1,15}$/.test(candidate)) {
    return { kind: 'USER_ID', value: candidate };
  }

  if (/^[A-Za-z0-9_]{3,20}$/.test(candidate)) {
    return { kind: 'USERNAME', value: candidate };
  }

  return null;
}

interface UsersByUsernameResponse {
  data?: Array<{
    id?: number;
    name?: string;
    displayName?: string;
    hasVerifiedBadge?: boolean;
  }>;
}

interface UserByIdResponse {
  id?: number;
  name?: string;
  displayName?: string;
  isBanned?: boolean;
  hasVerifiedBadge?: boolean;
}

interface AvatarHeadshotResponse {
  data?: Array<{
    targetId?: number;
    state?: string;
    imageUrl?: string;
  }>;
}

interface OpenCloudGroupResponse {
  id?: string;
  displayName?: string;
  memberCount?: number;
  verified?: boolean;
  publicEntryAllowed?: boolean;
}

interface PublicGroupResponse {
  id?: number;
  name?: string;
  memberCount?: number;
  hasVerifiedBadge?: boolean;
  publicEntryAllowed?: boolean;
}

interface OpenCloudMembershipsResponse {
  groupMemberships?: Array<{
    path?: string;
    createTime?: string;
    updateTime?: string;
    user?: string;
    role?: string;
  }>;
}

interface PublicUserGroupsResponse {
  data?: Array<{
    group?: {
      id?: number;
      name?: string;
    };
    role?: {
      name?: string;
      rank?: number;
    };
  }>;
}

export class HttpRobloxApiClient implements RobloxApiClient {
  private readonly openCloudApiKey: string | null;

  public constructor(options: { openCloudApiKey?: string | null } = {}) {
    const trimmed = options.openCloudApiKey?.trim();
    this.openCloudApiKey = trimmed && trimmed.length > 0 ? trimmed : null;
  }

  public get hasOpenCloudApiKey(): boolean {
    return this.openCloudApiKey !== null;
  }

  public async resolveUser(input: string): Promise<RobloxUserProfile | null> {
    const parsed = extractRobloxLookupQuery(input);
    if (!parsed) {
      return null;
    }

    let userId: string;
    let username: string;
    let displayName: string;
    let isBanned = false;
    let hasVerifiedBadge: boolean;

    if (parsed.kind === 'USERNAME') {
      const response = await fetch('https://users.roblox.com/v1/usernames/users', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
        },
        body: JSON.stringify({
          usernames: [parsed.value],
          excludeBannedUsers: false,
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (!response.ok) {
        throw new Error(`Roblox username lookup failed with HTTP ${response.status}`);
      }

      const payload = (await response.json()) as UsersByUsernameResponse;
      const match = payload.data?.[0];
      if (!match?.id || !match.name) {
        return null;
      }

      userId = String(match.id);
      username = match.name;
      displayName = match.displayName ?? match.name;
      hasVerifiedBadge = Boolean(match.hasVerifiedBadge);
    } else {
      const response = await fetch(`https://users.roblox.com/v1/users/${parsed.value}`, {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (response.status === 404) {
        return null;
      }
      if (!response.ok) {
        throw new Error(`Roblox user ID lookup failed with HTTP ${response.status}`);
      }

      const payload = (await response.json()) as UserByIdResponse;
      if (!payload.id || !payload.name) {
        return null;
      }

      userId = String(payload.id);
      username = payload.name;
      displayName = payload.displayName ?? payload.name;
      isBanned = Boolean(payload.isBanned);
      hasVerifiedBadge = Boolean(payload.hasVerifiedBadge);
    }

    const avatarUrl = await this.fetchAvatarHeadshotUrl(userId).catch(() => null);

    return {
      id: userId,
      username,
      displayName,
      avatarUrl,
      isBanned,
      hasVerifiedBadge,
    };
  }

  public async fetchGroupInfo(robloxGroupId: string): Promise<RobloxGroupInfo | null> {
    if (this.openCloudApiKey) {
      try {
        const ocResponse = await fetch(
          `https://apis.roblox.com/cloud/v2/groups/${encodeURIComponent(robloxGroupId)}`,
          {
            method: 'GET',
            headers: {
              'x-api-key': this.openCloudApiKey,
              accept: 'application/json',
            },
            signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
          },
        );
        if (ocResponse.ok) {
          const payload = (await ocResponse.json()) as OpenCloudGroupResponse;
          if (payload.displayName) {
            return {
              id: payload.id ?? robloxGroupId,
              name: payload.displayName,
              memberCount: typeof payload.memberCount === 'number' ? payload.memberCount : null,
              verified: typeof payload.verified === 'boolean' ? payload.verified : null,
              publicEntryAllowed:
                typeof payload.publicEntryAllowed === 'boolean' ? payload.publicEntryAllowed : null,
              source: 'OPEN_CLOUD_V2',
            };
          }
        }
      } catch {
        // Fall through to public groups API
      }
    }

    const response = await fetch(
      `https://groups.roblox.com/v1/groups/${encodeURIComponent(robloxGroupId)}`,
      {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );

    if (response.status === 400 || response.status === 404) {
      return null;
    }
    if (!response.ok) {
      throw new Error(`Roblox public group info failed with HTTP ${response.status}`);
    }

    const payload = (await response.json()) as PublicGroupResponse;
    if (!payload.id || !payload.name) {
      return null;
    }

    return {
      id: String(payload.id),
      name: payload.name,
      memberCount: typeof payload.memberCount === 'number' ? payload.memberCount : null,
      verified: typeof payload.hasVerifiedBadge === 'boolean' ? payload.hasVerifiedBadge : null,
      publicEntryAllowed:
        typeof payload.publicEntryAllowed === 'boolean' ? payload.publicEntryAllowed : null,
      source: 'PUBLIC_GROUPS_V1',
    };
  }

  public async checkGroupMembershipViaOpenCloud(
    robloxGroupId: string,
    robloxUserId: string,
  ): Promise<OpenCloudMembershipResult> {
    if (!this.openCloudApiKey) {
      return {
        ok: false,
        errorCode: 'NO_API_KEY',
        message: 'ROBLOX_OPEN_CLOUD_API_KEY is not configured',
      };
    }

    const filter = `user == 'users/${robloxUserId}'`;
    const url = `https://apis.roblox.com/cloud/v2/groups/${encodeURIComponent(
      robloxGroupId,
    )}/memberships?maxPageSize=10&filter=${encodeURIComponent(filter)}`;

    try {
      const response = await fetch(url, {
        method: 'GET',
        headers: {
          'x-api-key': this.openCloudApiKey,
          accept: 'application/json',
        },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });

      if (response.status === 401 || response.status === 403) {
        return {
          ok: false,
          errorCode: 'OPEN_CLOUD_FORBIDDEN',
          message: `Open Cloud returned HTTP ${response.status} for group ${robloxGroupId}`,
        };
      }
      if (response.status === 429) {
        return {
          ok: false,
          errorCode: 'RATE_LIMITED',
          message: 'Open Cloud rate limit exceeded',
        };
      }
      if (!response.ok) {
        return {
          ok: false,
          errorCode: 'API_ERROR',
          message: `Open Cloud returned HTTP ${response.status}`,
        };
      }

      const payload = (await response.json()) as OpenCloudMembershipsResponse;
      const entry = payload.groupMemberships?.[0];
      if (!entry) {
        return {
          ok: true,
          isMember: false,
          joinedAtUtc: null,
          rolePath: null,
        };
      }

      return {
        ok: true,
        isMember: true,
        joinedAtUtc: entry.createTime ?? null,
        rolePath: entry.role ?? null,
      };
    } catch (error) {
      return {
        ok: false,
        errorCode: 'API_ERROR',
        message: error instanceof Error ? error.message : String(error),
      };
    }
  }

  public async fetchUserPublicGroups(
    robloxUserId: string,
  ): Promise<PublicUserGroupMembership[] | null> {
    try {
      const response = await fetch(
        `https://groups.roblox.com/v1/users/${encodeURIComponent(robloxUserId)}/groups/roles`,
        {
          method: 'GET',
          headers: { accept: 'application/json' },
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        },
      );
      if (!response.ok) {
        return null;
      }

      const payload = (await response.json()) as PublicUserGroupsResponse;
      const items = payload.data ?? [];
      return items
        .filter((item) => item.group?.id !== undefined)
        .map((item) => ({
          groupId: String(item.group?.id),
          groupName: item.group?.name ?? `Group ${item.group?.id}`,
          roleName: item.role?.name ?? 'Member',
          roleRank: typeof item.role?.rank === 'number' ? item.role.rank : 0,
        }));
    } catch {
      return null;
    }
  }

  private async fetchAvatarHeadshotUrl(robloxUserId: string): Promise<string | null> {
    const response = await fetch(
      `https://thumbnails.roblox.com/v1/users/avatar-headshot?userIds=${encodeURIComponent(
        robloxUserId,
      )}&size=150x150&format=Png&isCircular=false`,
      {
        method: 'GET',
        headers: { accept: 'application/json' },
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      },
    );
    if (!response.ok) {
      return null;
    }
    const payload = (await response.json()) as AvatarHeadshotResponse;
    const item = payload.data?.[0];
    if (item?.state === 'Completed' && item.imageUrl) {
      return item.imageUrl;
    }
    return null;
  }
}
