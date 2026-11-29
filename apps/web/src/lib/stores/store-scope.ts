export type StorePlatform = "mercadolivre" | "shopee";

export interface StoreIdentityRef {
  platform: StorePlatform;
  seller_id: string;
  account_name: string;
}

export function buildCanonicalStoreKey(
  platform: StorePlatform | string,
  sellerId: string | number
): string {
  return `${String(platform).trim().toLowerCase()}:${String(sellerId).trim()}`;
}

export function parseCanonicalStoreKey(raw?: string | null): {
  mode: "all" | "canonical" | "name";
  platform?: StorePlatform;
  sellerId?: string;
  storeName?: string;
} {
  const clean = (raw || "").trim();
  if (!clean || clean === "all") {
    return { mode: "all" };
  }
  if (clean.startsWith("mercadolivre:")) {
    const sellerId = clean.slice("mercadolivre:".length).trim();
    if (sellerId) return { mode: "canonical", platform: "mercadolivre", sellerId };
  }
  if (clean.startsWith("shopee:")) {
    const sellerId = clean.slice("shopee:".length).trim();
    if (sellerId) return { mode: "canonical", platform: "shopee", sellerId };
  }
  return { mode: "name", storeName: clean };
}

export function matchesStoreFilter(params: {
  filterRaw?: string | null;
  orderPlatform: StorePlatform;
  orderSellerId?: string | null;
  orderStoreName?: string | null;
  accounts?: StoreIdentityRef[];
}): boolean {
  const parsed = parseCanonicalStoreKey(params.filterRaw);
  if (parsed.mode === "all") return true;

  if (parsed.mode === "canonical") {
    if (params.orderPlatform !== parsed.platform) return false;
    const cleanSeller = (params.orderSellerId || "").trim();
    if (cleanSeller && cleanSeller === parsed.sellerId) return true;

    // Compatibilidade com pedidos históricos gravados antes de preencher ml_seller_id
    if (!cleanSeller && params.accounts) {
      const targetAcc = params.accounts.find(
        (a) => a.platform === parsed.platform && a.seller_id === parsed.sellerId
      );
      if (targetAcc && params.orderStoreName === targetAcc.account_name) return true;
      const samePlatformAccounts = params.accounts.filter((a) => a.platform === parsed.platform);
      if (
        samePlatformAccounts.length === 1 &&
        samePlatformAccounts[0].seller_id === parsed.sellerId
      ) {
        return true;
      }
    }
    return false;
  }

  return (params.orderStoreName || "").trim() === parsed.storeName;
}
