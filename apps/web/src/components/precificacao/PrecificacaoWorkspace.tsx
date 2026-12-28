"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  Calculator,
  CheckCircle2,
  Link2,
  ShieldCheck,
  Sliders,
  TrendingDown,
} from "lucide-react";
import { Header } from "@/components/layout/Header";
import { StoreScopeBar } from "@/components/stores/StoreScopeBar";
import { useStoreScope, type StoreScopeAccount } from "@/hooks/useStoreScope";
import type { PricingOrgSettings } from "@/lib/pricing/feature-flag";
import type {
  PricingListingRowDto,
  SemaphoreColor,
} from "@/lib/pricing/pricing-repository";
import {
  apiListFeeRules,
  apiListFormulas,
  apiListPricingListings,
  apiListProfiles,
  type PricingFormulaRecordDto,
  type PricingMarketplaceFeeRuleRowDto,
  type PricingPermissionsDto,
  type PricingProfileRecordDto,
} from "@/lib/pricing/pricing-client";
import { CodeLinksDeParaTab } from "./CodeLinksDeParaTab";
import { ListingsAndSimulatorTab } from "./ListingsAndSimulatorTab";
import { ListingSimulationDrawer } from "./ListingSimulationDrawer";
import { ProfilesAndFormulasTab } from "./ProfilesAndFormulasTab";

interface PrecificacaoWorkspaceProps {
  initialSettings: PricingOrgSettings;
  initialPermissions: PricingPermissionsDto;
}

type PricingMainTab = "listings" | "profiles_formulas" | "code_links";

