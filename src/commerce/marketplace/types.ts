// Marketplace connectors (Katalog & Order, owner 2026-12-09) — READ-ONLY.
// Nothing here writes to a shop: no price/stock push, no order actions.
// Adding a platform = one adapter file implementing MarketplaceAdapter.

export type Platform = 'shopee' | 'tiktok';
export const PLATFORMS: Platform[] = ['shopee', 'tiktok'];
export const PLATFORM_LABEL: Record<Platform, string> = { shopee: 'Shopee', tiktok: 'Tokopedia / TikTok Shop' };

/**
 * A market's own app credentials for one platform (owner 2026-12-09, L-268):
 * every online-shop market enters its own Shopee / TikTok Shop app in the
 * dashboard; sealed in marketplace_app_credentials. Keys per adapter.credentialFields.
 */
export type AppCreds = Record<string, string>;
export interface CredentialField { key: string; label: string; secret: boolean; placeholder?: string; options?: string[]; pattern?: RegExp; hint?: string }

/** Decrypted view of a marketplace_connections row, as adapters need it. */
export interface Conn {
  id: number;
  app: AppCreds;
  companyId: number;
  platform: Platform;
  shopId: string;
  shopCipher: string | null;
  accessToken: string;
}

export interface TokenSet {
  accessToken: string;
  refreshToken: string;
  accessExpiresAt: Date;
  refreshExpiresAt: Date | null;
}

export interface ShopIdentity { shopId: string; shopCipher: string | null; shopName: string | null }

/** One sellable row (a product, or one variant of it). */
export interface ExternalProduct {
  externalId: string;            // already platform-prefixed: "tiktok:<product>:<sku>"
  name: string;
  description: string | null;
  sku: string | null;
  price: number;
  stock: number | null;
  image: string | null;          // https URL from the platform CDN
  category: string | null;
  active: boolean;
  url: string | null;            // product page on the marketplace, if known
}

export interface ProductPage { items: ExternalProduct[]; total: number | null }

export interface ExternalOrder {
  id: string;
  status: string;                // the platform's own enum value
  updatedAt: string | null;      // ISO
  items: Array<{ name: string; qty: number }>;
  tracking: string | null;
  carrier: string | null;
}

export interface Capabilities {
  /** Endpoints and fields checked against the platform's OFFICIAL docs. */
  products: boolean;
  orders: boolean;
}

export interface MarketplaceAdapter {
  platform: Platform;
  capabilities: Capabilities;
  /** What the market owner fills in (dashboard › Katalog & Order › Marketplace). */
  credentialFields: CredentialField[];
  /** Every required field present? */
  configured(app: AppCreds | null): boolean;
  authorizeUrl(state: string, redirectUrl: string, app: AppCreds): string;
  /** Callback query → tokens + which shop was authorised. */
  exchangeCode(query: Record<string, string | undefined>, redirectUrl: string, app: AppCreds): Promise<TokenSet & ShopIdentity>;
  refresh(refreshToken: string, shopId: string, app: AppCreds): Promise<TokenSet>;
  /** Every product of the shop (all pages). total = what the API says it has, for the L2 cross-check. */
  listProducts(conn: Conn): Promise<ProductPage>;
  getOrders(conn: Conn, ids: string[]): Promise<ExternalOrder[]>;
  /** Order numbers this platform uses, found in free text. */
  orderIdsIn(text: string): string[];
}

export class MarketplaceError extends Error {
  constructor(message: string, readonly kind: 'auth' | 'throttle' | 'api' | 'network' | 'config' = 'api') { super(message); }
}

export const MAX_PRODUCTS = 5000;
