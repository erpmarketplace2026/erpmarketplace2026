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
  const activeSaleOptions = allOptions.filter((o) => o.status === "active").length;
  const pausedSaleOptions = allOptions.length - activeSaleOptions;
  const pendingActionOptions = allOptions.filter(
    (o) =>
      o.status === "under_review" ||
      o.status === "inactive" ||
      o.status === "payment_required" ||
      Boolean(o.subStatus && o.subStatus.includes("waiting_for_patch")) ||
      o.objectivesCount > 0
  ).length;
  const totalVisits7d = allOptions.reduce((acc, o) => acc + o.visits, 0);
  const totalSales7d = allOptions.reduce((acc, o) => acc + o.sales7d, 0);
  const totalUnits7d = allOptions.reduce((acc, o) => acc + (o.units7d ?? o.sales7d), 0);
  const totalSales30d = allOptions.reduce((acc, o) => acc + o.sales30d, 0);

  const activeForAvg =
    activeSaleOptions > 0
      ? allOptions.filter((o) => o.status === "active")
      : allOptions;

  return {
    totalFamilies: list.length,
    totalVariations: list.reduce((acc, f) => acc + f.variations.length, 0),
    totalSaleOptions: allOptions.length,
    activeSaleOptions,
    pausedSaleOptions,
    pendingActionOptions,
    totalStock: list.reduce((acc, f) => acc + f.totalStock, 0),
    totalVisits7d,
    totalSales7d,
    totalUnits7d,
    totalSales30d,
    overallConversion7d:
      totalVisits7d > 0 ? Number(((totalSales7d / totalVisits7d) * 100).toFixed(1)) : 0,
    avgNetReceive:
      activeForAvg.length > 0
        ? activeForAvg.reduce((acc, o) => acc + o.netAmount, 0) / activeForAvg.length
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
      const famOptionsCount = fam.variations.reduce(
        (acc, v) => acc + v.sellingOptions.length,
        0
      );
      if (fam.storeKey) {
        counts[fam.storeKey] = (counts[fam.storeKey] ?? 0) + famOptionsCount;
      } else if (fam.platform) {
        const samePlat = stores.filter((s) => s.platform === fam.platform);
        if (samePlat.length === 1) {
          counts[samePlat[0].store_key] =
            (counts[samePlat[0].store_key] ?? 0) + famOptionsCount;
        }
      }
    }
    return counts;
  }, [families, stores]);

  const totalAllOptionsCount = useMemo(
    () =>
      families.reduce(
        (acc, f) =>
          acc + f.variations.reduce((vAcc, v) => vAcc + v.sellingOptions.length, 0),
        0
      ),
    [families]
  );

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
    <div className="max-w-[1680px] mx-auto space-y-4">
      <StoreScopeBar
        stores={stores}
        selectedStore={selectedStore}
        onSelectStore={setSelectedStore}
        countsByStoreKey={countsByStoreKey}
        totalConsolidatedCount={totalAllOptionsCount}
        unitLabel="anúncios"
      />

      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
        <div>
          <h1 className="text-base font-bold text-slate-900 tracking-tight flex items-center gap-2">
            <Boxes className="w-5 h-5 text-[#3483FA]" />
            <span>
              Gestão de Anúncios & Catálogo{" "}
              {activeStoreObj ? `— ${activeStoreObj.account_name}` : "— Todas as Lojas"}
            </span>
          </h1>
          <p className="text-xs text-slate-500">
            Espelho fiel da Central de Vendedores do Mercado Livre (Clássico + Premium, Visitas 7d,
            Qualidade, Experiência e Atacado).
          </p>
        </div>
        <div className="flex flex-wrap items-start gap-2">
          <SyncMyListingsButton
            selectedStore={selectedStore}
            selectedStoreLabel={activeStoreObj?.account_name ?? null}
            shopeeAccounts={shopeeStores}
          />
          <Link
            href="/inteligencia"
            className="px-3 py-1.5 text-xs font-semibold bg-[#3483FA] hover:bg-[#2968C8] text-white rounded flex items-center gap-1.5 shadow-2xs transition-colors"
          >
            <Zap className="w-3.5 h-3.5" />
            Inteligência & Buybox →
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
                20261201110000_ml_catalog_exact_parity.sql
              </code>{" "}
              no SQL Editor do Supabase para habilitar todas as colunas dedicadas de paridade ML.
            </span>
          </div>
        </div>
      )}

      {/* Cards de Métricas */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
        <div className="bg-white border border-[#E2E8F0] p-3 rounded shadow-2xs">
          <div className="text-[11px] font-medium text-slate-500 flex items-center gap-1">
            <Boxes className="w-3.5 h-3.5 text-[#3483FA]" />
            Total de Anúncios (MLBs)
          </div>
          <div className="text-xl font-bold text-slate-900 mt-1">
            {kpis.totalSaleOptions.toLocaleString("pt-BR")}
          </div>
          <div className="text-[10px] text-slate-500 mt-0.5">
            <span className="text-emerald-700 font-semibold">
              {kpis.activeSaleOptions.toLocaleString("pt-BR")} ativos
            </span>{" "}
            • {kpis.pausedSaleOptions.toLocaleString("pt-BR")} pausados
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] p-3 rounded shadow-2xs">
          <div className="text-[11px] font-medium text-slate-500 flex items-center gap-1">
            <Layers className="w-3.5 h-3.5 text-amber-600" />
            Produtos / Estoque Depósito
          </div>
          <div className="text-xl font-bold text-slate-900 mt-1">
            {kpis.totalFamilies.toLocaleString("pt-BR")}{" "}
            <span className="text-xs font-normal text-slate-500">
              ({kpis.totalVariations.toLocaleString("pt-BR")} var.)
            </span>
          </div>
          <div className="text-[10px] text-slate-600 font-medium mt-0.5">
            Depósito: {kpis.totalStock.toLocaleString("pt-BR")} un.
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
            {activeStoreObj ? `Loja ${activeStoreObj.account_name}` : "Soma real das lojas"}
          </div>
        </div>

        <div className="bg-white border border-[#E2E8F0] p-3 rounded shadow-2xs">
          <div className="text-[11px] font-medium text-slate-500 flex items-center gap-1">
            <TrendingUp className="w-3.5 h-3.5 text-emerald-600" />
            Vendas Pagas (Últ. 7d)
          </div>
          <div className="text-xl font-bold text-slate-900 mt-1">
            {kpis.totalSales7d.toLocaleString("pt-BR")}{" "}
            <span className="text-xs font-medium text-slate-400">vendas</span>
          </div>
          <div className="text-[10px] text-emerald-700 font-semibold mt-0.5">
            {kpis.totalUnits7d.toLocaleString("pt-BR")} un. em 7d •{" "}
            {kpis.totalSales30d.toLocaleString("pt-BR")} vendas (30d)
          </div>
        </div>

        <div className="bg-white border border-emerald-200 bg-emerald-50/20 p-3 rounded shadow-2xs">
          <div className="text-[11px] font-medium text-emerald-800 flex items-center gap-1">
            <Percent className="w-3.5 h-3.5 text-emerald-600" />
            Conversão (Últ. 7d)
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
            <Flame className="w-3.5 h-3.5 text-[#3483FA]" />
            Você Recebe (Médio)
          </div>
          <div className="text-xl font-bold text-slate-900 mt-1">
            R$ {kpis.avgNetReceive.toFixed(2).replace(".", ",")}
          </div>
          <div className="text-[10px] text-slate-500 mt-0.5">
            Líquido médio dos ativos
          </div>
        </div>
      </div>

      {/* Banner Informativo */}
      <div className="bg-sky-50/60 border border-sky-200 rounded p-2.5 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-xs">
        <div className="flex items-center gap-2">
          <span className="p-1 bg-sky-100 rounded text-[#3483FA] shrink-0">
            <Zap className="w-3.5 h-3.5" />
          </span>
          <span className="text-slate-700">
            <strong className="text-slate-900">Paridade Mercado Livre Ativa:</strong> produtos de
            variação única são exibidos de forma direta e compacta (Clássico + Premium empilhados),
            e famílias com múltiplas variações abrem em sub-anúncios.
          </span>
        </div>
        <Link
          href="/inteligencia"
          className="text-xs font-semibold text-[#3483FA] hover:text-sky-900 bg-white border border-sky-300 px-2.5 py-1 rounded shrink-0 flex items-center gap-1 hover:bg-sky-50 transition-colors"
        >
          Comparador de Concorrentes <ArrowRight className="w-3.5 h-3.5" />
        </Link>
      </div>

      {/* TABELA NO PADRÃO CENTRAL DE VENDEDORES DO MERCADO LIVRE */}
      <div className="bg-white border border-[#E2E8F0] rounded shadow-2xs overflow-hidden">
        <MyListingsTable
          families={scopedFamilies}
          totalSaleOptions={kpis.totalSaleOptions}
        />
      </div>
    </div>
  );
}
