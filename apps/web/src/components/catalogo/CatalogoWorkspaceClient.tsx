"use client";

import React, { useMemo } from "react";
import Link from "next/link";
import {
  ArrowRight,
  Boxes,
  Database,
  Eye,
  Flame,
  Layers,
  Percent,
  TrendingUp,
  Zap,
} from "lucide-react";
import type { GroupedFamilyProduct } from "@/lib/catalogo/mlGroupingEngine";
import type { MlCatalogKpis } from "@/types/ml-catalog";
import { useStoreScope, type StoreScopeAccount } from "@/hooks/useStoreScope";
import { StoreScopeBar } from "@/components/stores/StoreScopeBar";
import { SyncMyListingsButton } from "./SyncMyListingsButton";
import { MyListingsTable } from "./MyListingsTable";

interface CatalogoWorkspaceClientProps {
  families: GroupedFamilyProduct[];
  stores: StoreScopeAccount[];
  migrationRequired: boolean;
}

function computeCatalogKpisForFamilies(list: GroupedFamilyProduct[]): MlCatalogKpis {
  const allOptions = list.flatMap((f) => f.variations.flatMap((v) => v.sellingOptions));
  const totalVisits7d = allOptions.reduce((acc, o) => acc + o.visits, 0);
  const totalSales7d = allOptions.reduce((acc, o) => acc + o.sales7d, 0);
  const totalSales30d = allOptions.reduce((acc, o) => acc + o.sales30d, 0);

  return {
    totalFamilies: list.length,
    totalVariations: list.reduce((acc, f) => acc + f.variations.length, 0),
    totalSaleOptions: allOptions.length,
    totalStock: list.reduce((acc, f) => acc + f.totalStock, 0),
    totalVisits7d,
    totalSales7d,
    totalSales30d,
    overallConversion7d:
      totalVisits7d > 0 ? Number(((totalSales7d / totalVisits7d) * 100).toFixed(1)) : 0,
    avgNetReceive:
      allOptions.length > 0
        ? allOptions.reduce((acc, o) => acc + o.netAmount, 0) / allOptions.length
        : 0,
  };
}

