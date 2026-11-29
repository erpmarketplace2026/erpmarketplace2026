"use client";

import { useCallback, useEffect, useState } from "react";

export interface StoreScopeAccount {
  id: string;
  platform: "mercadolivre" | "shopee";
  store_key: string;
  seller_id: string;
  account_name: string;
  status?: "online" | "expired" | "reauth_required";
}

const STORAGE_KEY = "erp_active_store_scope_v1";
const SYNC_EVENT = "erp:store-scope-changed";

/**
 * Hook global do ERP para manter e lembrar a loja selecionada ("all" = Todas Agrupadas,
 * ou chave canônica `mercadolivre:<seller_id>` / `shopee:<shop_id>`).
 */
export function useStoreScope(availableStores?: StoreScopeAccount[]) {
  const [selectedStore, setSelectedStoreState] = useState<string>("all");
  const [hydrated, setHydrated] = useState<boolean>(false);

  useEffect(() => {
    try {
      const saved = window.localStorage.getItem(STORAGE_KEY);
      if (saved && saved.trim()) {
        setSelectedStoreState(saved.trim());
      }
    } catch {
      // Ignore storage errors
    } finally {
      setHydrated(true);
    }

    const onExternalChange = (ev: Event) => {
      const custom = ev as CustomEvent<string>;
      if (typeof custom.detail === "string" && custom.detail.trim()) {
        setSelectedStoreState(custom.detail.trim());
      }
    };
    window.addEventListener(SYNC_EVENT, onExternalChange);
    return () => window.removeEventListener(SYNC_EVENT, onExternalChange);
  }, []);

  // Se a loja salva não existir mais na lista de lojas ativas carregadas, volta com segurança para "all"
  useEffect(() => {
    if (!hydrated || !availableStores || availableStores.length === 0) return;
    if (selectedStore === "all") return;

    const exists = availableStores.some(
      (s) => s.store_key === selectedStore || s.account_name === selectedStore
    );
    if (!exists) {
      setSelectedStoreState("all");
      try {
        window.localStorage.setItem(STORAGE_KEY, "all");
      } catch {
        // Ignore
      }
    } else {
      // Normaliza eventual nome legado salvo para o store_key canônico
      const byName = availableStores.find(
        (s) => s.store_key !== selectedStore && s.account_name === selectedStore
      );
      if (byName) {
        setSelectedStoreState(byName.store_key);
        try {
          window.localStorage.setItem(STORAGE_KEY, byName.store_key);
        } catch {
          // Ignore
        }
      }
    }
  }, [hydrated, availableStores, selectedStore]);

  const setSelectedStore = useCallback((nextStore: string) => {
    const clean = nextStore?.trim() || "all";
    setSelectedStoreState(clean);
    try {
      window.localStorage.setItem(STORAGE_KEY, clean);
      window.dispatchEvent(new CustomEvent(SYNC_EVENT, { detail: clean }));
    } catch {
      // Ignore storage errors
    }
  }, []);

  return {
    selectedStore,
    setSelectedStore,
    hydrated,
  };
}
