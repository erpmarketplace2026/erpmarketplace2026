"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertTriangle,
  BellRing,
  Calculator,
  CheckCircle2,
  Link2,
  Radio,
  ShieldCheck,
  Sliders,
  TrendingDown,
} from "lucide-react";
import { Header } from "@/components/layout/Header";
import { StoreScopeBar } from "@/components/stores/StoreScopeBar";
import { useStoreScope, type StoreScopeAccount } from "@/hooks/useStoreScope";
import { getSupabaseBrowserClient } from "@/lib/supabase/client";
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
    belowTargetCount: 0,
    aboveTargetCount: 0,
  });

  // Filtros server-side da listagem
  const [platformFilter, setPlatformFilter] = useState<
    "all" | "mercadolivre" | "shopee"
  >("all");
  const [semaphoreFilter, setSemaphoreFilter] = useState<"all" | SemaphoreColor>(
    "all"
  );
  const [marginAlertFilter, setMarginAlertFilter] = useState<
    "all" | "below_target" | "above_target" | "any_alert"
  >("all");
  const [onlyPending, setOnlyPending] = useState<boolean>(false);
  const [profileFilter, setProfileFilter] = useState<string>("");
  const [skuFilterInput, setSkuFilterInput] = useState<string>("");
  const [debouncedSku, setDebouncedSku] = useState<string>("");
  const [searchInput, setSearchInput] = useState<string>("");
  const [debouncedQuery, setDebouncedQuery] = useState<string>("");

  // Drawer de simulação do anúncio selecionado
  const [activeSimulatorRow, setActiveSimulatorRow] =
    useState<PricingListingRowDto | null>(null);

  // Indicador de atualização em tempo real (via Webhook ML `items` -> Supabase Realtime em `ml_sale_options`)
  const [realtimeLive, setRealtimeLive] = useState<boolean>(false);
  const [lastRealtimeAlert, setLastRealtimeAlert] = useState<string | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
    }, 280);
    return () => clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSku(skuFilterInput.trim());
    }, 220);
    return () => clearTimeout(timer);
  }, [skuFilterInput]);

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
          sku: debouncedSku,
          semaphore: semaphoreFilter,
          marginAlert: marginAlertFilter,
          onlyPending,
          profileId: profileFilter || undefined,
        });

        setListings(data.items ?? []);
        setPagination(data.pagination);
        setSummary({
          ...data.summary,
          belowTargetCount: data.summary.belowTargetCount ?? 0,
          aboveTargetCount: data.summary.aboveTargetCount ?? 0,
        });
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
      debouncedSku,
      semaphoreFilter,
      marginAlertFilter,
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
    debouncedSku,
    semaphoreFilter,
    marginAlertFilter,
    onlyPending,
    profileFilter,
  ]);

  // Escuta alterações em tempo real em `ml_sale_options` (quando o Webhook ML atualiza preço, promoção ou frete)
  // Custo ZERO de CPU na Vercel enquanto nada muda — só recarrega quando um anúncio realmente muda no ML!
  useEffect(() => {
    const supabase = getSupabaseBrowserClient();
    let timer: ReturnType<typeof setTimeout> | null = null;
    const channel = supabase
      .channel(`pricing-ml-live-${initialSettings.organization_id.slice(0, 8)}`)
      .on(
        "postgres_changes",
        {
          event: "UPDATE",
          schema: "public",
          table: "ml_sale_options",
          filter: `organization_id=eq.${initialSettings.organization_id}`,
        },
        (payload) => {
          const updatedItemId = String((payload.new as any)?.item_id || "");
          if (timer) clearTimeout(timer);
          timer = setTimeout(() => {
            const hhmm = new Date().toLocaleTimeString("pt-BR", {
              hour: "2-digit",
              minute: "2-digit",
            });
            setLastRealtimeAlert(
              updatedItemId
                ? `Atualização em tempo real do Mercado Livre (${updatedItemId} às ${hhmm}) — margens recalculadas.`
                : `Atualização em tempo real do Mercado Livre às ${hhmm} — margens recalculadas.`
            );
            void loadListings(pagination.page, pagination.pageSize);
          }, 1200);
        }
      )
      .subscribe((status) => {
        setRealtimeLive(status === "SUBSCRIBED");
      });

    return () => {
      if (timer) clearTimeout(timer);
      supabase.removeChannel(channel);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [initialSettings.organization_id, pagination.page, pagination.pageSize]);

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
        {/* Navegação das Sub-Abas do Módulo (no topo para separar contexto de Anúncios vs Notas Fiscais / Fórmulas) */}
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

        {/* Contexto exclusivo de Anúncios (Visão por Loja + Banner de Margem + 6 KPIs do Semáforo) */}
        {activeTab === "listings" && (
          <>
            {/* Barra Multi-Loja Global do ERP */}
            <StoreScopeBar
          stores={stores}
          selectedStore={selectedStore}
          onSelectStore={(nextStore) => setSelectedStore(nextStore)}
          totalConsolidatedCount={summary.total}
          unitLabel="opções"
          rightSlot={
            <div className="flex flex-wrap items-center gap-1.5">
              <span
                title="Webhook ML ativo para anúncios: mudanças de preço, promoção ou frete atualizam a margem automaticamente"
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md border text-[11px] font-bold ${
                  realtimeLive
                    ? "bg-emerald-50 border-emerald-200 text-emerald-900"
                    : "bg-slate-100 border-slate-200 text-slate-600"
                }`}
              >
                <Radio
                  className={`w-3.5 h-3.5 ${
                    realtimeLive ? "text-emerald-600 animate-pulse" : "text-slate-400"
                  }`}
                />
                <span>
                  {realtimeLive
                    ? "Tempo Real ML (Preço / Promo / Frete)"
                    : "Monitorando ML"}
                </span>
              </span>
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md bg-sky-50 border border-sky-200 text-sky-900 text-[11px] font-bold">
                <ShieldCheck className="w-3.5 h-3.5 text-sky-700" />
                <span>Simulação somente leitura (zero escrita em ML/Shopee)</span>
              </span>
            </div>
          }
        />

        {/* Banner de Alerta de Meta por Anúncio (Abaixo da Meta = Vermelho | Muito Acima = Âmbar) */}
        {(summary.belowTargetCount > 0 || summary.aboveTargetCount > 0) && (
          <div
            className={`p-3.5 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs shadow-2xs ${
              summary.belowTargetCount > 0
                ? "bg-rose-50 border-rose-400 text-rose-950"
                : "bg-amber-50 border-amber-300 text-amber-950"
            }`}
          >
            <div className="flex items-start gap-2.5">
              <BellRing
                className={`w-4 h-4 shrink-0 mt-0.5 ${
                  summary.belowTargetCount > 0 ? "text-rose-600" : "text-amber-600"
                }`}
              />
              <div className="space-y-0.5">
                <strong className="font-bold">
                  Alerta de Meta Definida por Anúncio:
                </strong>{" "}
                {summary.belowTargetCount > 0 && (
                  <span>
                    <strong>{summary.belowTargetCount}</strong> anúncio(s) caíram{" "}
                    <strong className="text-rose-700">ABAIXO da margem-alvo</strong>
                  </span>
                )}
                {summary.belowTargetCount > 0 && summary.aboveTargetCount > 0 && " • "}
                {summary.aboveTargetCount > 0 && (
                  <span>
                    <strong>{summary.aboveTargetCount}</strong> anúncio(s) estão{" "}
                    <strong className="text-amber-800">MUITO ACIMA da meta</strong>{" "}
                    (verifique se saiu de campanha ou se o custo caiu)
                  </span>
                )}
                .
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {summary.belowTargetCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab("listings");
                    setOnlyPending(false);
                    setSemaphoreFilter("all");
                    setMarginAlertFilter("below_target");
                  }}
                  className="px-3 py-1.5 rounded-lg bg-rose-700 hover:bg-rose-800 text-white text-[11px] font-bold"
                >
                  Ver Abaixo da Meta ({summary.belowTargetCount})
                </button>
              )}
              {summary.aboveTargetCount > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab("listings");
                    setOnlyPending(false);
                    setSemaphoreFilter("all");
                    setMarginAlertFilter("above_target");
                  }}
                  className="px-3 py-1.5 rounded-lg bg-amber-600 hover:bg-amber-700 text-white text-[11px] font-bold"
                >
                  Ver Muito Acima ({summary.aboveTargetCount})
                </button>
              )}
              {marginAlertFilter !== "all" && (
                <button
                  type="button"
                  onClick={() => setMarginAlertFilter("all")}
                  className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-bold"
                >
                  Limpar Filtro
                </button>
              )}
            </div>
          </div>
        )}

        {/* Banner de Alerta Imediato: Prejuízo ou Margem Crítica (Vermelho) */}
        {(summary.loss > 0 || summary.red > 0) && (
          <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-300 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-rose-950 shadow-2xs">
            <div className="flex items-start gap-2.5">
              <BellRing className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <div>
                <strong className="font-bold">
                  Alerta de Margem na Precificação:
                </strong>{" "}
                {summary.loss > 0 && (
                  <span>
                    <strong>{summary.loss}</strong> anúncio(s) em <strong>PREJUÍZO</strong>
                  </span>
                )}
                {summary.loss > 0 && summary.red > 0 && " e "}
                {summary.red > 0 && (
                  <span>
                    <strong>{summary.red}</strong> com margem abaixo de{" "}
                    <strong>{initialSettings.semaphore_red_max_pct}%</strong> (Vermelho)
                  </span>
                )}
                . Revise preço, campanha promocional ou frete quanto antes.
              </div>
            </div>
            <div className="flex items-center gap-2 shrink-0">
              {summary.loss > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab("listings");
                    setOnlyPending(false);
                    setSemaphoreFilter("loss");
                  }}
                  className="px-3 py-1.5 rounded-lg bg-rose-700 hover:bg-rose-800 text-white text-[11px] font-bold"
                >
                  Ver Prejuízos ({summary.loss})
                </button>
              )}
              {summary.red > 0 && (
                <button
                  type="button"
                  onClick={() => {
                    setActiveTab("listings");
                    setOnlyPending(false);
                    setSemaphoreFilter("red");
                  }}
                  className="px-3 py-1.5 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-[11px] font-bold"
                >
                  Ver Margem Baixa ({summary.red})
                </button>
              )}
            </div>
          </div>
        )}

        {lastRealtimeAlert && (
          <div className="px-3.5 py-2 rounded-lg bg-emerald-50 border border-emerald-200 flex items-center justify-between gap-2 text-xs text-emerald-900">
            <span className="font-semibold">{lastRealtimeAlert}</span>
            <button
              type="button"
              onClick={() => setLastRealtimeAlert(null)}
              className="text-[11px] underline opacity-75 hover:opacity-100"
            >
              Fechar
            </button>
          </div>
        )}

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
          </>
        )}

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
            marginAlertFilter={marginAlertFilter}
            onlyPending={onlyPending}
            profileFilter={profileFilter}
            skuQuery={skuFilterInput}
            searchQuery={searchInput}
            onChangePlatform={setPlatformFilter}
            onChangeSemaphore={setSemaphoreFilter}
            onChangeMarginAlert={setMarginAlertFilter}
            onChangeOnlyPending={setOnlyPending}
            onChangeProfileFilter={setProfileFilter}
            onChangeSkuQuery={setSkuFilterInput}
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