export function PrecificacaoWorkspace({
  initialSettings,
  initialPermissions,
}: PrecificacaoWorkspaceProps) {
  const [activeTab, setActiveTab] = useState<PricingMainTab>("listings");

  const [stores, setStores] = useState<StoreScopeAccount[]>([]);
  const { selectedStore, setSelectedStore } = useStoreScope(stores);

  const [profiles, setProfiles] = useState<PricingProfileRecordDto[]>([]);
  const [formulas, setFormulas] = useState<PricingFormulaRecordDto[]>([]);
  const [feeRules, setFeeRules] = useState<PricingMarketplaceFeeRuleRowDto[]>([]);

  const [listings, setListings] = useState<PricingListingRowDto[]>([]);
  const [loadingListings, setLoadingListings] = useState<boolean>(true);
  const [listingsError, setListingsError] = useState<string | null>(null);
  const [pagination, setPagination] = useState({
    page: 1,
    pageSize: 50,
    totalItems: 0,
    totalPages: 1,
  });
  const [summary, setSummary] = useState({
    total: 0,
    green: 0,
    yellow: 0,
    red: 0,
    loss: 0,
    pending: 0,
    variationPendingCount: 0,
  });

  // Filtros server-side da listagem
  const [platformFilter, setPlatformFilter] = useState<
    "all" | "mercadolivre" | "shopee"
  >("all");
  const [semaphoreFilter, setSemaphoreFilter] = useState<"all" | SemaphoreColor>(
    "all"
  );
  const [onlyPending, setOnlyPending] = useState<boolean>(false);
  const [profileFilter, setProfileFilter] = useState<string>("");
  const [searchInput, setSearchInput] = useState<string>("");
  const [debouncedQuery, setDebouncedQuery] = useState<string>("");

  // Drawer de simulação do anúncio selecionado
  const [activeSimulatorRow, setActiveSimulatorRow] =
    useState<PricingListingRowDto | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 280);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const loadMetadata = useCallback(async () => {
    try {
      const [profRes, formRes, rulesRes] = await Promise.all([
        apiListProfiles(),
        apiListFormulas(),
        apiListFeeRules(),
      ]);
      setProfiles(profRes.profiles ?? []);
      setFormulas(formRes.formulas ?? []);
      setFeeRules(rulesRes.rules ?? []);
    } catch {
      // Erros específicos tratados nas sub-abas
    }
  }, []);

  const loadListings = useCallback(
    async (targetPage = pagination.page, targetPageSize = pagination.pageSize) => {
      setLoadingListings(true);
      setListingsError(null);
      try {
        const data = await apiListPricingListings({
          page: targetPage,
          pageSize: targetPageSize,
          store: selectedStore,
          platform: platformFilter,
          q: debouncedQuery,
          semaphore: semaphoreFilter,
          onlyPending,
          profileId: profileFilter || undefined,
        });

        setListings(data.items ?? []);
        setPagination(data.pagination);
        setSummary(data.summary);
        setStores(
          (data.accounts ?? []).map((a) => ({
            id: a.id,
            platform: a.platform,
            seller_id: a.seller_id,
            account_name: a.account_name,
            store_key: a.store_key,
          }))
        );

        // Se o drawer estiver aberto, sincroniza a linha atualizada sem fechá-lo
        setActiveSimulatorRow((prev) => {
          if (!prev) return null;
          return (
            (data.items ?? []).find(
              (it) => it.canonicalListingKey === prev.canonicalListingKey
            ) ?? prev
          );
        });
      } catch (err) {
        setListingsError(
          err instanceof Error
            ? err.message
            : "Erro ao consultar anúncios de precificação."
        );
      } finally {
        setLoadingListings(false);
      }
    },
    [
      pagination.page,
      pagination.pageSize,
      selectedStore,
      platformFilter,
      debouncedQuery,
      semaphoreFilter,
      onlyPending,
      profileFilter,
    ]
  );

  useEffect(() => {
    loadMetadata();
  }, [loadMetadata]);

  useEffect(() => {
    loadListings(1, pagination.pageSize);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    selectedStore,
    platformFilter,
    debouncedQuery,
    semaphoreFilter,
    onlyPending,
    profileFilter,
  ]);

  const handleRefreshAll = async () => {
    await Promise.all([
      loadMetadata(),
      loadListings(pagination.page, pagination.pageSize),
    ]);
  };

  return (
    <div className="min-h-screen flex flex-col bg-[#F4F6F8]">
      <Header platformName="Precificação & Margem de Contribuição" />

      <main className="flex-1 p-4 md:p-5 space-y-4 max-w-[1600px] w-full mx-auto">
        {/* Barra Multi-Loja Global do ERP */}
        <StoreScopeBar
          stores={stores}
          selectedStore={selectedStore}
          onSelectStore={(nextStore) => setSelectedStore(nextStore)}
          totalConsolidatedCount={summary.total}
          unitLabel="opções"
          rightSlot={
            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-sky-50 border border-sky-200 text-sky-900 text-[11px] font-bold">
              <ShieldCheck className="w-3.5 h-3.5 text-sky-700" />
              <span>Simulação somente leitura (zero escrita em ML/Shopee)</span>
            </span>
          }
        />

        {/* Strip de KPIs do Semáforo (Clicáveis para Filtrar Rápido) */}
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
          <button
            type="button"
            onClick={() => {
              setActiveTab("listings");
              setSemaphoreFilter("all");
              setOnlyPending(false);
            }}
            className={`text-left p-3 rounded-xl border bg-white shadow-2xs transition ${
              semaphoreFilter === "all" && !onlyPending
                ? "border-slate-900 ring-1 ring-slate-900"
                : "border-slate-200 hover:border-slate-300"
            }`}
          >
            <span className="text-[10px] font-bold uppercase text-slate-500 block">
              Total Precificável
            </span>
            <strong className="text-lg font-black text-slate-900 font-mono">
              {summary.total}
            </strong>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab("listings");
              setSemaphoreFilter("green");
              setOnlyPending(false);
            }}
            className={`text-left p-3 rounded-xl border bg-white shadow-2xs transition ${
              semaphoreFilter === "green"
                ? "border-emerald-600 ring-1 ring-emerald-600"
                : "border-slate-200 hover:border-emerald-300"
            }`}
          >
            <span className="text-[10px] font-bold uppercase text-emerald-700 flex items-center gap-1">
              <CheckCircle2 className="w-3 h-3" />
              Verde (&gt; {initialSettings.semaphore_yellow_max_pct}%)
            </span>
            <strong className="text-lg font-black text-emerald-800 font-mono">
              {summary.green}
            </strong>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab("listings");
              setSemaphoreFilter("yellow");
              setOnlyPending(false);
            }}
            className={`text-left p-3 rounded-xl border bg-white shadow-2xs transition ${
              semaphoreFilter === "yellow"
                ? "border-amber-500 ring-1 ring-amber-500"
                : "border-slate-200 hover:border-amber-300"
            }`}
          >
            <span className="text-[10px] font-bold uppercase text-amber-700 block">
              Amarelo ({initialSettings.semaphore_red_max_pct}%–
              {initialSettings.semaphore_yellow_max_pct}%)
            </span>
            <strong className="text-lg font-black text-amber-800 font-mono">
              {summary.yellow}
            </strong>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab("listings");
              setSemaphoreFilter("red");
              setOnlyPending(false);
            }}
            className={`text-left p-3 rounded-xl border bg-white shadow-2xs transition ${
              semaphoreFilter === "red"
                ? "border-orange-600 ring-1 ring-orange-600"
                : "border-slate-200 hover:border-orange-300"
            }`}
          >
            <span className="text-[10px] font-bold uppercase text-orange-700 block">
              Vermelho (&lt; {initialSettings.semaphore_red_max_pct}%)
            </span>
            <strong className="text-lg font-black text-orange-800 font-mono">
              {summary.red}
            </strong>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab("listings");
              setSemaphoreFilter("loss");
              setOnlyPending(false);
            }}
            className={`text-left p-3 rounded-xl border bg-white shadow-2xs transition ${
              semaphoreFilter === "loss"
                ? "border-rose-600 ring-1 ring-rose-600"
                : "border-slate-200 hover:border-rose-300"
            }`}
          >
            <span className="text-[10px] font-bold uppercase text-rose-700 flex items-center gap-1">
              <TrendingDown className="w-3 h-3" />
              Prejuízo
            </span>
            <strong className="text-lg font-black text-rose-800 font-mono">
              {summary.loss}
            </strong>
          </button>

          <button
            type="button"
            onClick={() => {
              setActiveTab("listings");
              setSemaphoreFilter("pending");
              setOnlyPending(true);
            }}
            className={`text-left p-3 rounded-xl border bg-white shadow-2xs transition ${
              semaphoreFilter === "pending" || onlyPending
                ? "border-slate-700 ring-1 ring-slate-700"
                : "border-slate-200 hover:border-slate-400"
            }`}
          >
            <span className="text-[10px] font-bold uppercase text-slate-600 flex items-center gap-1">
              <AlertTriangle className="w-3 h-3 text-amber-500" />
              Pendentes Custo/IPI
            </span>
            <strong className="text-lg font-black text-slate-800 font-mono">
              {summary.pending}
            </strong>
          </button>
        </div>

        {/* Navegação das 3 Sub-Abas do Módulo */}
        <div className="bg-white border border-slate-200 rounded-xl px-3 pt-2 flex flex-wrap items-center gap-1 shadow-2xs">
          <button
            type="button"
            onClick={() => setActiveTab("listings")}
            className={`px-4 py-2 text-xs font-bold border-b-2 flex items-center gap-2 transition ${
              activeTab === "listings"
                ? "border-sky-600 text-sky-800"
                : "border-transparent text-slate-500 hover:text-slate-900"
            }`}
          >
            <Calculator className="w-3.5 h-3.5" />
            <span>Anúncios &amp; Simulador Bidirecional</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("profiles_formulas")}
            className={`px-4 py-2 text-xs font-bold border-b-2 flex items-center gap-2 transition ${
              activeTab === "profiles_formulas"
                ? "border-sky-600 text-sky-800"
                : "border-transparent text-slate-500 hover:text-slate-900"
            }`}
          >
            <Sliders className="w-3.5 h-3.5" />
            <span>Perfis, Fórmulas AST &amp; Faixas ({profiles.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab("code_links")}
            className={`px-4 py-2 text-xs font-bold border-b-2 flex items-center gap-2 transition ${
              activeTab === "code_links"
                ? "border-sky-600 text-sky-800"
                : "border-transparent text-slate-500 hover:text-slate-900"
            }`}
          >
            <Link2 className="w-3.5 h-3.5" />
            <span>Vínculos de Código (De-Para Protheus / ML / Shopee)</span>
          </button>
        </div>

        {/* Conteúdo da Sub-Aba Ativa */}
        {activeTab === "listings" && (
          <ListingsAndSimulatorTab
            items={listings}
            loading={loadingListings}
            error={listingsError}
            pagination={pagination}
            profiles={profiles}
            staleThresholdHours={initialSettings.stale_sync_threshold_hours}
            platformFilter={platformFilter}
            semaphoreFilter={semaphoreFilter}
            onlyPending={onlyPending}
            profileFilter={profileFilter}
            searchQuery={searchInput}
            onChangePlatform={setPlatformFilter}
            onChangeSemaphore={setSemaphoreFilter}
            onChangeOnlyPending={setOnlyPending}
            onChangeProfileFilter={setProfileFilter}
            onChangeSearch={setSearchInput}
            onChangePage={(p) => loadListings(p, pagination.pageSize)}
            onChangePageSize={(sz) => loadListings(1, sz)}
            onRefresh={handleRefreshAll}
            onOpenListingSimulator={(row) => setActiveSimulatorRow(row)}
          />
        )}

        {activeTab === "profiles_formulas" && (
          <ProfilesAndFormulasTab
            profiles={profiles}
            formulas={formulas}
            feeRules={feeRules}
            stores={stores}
            permissions={initialPermissions}
            onChanged={handleRefreshAll}
          />
        )}

        {activeTab === "code_links" && (
          <CodeLinksDeParaTab
            permissions={initialPermissions}
            onLinksChanged={handleRefreshAll}
          />
        )}
      </main>

      {/* Drawer Lateral de Simulação do Anúncio */}
      <ListingSimulationDrawer
        listing={activeSimulatorRow}
        allVisibleListings={listings}
        profiles={profiles}
        permissions={initialPermissions}
        defaultRoundingMode={initialSettings.default_rounding_mode}
        onClose={() => setActiveSimulatorRow(null)}
        onSavedDataChanged={handleRefreshAll}
      />
    </div>
  );
}
