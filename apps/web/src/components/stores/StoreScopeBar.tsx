"use client";

import React from "react";
import Link from "next/link";
import { Layers, Plus, ShieldCheck, Store } from "lucide-react";
import type { StoreScopeAccount } from "@/hooks/useStoreScope";

interface StoreScopeBarProps {
  stores: StoreScopeAccount[];
  selectedStore: string;
  onSelectStore: (storeKey: string) => void;
  countsByStoreKey?: Record<string, number>;
  totalConsolidatedCount?: number;
  unitLabel?: string;
  rightSlot?: React.ReactNode;
}

export function StoreScopeBar({
  stores,
  selectedStore,
  onSelectStore,
  countsByStoreKey,
  totalConsolidatedCount,
  unitLabel = "itens",
  rightSlot,
}: StoreScopeBarProps) {
  const activeStoreObj =
    selectedStore === "all"
      ? null
      : stores.find((s) => s.store_key === selectedStore || s.account_name === selectedStore) ??
        null;

  return (
    <div className="bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 shadow-2xs flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2.5">
      <div className="flex flex-wrap items-center gap-1.5">
        <span className="text-[11px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1 mr-1">
          <Store className="w-3.5 h-3.5 text-slate-600" />
          <span>Visão por Loja:</span>
        </span>

        {/* Pílula Consolidada: Todas Agrupadas */}
        <button
          type="button"
          onClick={() => onSelectStore("all")}
          className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition border cursor-pointer ${
            selectedStore === "all"
              ? "bg-slate-900 text-white border-slate-900 shadow-xs"
              : "bg-slate-50 hover:bg-slate-100 text-slate-700 border-slate-200"
          }`}
        >
          <Layers className="w-3.5 h-3.5" />
          <span>Todas Agrupadas</span>
          <span
            className={`text-[10px] px-1.5 py-0.2 rounded-full font-mono ${
              selectedStore === "all"
                ? "bg-white/20 text-white"
                : "bg-slate-200/80 text-slate-700"
            }`}
          >
            {totalConsolidatedCount !== undefined
              ? totalConsolidatedCount
              : `${stores.length} ${stores.length === 1 ? "loja" : "lojas"}`}
          </span>
        </button>

        {/* Pílulas Individuais de Cada Loja Conectada */}
        {stores.map((store) => {
          const isSelected =
            selectedStore === store.store_key || selectedStore === store.account_name;
          const isMl = store.platform === "mercadolivre";
          const count = countsByStoreKey?.[store.store_key];
          const needsReauth = store.status === "reauth_required";

          return (
            <button
              key={store.store_key}
              type="button"
              onClick={() => onSelectStore(store.store_key)}
              title={`${store.account_name} (${isMl ? "Mercado Livre" : "Shopee"} #${store.seller_id})`}
              className={`px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 transition border cursor-pointer ${
                isSelected
                  ? isMl
                    ? "bg-amber-400/95 text-slate-950 border-amber-500 shadow-xs"
                    : "bg-[#EE4D2D] text-white border-[#D73211] shadow-xs"
                  : "bg-white hover:bg-slate-50 text-slate-800 border-slate-200"
              }`}
            >
              <span
                className={`w-4 h-4 rounded-full flex items-center justify-center text-[8px] font-black shrink-0 ${
                  isMl
                    ? "bg-[#FFE600] text-slate-950 border border-amber-500/60"
                    : isSelected
                    ? "bg-white text-[#EE4D2D]"
                    : "bg-[#EE4D2D] text-white"
                }`}
              >
                {isMl ? "ML" : "S"}
              </span>
              <span className="max-w-[180px] truncate">{store.account_name}</span>
              {count !== undefined && (
                <span
                  className={`text-[10px] px-1.5 py-0.2 rounded-full font-mono ${
                    isSelected
                      ? isMl
                        ? "bg-slate-950/15 text-slate-950"
                        : "bg-white/20 text-white"
                      : "bg-slate-100 text-slate-600"
                  }`}
                >
                  {count}
                </span>
              )}
              {needsReauth && (
                <span
                  className="w-2 h-2 rounded-full bg-red-500 shrink-0"
                  title="Reautorização pendente"
                />
              )}
            </button>
          );
        })}

        <Link
          href="/configuracoes?tab=marketplaces"
          className="px-2.5 py-1.5 rounded-lg text-[11px] font-semibold text-slate-500 hover:text-sky-700 hover:bg-sky-50 border border-dashed border-slate-300 hover:border-sky-300 flex items-center gap-1 transition"
          title="Cadastrar ou configurar lojas do Mercado Livre e Shopee"
        >
          <Plus className="w-3 h-3" />
          <span>Nova Loja</span>
        </Link>
      </div>

      <div className="flex flex-wrap items-center gap-2 shrink-0">
        {activeStoreObj ? (
          <span className="text-[11px] px-2.5 py-1 rounded-md bg-emerald-50 text-emerald-800 border border-emerald-200 font-semibold flex items-center gap-1.5">
            <ShieldCheck className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            <span>
              Isolado: <strong>{activeStoreObj.account_name}</strong>
              {countsByStoreKey?.[activeStoreObj.store_key] !== undefined
                ? ` (${countsByStoreKey[activeStoreObj.store_key]} ${unitLabel})`
                : ""}
            </span>
          </span>
        ) : (
          <span className="text-[11px] px-2.5 py-1 rounded-md bg-slate-100 text-slate-700 border border-slate-200 font-medium">
            Modo Consolidado ({stores.length} {stores.length === 1 ? "loja" : "lojas"})
          </span>
        )}
        {rightSlot}
      </div>
    </div>
  );
}
