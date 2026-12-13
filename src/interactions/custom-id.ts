export const CUSTOM_ID_PREFIX = 'ac';
export const CUSTOM_ID_VERSION = 'v1';
export const MAX_CUSTOM_ID_LENGTH = 100;

const SEGMENT_PATTERN = /^[a-z0-9_-]+$/;
const ENTITY_ID_PATTERN = /^[A-Za-z0-9_-]{1,48}$/;

export interface ParsedCustomId {
  prefix: typeof CUSTOM_ID_PREFIX;
  version: typeof CUSTOM_ID_VERSION;
  domain: string;
  action: string;
  entityId?: string;
}

export interface BuildCustomIdInput {
  domain: string;
  action: string;
  entityId?: string;
}

export function buildCustomId(input: BuildCustomIdInput): string {
  if (!SEGMENT_PATTERN.test(input.domain)) {
    throw new Error(`Invalid custom ID domain: "${input.domain}"`);
  }
  if (!SEGMENT_PATTERN.test(input.action)) {
    throw new Error(`Invalid custom ID action: "${input.action}"`);
  }

  const parts = [CUSTOM_ID_PREFIX, CUSTOM_ID_VERSION, input.domain, input.action];

  if (input.entityId !== undefined) {
    if (!ENTITY_ID_PATTERN.test(input.entityId)) {
      throw new Error(`Invalid custom ID entityId: "${input.entityId}"`);
    }
    parts.push(input.entityId);
  }

  const serialized = parts.join(':');
  if (serialized.length > MAX_CUSTOM_ID_LENGTH) {
    throw new Error(`Custom ID exceeds Discord ${MAX_CUSTOM_ID_LENGTH}-character limit`);
  }

  return serialized;
}

export function parseCustomId(raw: string): ParsedCustomId | null {
  if (!raw || raw.length > MAX_CUSTOM_ID_LENGTH) {
    return null;
  }

  const parts = raw.split(':');
  if (parts.length !== 4 && parts.length !== 5) {
    return null;
  }

  const [prefix, version, domain, action, entityId] = parts;
  if (prefix !== CUSTOM_ID_PREFIX || version !== CUSTOM_ID_VERSION) {
    return null;
  }
  if (!domain || !SEGMENT_PATTERN.test(domain)) {
    return null;
  }
  if (!action || !SEGMENT_PATTERN.test(action)) {
    return null;
  }

  if (entityId !== undefined) {
    if (!ENTITY_ID_PATTERN.test(entityId)) {
      return null;
    }
    return { prefix, version, domain, action, entityId };
  }

  return { prefix, version, domain, action };
}

export function getComponentRouteKey(domain: string, action: string): string {
  return `${domain}:${action}`;
}