export function CatalogoWorkspaceClient({
  families,
  stores,
  migrationRequired,
}: CatalogoWorkspaceClientProps) {
  const { selectedStore, setSelectedStore } = useStoreScope(stores);

  const countsByStoreKey = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const s of stores) {
      counts[s.store_key] = 0;
    }
    for (const fam of families) {
      if (fam.storeKey) {
        counts[fam.storeKey] = (counts[fam.storeKey] ?? 0) + 1;
      } else if (fam.platform) {
        const samePlat = stores.filter((s) => s.platform === fam.platform);
        if (samePlat.length === 1) {
          counts[samePlat[0].store_key] = (counts[samePlat[0].store_key] ?? 0) + 1;
        }
      }
    }
    return counts;
  }, [families, stores]);

  const scopedFamilies = useMemo(() => {
    if (selectedStore === "all") return families;
    const activeObj = stores.find(
      (s) => s.store_key === selectedStore || s.account_name === selectedStore
    );
    if (!activeObj) return families;

    const samePlatformCount = stores.filter((s) => s.platform === activeObj.platform).length;

    return families.filter((f) => {
      if (f.storeKey) return f.storeKey === activeObj.store_key;
      if (f.sellerId) {
        return f.platform === activeObj.platform && f.sellerId === activeObj.seller_id;
      }
      // Compatibilidade para anúncios antigos quando havia apenas 1 loja na plataforma
      if (samePlatformCount === 1 && f.platform === activeObj.platform) return true;
      return f.storeName === activeObj.account_name;
    });
  }, [families, selectedStore, stores]);

  const kpis = useMemo(() => computeCatalogKpisForFamilies(scopedFamilies), [scopedFamilies]);

  const activeStoreObj = useMemo(
    () =>
      selectedStore === "all"
        ? null
        : stores.find((s) => s.store_key === selectedStore || s.account_name === selectedStore) ??
          null,
    [selectedStore, stores]
  );

  const shopeeStores = useMemo(
    () => stores.filter((s) => s.platform === "shopee"),
    [stores]
  );

  return (
    <div className="max-w-[1650px] mx-auto space-y-4">
      {/* Barra Fixa Multi-Loja (Lembra última seleção + Isolamento Estrito ou Visão Consolidada) */}
      <StoreScopeBar
        stores={stores}
        selectedStore={selectedStore}
        onSelectStore={setSelectedStore}
        countsByStoreKey={countsByStoreKey}
        totalConsolidatedCount={families.length}
        unitLabel="anúncios"
      />

      {/* Header e Ações */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-base font-bold text-slate-900 tracking-tight flex items-center gap-2">
            <Boxes className="w-5 h-5 text-sky-600" />
            <span>
              Gestão de Anúncios & Catálogo{" "}
              {activeStoreObj ? `— ${activeStoreObj.account_name}` : "— Todas as Lojas"}
            </span>
          </h1>
          <p className="text-xs text-slate-500">
            Organização em 3 níveis (Família → Variações / SKU → Opções de Venda) com isolamento
            estrito por loja ou consolidação multi-canal.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <SyncMyListingsButton
            selectedStore={selectedStore}
            selectedStoreLabel={activeStoreObj?.account_name ?? null}
            shopeeAccounts={shopeeStores}
          />
          <Link
            href="/inteligencia"
            className="px-3 py-1.5 text-xs font-semibold bg-sky-600 hover:bg-sky-700 text-white rounded flex items-center gap-1.5 shadow-2xs transition-colors"
          >
            <Zap className="w-3.5 h-3.5" />
            Inteligência de Negócios & Concorrentes →
          </Link>
        </div>
      </div>

      {migrationRequired && (
        <div className="bg-amber-50 border border-amber-300 rounded p-3 flex items-start gap-2.5 text-xs text-amber-900">
          <Database className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <span className="font-bold">Migration SQL pendente no Supabase: </span>
            <span>
              Execute{" "}
              <code className="px-1 py-0.5 bg-amber-100 rounded font-mono text-[11px]">
                20261129170000_multi_store_ml_and_shopee_erp.sql
              </code>{" "}
              no SQL Editor do Supabase para habilitar todas as tabelas multi-loja.
            </span>
          </div>
        </div>
      )}

      {/* Cards de Métricas Isolados pela Loja Ativa (ou Somados em Todas Agrupadas) */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="bg-white border border-[#E2E8F0] p-3 rounded shadow-2xs">
          <div className="text-[11px] font-medium text-slate-500 flex items-center gap-1">
            <Boxes className="w-3.5 h-3.5 text-sky-600" />
            Anúncios Principais
          </div>
          <div className="text-xl font-bold text-slate-900 mt-1">{kpis.totalFamilies}</div>
          <div className="text-[10px] text-slate-500 mt-0.5">
            {kpis.totalVariations} variações • {kpis.totalSaleOptions} opções
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] p-3 rounded shadow-2xs">
          <div className="text-[11px] font-medium text-slate-500 flex items-center gap-1">
            <Layers className="w-3.5 h-3.5 text-amber-600" />
            Variações & Estoque
          </div>
          <div className="text-xl font-bold text-slate-900 mt-1">
            {kpis.totalVariations}{" "}
            <span className="text-xs font-normal text-slate-500">var.</span>
          </div>
          <div className="text-[10px] text-slate-500 mt-0.5">
            Estoque real: {kpis.totalStock.toLocaleString("pt-BR")} un.
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] p-3 rounded shadow-2xs">
          <div className="text-[11px] font-medium text-slate-500 flex items-center gap-1">
            <Eye className="w-3.5 h-3.5 text-slate-600" />
            Visitas (Últimos 7d)
          </div>
          <div className="text-xl font-bold text-slate-900 mt-1">
            {kpis.totalVisits7d.toLocaleString("pt-BR")}
          </div>
          <div className="text-[10px] text-emerald-600 font-semibold mt-0.5">
            {activeStoreObj ? `Exclusivo ${activeStoreObj.account_name}` : "Soma das lojas"}
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] p-3 rounded shadow-2xs">
          <div className="text-[11px] font-medium text-slate-500 flex items-center gap-1">
            <TrendingUp className="w-3.5 h-3.5 text-emerald-600" />
            Vendas Últimos 7d / 30d
          </div>
          <div className="text-xl font-bold text-slate-900 mt-1">
            {kpis.totalSales7d.toLocaleString("pt-BR")}{" "}
            <span className="text-xs font-medium text-slate-400">
              / {kpis.totalSales30d.toLocaleString("pt-BR")} un.
            </span>
          </div>
          <div className="text-[10px] text-emerald-700 font-semibold mt-0.5">
            Unidades vendidas da seleção
          </div>
        </div>

        <div className="bg-white border border-emerald-200 bg-emerald-50/20 p-3 rounded shadow-2xs">
          <div className="text-[11px] font-medium text-emerald-800 flex items-center gap-1">
            <Percent className="w-3.5 h-3.5 text-emerald-600" />
            Conversão Média (7d)
          </div>
          <div className="text-xl font-bold text-emerald-900 mt-1">
            {kpis.overallConversion7d.toFixed(1).replace(".", ",")}%
          </div>
          <div className="text-[10px] text-emerald-700 font-semibold mt-0.5">
            Vendas 7d ÷ Visitas 7d
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] p-3 rounded shadow-2xs">
          <div className="text-[11px] font-medium text-slate-500 flex items-center gap-1">
            <Flame className="w-3.5 h-3.5 text-sky-600" />
            Você Recebe (Médio)
          </div>
          <div className="text-xl font-bold text-slate-900 mt-1">
            R$ {kpis.avgNetReceive.toFixed(2).replace(".", ",")}
          </div>
          <div className="text-[10px] text-slate-500 mt-0.5">
            Líquido médio pós-tarifas
          </div>
        </div>
      </div>

      {/* Banner Informativo */}
      <div className="bg-sky-50/60 border border-sky-200 rounded p-3 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs">
        <div className="flex items-center gap-2.5">
          <span className="p-1.5 bg-sky-100 rounded text-sky-700 shrink-0">
            <Zap className="w-4 h-4" />
          </span>
          <div>
            <span className="font-bold text-sky-900">Isolamento Garantido por Loja:</span>
            <span className="text-sky-700 ml-1">
              Selecione qualquer pílula no topo para auditar os anúncios apenas daquela loja (ML 1,
              ML 2 ou Shopee) ou clique em <strong>Todas Agrupadas</strong> para visão geral.
            </span>
          </div>
        </div>
        <Link
          href="/inteligencia"
          className="text-xs font-semibold text-sky-700 hover:text-sky-900 bg-white border border-sky-300 px-3 py-1 rounded shrink-0 flex items-center gap-1 hover:bg-sky-50 transition-colors"
        >
          Abrir Inteligência de Negócios <ArrowRight className="w-3.5 h-3.5" />
        </Link>
      </div>

      {/* TABELA HIERÁRQUICA */}
      <div className="bg-white border border-[#E2E8F0] rounded shadow-2xs overflow-hidden">
        <MyListingsTable
          families={scopedFamilies}
          totalSaleOptions={kpis.totalSaleOptions}
        />
      </div>
    </div>
  );
}
