"use client";

import React, { useMemo, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowRight,
  Calculator,
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  ExternalLink,
  FolderTree,
  Layers,
  List,
  Loader2,
  RefreshCw,
  Search,
  Tag,
  X,
  ZoomIn,
} from "lucide-react";
import type { PricingListingRowDto, SemaphoreColor } from "@/lib/pricing/pricing-repository";
import {
  computeCommissionAmountFromPct,
  formatCurrencyPtBr,
  formatDateTimePtBr,
  formatOriginLabelPtBr,
  formatPctPtBr,
  groupPricingListingsForDisplay,
  isSyncStale,
  SEMAPHORE_META_PT_BR,
  type PricingProfileRecordDto,
} from "@/lib/pricing/pricing-client";

interface ListingsAndSimulatorTabProps {
  items: PricingListingRowDto[];
  loading: boolean;
  error: string | null;
  pagination: {
    page: number;
    pageSize: number;
    totalItems: number;
    totalPages: number;
  };
  profiles: PricingProfileRecordDto[];
  staleThresholdHours: number;
  platformFilter: "all" | "mercadolivre" | "shopee";
  semaphoreFilter: "all" | SemaphoreColor;
  marginAlertFilter: "all" | "below_target" | "above_target" | "any_alert";
  onlyPending: boolean;
  profileFilter: string;
  skuQuery: string;
  searchQuery: string;
  onChangePlatform: (v: "all" | "mercadolivre" | "shopee") => void;
  onChangeSemaphore: (v: "all" | SemaphoreColor) => void;
  onChangeMarginAlert: (v: "all" | "below_target" | "above_target" | "any_alert") => void;
  onChangeOnlyPending: (v: boolean) => void;
  onChangeProfileFilter: (v: string) => void;
  onChangeSkuQuery: (v: string) => void;
  onChangeSearch: (v: string) => void;
  onChangePage: (page: number) => void;
  onChangePageSize: (size: number) => void;
  onRefresh: () => void;
  onOpenListingSimulator: (row: PricingListingRowDto) => void;
}

export function ListingsAndSimulatorTab({
  items,
  loading,
  error,
  pagination,
  profiles,
  staleThresholdHours,
  platformFilter,
  semaphoreFilter,
  marginAlertFilter,
  onlyPending,
  profileFilter,
  skuQuery,
  searchQuery,
  onChangePlatform,
  onChangeSemaphore,
  onChangeMarginAlert,
  onChangeOnlyPending,
  onChangeProfileFilter,
  onChangeSkuQuery,
  onChangeSearch,
  onChangePage,
  onChangePageSize,
  onRefresh,
  onOpenListingSimulator,
}: ListingsAndSimulatorTabProps) {
  const [groupByFamily, setGroupByFamily] = useState<boolean>(true);
  const [refreshingKey, setRefreshingKey] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [zoomedImage, setZoomedImage] = useState<{
    url: string;
    title: string;
  } | null>(null);
  const [rowFeedback, setRowFeedback] = useState<{
    type: "success" | "error";
    message: string;
  } | null>(null);

  const handleCopyExternalId = async (externalId: string) => {
    try {
      await navigator.clipboard.writeText(externalId);
      setCopiedId(externalId);
      setTimeout(() => {
        setCopiedId((curr) => (curr === externalId ? null : curr));
      }, 1600);
    } catch {
      // Silencioso caso o navegador bloqueie clipboard
    }
  };

  const handleRefreshSingleMlListing = async (
    e: React.MouseEvent,
    row: PricingListingRowDto
  ) => {
    e.stopPropagation();
    if (row.platform !== "mercadolivre" || refreshingKey) return;
    setRefreshingKey(row.canonicalListingKey);
    setRowFeedback(null);
    try {
      const res = await fetch("/api/pricing/listings/refresh", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          sellerId: row.sellerId,
          mlbId: row.externalItemId,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok || !json?.success) {
        throw new Error(json?.error || "Não foi possível atualizar este anúncio.");
      }
      setRowFeedback({
        type: "success",
        message: `${row.externalItemId}: ${json.message}`,
      });
      onRefresh();
    } catch (err) {
      setRowFeedback({
        type: "error",
        message:
          err instanceof Error ? err.message : "Erro ao atualizar anúncio do ML.",
      });
    } finally {
      setRefreshingKey(null);
    }
  };

  const groupedItems = useMemo(
    () => (groupByFamily ? groupPricingListingsForDisplay(items) : null),
    [groupByFamily, items]
  );

  const renderListingRow = (row: PricingListingRowDto, isChildInGroup = false) => {
    const sem = SEMAPHORE_META_PT_BR[row.semaphore];
    const isMl = row.platform === "mercadolivre";
    const stale = isSyncStale(row.lastSyncedAt, staleThresholdHours);
    const calc = row.calculation;
    const tAlert = row.targetMarginAlert;
    const rowBorderAccent =
      tAlert?.status === "below_target"
        ? "border-l-4 border-l-rose-500 bg-rose-50/20"
        : tAlert?.status === "above_target"
        ? "border-l-4 border-l-amber-500 bg-amber-50/20"
        : isChildInGroup
        ? "bg-white"
        : "bg-white";

    return (
      <tr
        key={row.canonicalListingKey}
        className={`border-b border-slate-200/80 hover:bg-sky-50/40 transition-colors ${rowBorderAccent}`}
      >
        {/* Canal & Loja */}
        <td className="px-3 py-2.5 align-top whitespace-nowrap">
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-1.5">
              <span
                className={`inline-flex items-center justify-center px-1.5 py-0.5 rounded text-[10px] font-black border ${
                  isMl
                    ? "bg-[#FFE600] text-slate-950 border-amber-400"
                    : "bg-[#EE4D2D] text-white border-[#D73211]"
                }`}
              >
                {isMl ? "ML" : "SHOPEE"}
              </span>
              <span className="text-[11px] font-bold text-slate-800">
                {row.listingTypeLabel}
              </span>
            </div>
            <span className="text-[10px] text-slate-500 font-medium truncate max-w-[145px]">
              {row.storeName}
            </span>
            <div className="flex items-center gap-1 text-[10px] font-mono text-slate-600">
              <span className="select-text">{row.externalItemId}</span>
              <button
                type="button"
                onClick={() => void handleCopyExternalId(row.externalItemId)}
                title={`Copiar código ${row.externalItemId}`}
                aria-label={`Copiar código ${row.externalItemId}`}
                className="p-0.5 rounded text-slate-400 hover:text-sky-700 hover:bg-sky-50 transition-colors"
              >
                {copiedId === row.externalItemId ? (
                  <Check className="w-3 h-3 text-emerald-600" />
                ) : (
                  <Copy className="w-3 h-3" />
                )}
              </button>
              {row.permalink && (
                <a
                  href={row.permalink}
                  target="_blank"
                  rel="noreferrer"
                  className="text-sky-600 hover:text-sky-800"
                  title="Abrir anúncio no marketplace (somente visualização)"
                >
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
          </div>
        </td>

        {/* Anúncio, SKU & Produto Interno */}
        <td className="px-3 py-2.5 align-top min-w-[260px]">
          <div className="flex items-start gap-2.5">
            {row.thumbnailUrl ? (
              <button
                type="button"
                onClick={() =>
                  setZoomedImage({
                    url: row.thumbnailUrl!,
                    title: row.title,
                  })
                }
                title="Clique para ampliar a foto do anúncio"
                aria-label={`Ampliar foto de ${row.title}`}
                className="group relative w-14 h-14 rounded-lg border border-slate-200 bg-white flex items-center justify-center overflow-hidden p-0.5 shrink-0 hover:border-sky-400 hover:shadow-xs transition-all cursor-zoom-in"
              >
                <img
                  src={row.thumbnailUrl}
                  alt={row.title}
                  className="w-full h-full object-contain transition-transform duration-150 group-hover:scale-110"
                />
                <span className="absolute bottom-0.5 right-0.5 p-0.5 rounded bg-slate-900/70 text-white opacity-0 group-hover:opacity-100 transition-opacity">
                  <ZoomIn className="w-2.5 h-2.5" />
                </span>
              </button>
            ) : (
              <div className="w-14 h-14 rounded-lg border border-slate-200 bg-slate-100 flex items-center justify-center text-[9px] font-bold text-slate-400 shrink-0">
                SEM
              </div>
            )}
            <div className="min-w-0 flex-1 space-y-1">
              {row.permalink ? (
                <a
                  href={row.permalink}
                  target="_blank"
                  rel="noreferrer"
                  onClick={(e) => e.stopPropagation()}
                  title="Abrir anúncio no marketplace para analisar preço e campanha"
                  className="group inline-flex items-start gap-1 text-xs font-semibold text-slate-900 hover:text-sky-700 hover:underline leading-snug"
                >
                  <span className="line-clamp-2">{row.title}</span>
                  <ExternalLink className="w-3 h-3 shrink-0 mt-0.5 text-slate-400 group-hover:text-sky-600" />
                </a>
              ) : (
                <div className="text-xs font-semibold text-slate-900 leading-snug line-clamp-2">
                  {row.title}
                </div>
              )}
              <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                <span className="px-1.5 py-0.5 rounded bg-slate-100 border border-slate-200 text-slate-700 font-mono">
                  SKU Anúncio: {row.sku || "Não informado"}
                </span>
                {row.internalProductSku ? (
                  <span className="px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 font-mono font-semibold">
                    ERP: {row.internalProductSku}
                  </span>
                ) : (
                  <span className="px-1.5 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-800 font-medium">
                    Sem vínculo ERP
                  </span>
                )}
                {row.variationPendingSync && (
                  <span
                    className="px-1.5 py-0.5 rounded bg-amber-100/80 border border-amber-300 text-amber-900 font-semibold"
                    title="Sincronização via API Shopee trouxe apenas o item pai; variação marcada como pendência"
                  >
                    Variação Shopee pendente
                  </span>
                )}
                {stale && (
                  <span
                    className="px-1.5 py-0.5 rounded bg-orange-50 border border-orange-200 text-orange-800 font-medium"
                    title={`Último sync: ${formatDateTimePtBr(row.lastSyncedAt)}`}
                  >
                    Sync antigo
                  </span>
                )}
              </div>
            </div>
          </div>
        </td>

        {/* Preço Vigente (Promo padrão) */}
        <td className="px-3 py-2.5 align-top whitespace-nowrap text-right">
          <div className="text-xs font-bold text-slate-900 font-mono">
            {formatCurrencyPtBr(
              row.hasActivePromotion ? row.activePriceRs : row.selectedPriceRs
            )}
          </div>
          {row.hasActivePromotion && (
            <div className="flex flex-col items-end gap-0.5 mt-0.5">
              <span className="inline-flex items-center gap-1 px-1.5 py-0.2 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 text-[9px] font-bold">
                <Tag className="w-2.5 h-2.5" />
                {row.promoBadgeLabel || "Promo ativa"}
              </span>
              <span className="text-[10px] text-slate-400 line-through font-mono">
                {formatCurrencyPtBr(row.baseFullPriceRs)}
              </span>
            </div>
          )}
        </td>

        {/* Perfil Aplicado */}
        <td className="px-3 py-2.5 align-top whitespace-nowrap">
          {row.selectedProfileName ? (
            <div className="flex flex-col">
              <span className="text-xs font-semibold text-slate-800">
                {row.selectedProfileName}
              </span>
              <span className="text-[10px] text-slate-500 font-mono">
                Versão v{row.selectedProfileVersion ?? 1}
              </span>
            </div>
          ) : (
            <span className="text-[11px] text-amber-700 font-semibold">
              Sem perfil
            </span>
          )}
        </td>

        {/* Custo & IPI (com Origem) */}
        <td className="px-3 py-2.5 align-top whitespace-nowrap text-right">
          {row.costRs !== null ? (
            <div className="space-y-0.5">
              <div className="text-xs font-semibold text-slate-900 font-mono">
                {formatCurrencyPtBr(row.costRs)}
              </div>
              <div className="text-[10px] text-slate-600 font-mono">
                IPI:{" "}
                {row.ipiPctPoints !== null
                  ? formatPctPtBr(row.ipiPctPoints)
                  : "Pendente"}
              </div>
              <div className="text-[9px] text-slate-500">
                {formatOriginLabelPtBr(row.costOrigin)}
              </div>
              {row.hasProtheusDivergence && (
                <span className="inline-block px-1.5 py-0.2 rounded bg-rose-50 border border-rose-200 text-rose-800 text-[9px] font-bold">
                  Divergência Protheus
                </span>
              )}
            </div>
          ) : (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-amber-50 border border-amber-200 text-amber-800 text-[10px] font-bold">
              <AlertTriangle className="w-3 h-3" />
              Custo pendente
            </span>
          )}
        </td>

        {/* Taxas (% e R$) & Frete Vendedor */}
        <td className="px-3 py-2.5 align-top whitespace-nowrap text-right">
          <div className="text-[11px] font-mono text-slate-800">
            {formatPctPtBr(String(row.marketplaceInputs.commissionPctPoints))}{" "}
            <span className="text-slate-600">
              (
              {formatCurrencyPtBr(
                row.marketplaceInputs.commissionAmountRs ??
                  computeCommissionAmountFromPct(
                    row.selectedPriceRs,
                    String(row.marketplaceInputs.commissionPctPoints)
                  )
              )}
              )
            </span>
            {Number(row.marketplaceInputs.fixedFeeRs || 0) > 0
              ? ` + ${formatCurrencyPtBr(String(row.marketplaceInputs.fixedFeeRs))}`
              : ""}
          </div>
          <div className="text-[10px] font-mono text-slate-600">
            Frete: {formatCurrencyPtBr(String(row.marketplaceInputs.sellerShippingRs || "0"))}
          </div>
          <div className="text-[9px] text-slate-400">
            {formatOriginLabelPtBr(
              row.marketplaceInputs.shippingOrigin === "ml_live_quote_readonly"
                ? "ml_live_quote_readonly"
                : row.marketplaceInputs.commissionOrigin
            )}
          </div>
        </td>

        {/* Receita Líquida & Margem de Contribuição (R$ / % sobre Receita Líquida) */}
        <td className="px-3 py-2.5 align-top whitespace-nowrap text-right">
          {calc.status === "pending" ? (
            <div className="flex flex-col items-end gap-1">
              <span className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[10px] font-bold bg-slate-100 text-slate-700 border-slate-300">
                <span className="w-1.5 h-1.5 rounded-full bg-slate-400" />
                Pendente de dados
              </span>
              <span className="text-[10px] text-slate-500 max-w-[175px] truncate">
                {calc.message}
              </span>
            </div>
          ) : (
            <div className="space-y-0.5">
              <div className="flex items-center justify-end gap-1.5">
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full border text-[10px] font-bold ${sem.badgeClass}`}
                >
                  <span className={`w-1.5 h-1.5 rounded-full ${sem.dotClass}`} />
                  {calc.isLoss
                    ? "Prejuízo"
                    : calc.marginPctOnNetRevenueFormatted || "—"}
                </span>
              </div>
              <div
                className={`text-xs font-bold font-mono ${
                  calc.isLoss ? "text-rose-700" : "text-slate-900"
                }`}
              >
                MC: {calc.marginRsFormatted}
              </div>
              <div className="text-[10px] text-slate-500 font-mono">
                Rec. Líq: {calc.netRevenueFormatted}
              </div>
              {tAlert?.targetMarginPctPoints !== null &&
                tAlert?.targetMarginPctPoints !== undefined && (
                  <div className="pt-0.5 flex justify-end">
                    {tAlert.status === "below_target" ? (
                      <span
                        title={`Margem atual abaixo da meta definida de ${formatPctPtBr(
                          tAlert.targetMarginPctPoints
                        )}.`}
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-rose-300 bg-rose-100 text-rose-800 text-[9px] font-extrabold"
                      >
                        <AlertTriangle className="w-2.5 h-2.5 shrink-0" />
                        Meta {formatPctPtBr(tAlert.targetMarginPctPoints)} (
                        {tAlert.diffPctPoints
                          ? `${Number(tAlert.diffPctPoints).toFixed(1).replace(".", ",")} p.p.`
                          : "Abaixo"}
                        )
                      </span>
                    ) : tAlert.status === "above_target" ? (
                      <span
                        title={`Margem muito acima da meta (${formatPctPtBr(
                          tAlert.targetMarginPctPoints
                        )} + ${formatPctPtBr(
                          tAlert.targetMarginHighDeltaPct
                        )}) — verifique se saiu de campanha promocional ou se o custo caiu.`}
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-amber-300 bg-amber-100 text-amber-900 text-[9px] font-extrabold"
                      >
                        <AlertCircle className="w-2.5 h-2.5 shrink-0" />
                        Acima da meta {formatPctPtBr(tAlert.targetMarginPctPoints)} (+
                        {tAlert.diffPctPoints
                          ? Number(tAlert.diffPctPoints).toFixed(1).replace(".", ",")
                          : ""}
                        )
                      </span>
                    ) : (
                      <span
                        title={`Dentro da meta definida (${formatPctPtBr(
                          tAlert.targetMarginPctPoints
                        )} até +${formatPctPtBr(tAlert.targetMarginHighDeltaPct)}).`}
                        className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded border border-emerald-200 bg-emerald-50 text-emerald-800 text-[9px] font-bold"
                      >
                        Meta {formatPctPtBr(tAlert.targetMarginPctPoints)} OK
                      </span>
                    )}
                  </div>
                )}
            </div>
          )}
        </td>

        {/* Ação */}
        <td className="px-3 py-2.5 align-middle text-right whitespace-nowrap">
          <div className="inline-flex items-center justify-end gap-1.5">
            {isMl && (
              <button
                type="button"
                disabled={refreshingKey !== null}
                onClick={(e) => void handleRefreshSingleMlListing(e, row)}
                title="Atualizar agora preço, promoção e frete deste anúncio direto do Mercado Livre"
                aria-label={`Atualizar anúncio ${row.externalItemId} direto do Mercado Livre`}
                className="inline-flex items-center justify-center p-1.5 rounded-lg border border-slate-300 bg-white hover:bg-sky-50 hover:border-sky-400 text-slate-700 hover:text-sky-800 transition-colors disabled:opacity-40"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${
                    refreshingKey === row.canonicalListingKey ? "animate-spin text-sky-700" : ""
                  }`}
                />
              </button>
            )}
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenListingSimulator(row);
              }}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-sky-700 text-white text-[11px] font-bold transition-colors shadow-2xs"
            >
              <Calculator className="w-3.5 h-3.5" />
              <span>Simular</span>
              <ArrowRight className="w-3 h-3" />
            </button>
          </div>
        </td>
      </tr>
    );
  };

  return (
    <div className="space-y-3">
      {/* Barra de Filtros e Agrupamento */}
      <div className="bg-white border border-slate-200 rounded-xl p-3 shadow-2xs flex flex-col xl:flex-row xl:items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2 flex-1">
          {/* Filtro rápido somente por SKU do anúncio */}
          <div className="relative w-44 shrink-0">
            <Tag className="w-3.5 h-3.5 text-sky-600 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={skuQuery}
              onChange={(e) => onChangeSkuQuery(e.target.value)}
              placeholder="Somente SKU..."
              aria-label="Filtrar somente por SKU do anúncio"
              className="w-full pl-8 pr-7 py-1.5 rounded-lg border border-sky-300 bg-sky-50/50 focus:bg-white text-xs font-mono font-semibold text-slate-900 placeholder:font-sans placeholder:font-normal placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-600"
            />
            {skuQuery && (
              <button
                type="button"
                onClick={() => onChangeSkuQuery("")}
                aria-label="Limpar filtro de SKU"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {/* Busca textual */}
          <div className="relative min-w-[200px] flex-1 max-w-xs">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => onChangeSearch(e.target.value)}
              placeholder="Buscar por título, MLB ou ID..."
              aria-label="Buscar anúncios por título, MLB ou ID"
              className="w-full pl-8 pr-3 py-1.5 rounded-lg border border-slate-300 bg-slate-50 focus:bg-white text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-600"
            />
          </div>

          {/* Marketplace */}
          <select
            value={platformFilter}
            onChange={(e) =>
              onChangePlatform(e.target.value as "all" | "mercadolivre" | "shopee")
            }
            aria-label="Filtrar por marketplace"
            className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800"
          >
            <option value="all">Todos os Canais (ML + Shopee)</option>
            <option value="mercadolivre">Mercado Livre</option>
            <option value="shopee">Shopee</option>
          </select>

          {/* Semáforo */}
          <select
            value={semaphoreFilter}
            onChange={(e) =>
              onChangeSemaphore(e.target.value as "all" | SemaphoreColor)
            }
            aria-label="Filtrar por faixa do semáforo de margem"
            className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800"
          >
            <option value="all">Todos os Semáforos</option>
            <option value="green">Verde — Margem Saudável</option>
            <option value="yellow">Amarelo — Atenção</option>
            <option value="red">Vermelho — Margem Baixa</option>
            <option value="loss">Prejuízo / Receita Negativa</option>
            <option value="pending">Pendentes de Custo / IPI</option>
          </select>

          {/* Alerta de Meta por Anúncio */}
          <select
            value={marginAlertFilter}
            onChange={(e) =>
              onChangeMarginAlert(
                e.target.value as "all" | "below_target" | "above_target" | "any_alert"
              )
            }
            aria-label="Filtrar por alerta de meta de margem definida"
            className={`px-2.5 py-1.5 rounded-lg border text-xs font-semibold ${
              marginAlertFilter === "below_target"
                ? "border-rose-400 bg-rose-50 text-rose-900"
                : marginAlertFilter === "above_target"
                ? "border-amber-400 bg-amber-50 text-amber-900"
                : "border-slate-300 bg-white text-slate-800"
            }`}
          >
            <option value="all">Metas (Todos)</option>
            <option value="below_target">Abaixo da Meta (Vermelho)</option>
            <option value="above_target">Muito Acima da Meta</option>
            <option value="any_alert">Qualquer Alerta de Meta</option>
          </select>

          {/* Perfil Fiscal */}
          <select
            value={profileFilter}
            onChange={(e) => onChangeProfileFilter(e.target.value)}
            aria-label="Filtrar ou simular lista com perfil"
            className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800 max-w-[210px]"
          >
            <option value="">Perfil do SKU / Padrão</option>
            {profiles
              .filter((p) => p.isActive)
              .map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
          </select>

          {/* Somente Pendências */}
          <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg border border-slate-200 bg-slate-50 text-xs font-semibold text-slate-700 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={onlyPending}
              onChange={(e) => onChangeOnlyPending(e.target.checked)}
              className="rounded border-slate-300 text-sky-600 focus:ring-sky-500"
            />
            <span>Só pendências</span>
          </label>
        </div>

        {/* Controles visuais: Agrupamento por Família/SKU + Atualizar */}
        <div className="flex items-center gap-2 shrink-0">
          <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5">
            <button
              type="button"
              onClick={() => setGroupByFamily(true)}
              className={`px-2.5 py-1 rounded-md text-[11px] font-bold flex items-center gap-1 transition ${
                groupByFamily
                  ? "bg-white text-slate-900 shadow-2xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
              title="Agrupar visualmente opções Clássico, Premium e Shopee do mesmo SKU/Família"
            >
              <FolderTree className="w-3.5 h-3.5" />
              <span>Por Família / SKU</span>
            </button>
            <button
              type="button"
              onClick={() => setGroupByFamily(false)}
              className={`px-2.5 py-1 rounded-md text-[11px] font-bold flex items-center gap-1 transition ${
                !groupByFamily
                  ? "bg-white text-slate-900 shadow-2xs"
                  : "text-slate-600 hover:text-slate-900"
              }`}
            >
              <List className="w-3.5 h-3.5" />
              <span>Lista Plana</span>
            </button>
          </div>

          <button
            type="button"
            onClick={onRefresh}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-800 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>Atualizar</span>
          </button>
        </div>
      </div>

      {/* Feedback de atualização individual do anúncio */}
      {rowFeedback && (
        <div
          className={`rounded-xl px-3.5 py-2.5 border flex items-center justify-between gap-2 text-xs font-semibold ${
            rowFeedback.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-900"
              : "bg-rose-50 border-rose-200 text-rose-800"
          }`}
        >
          <span>{rowFeedback.message}</span>
          <button
            type="button"
            onClick={() => setRowFeedback(null)}
            className="text-[11px] underline shrink-0"
          >
            Fechar
          </button>
        </div>
      )}

      {/* Estado de Erro */}
      {error && (
        <div className="bg-rose-50 border border-rose-200 rounded-xl p-3.5 flex items-start gap-2.5 text-xs text-rose-800">
          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
          <div>
            <strong className="font-bold">Não foi possível carregar os anúncios:</strong>{" "}
            <span>{error}</span>
          </div>
        </div>
      )}

      {/* Tabela Principal */}
      <div className="bg-white border border-slate-200 rounded-xl shadow-2xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-slate-900 text-slate-100 text-[10px] font-bold uppercase tracking-wider">
                <th className="px-3 py-2.5">Canal / Loja</th>
                <th className="px-3 py-2.5">Anúncio / SKU / Vínculo ERP</th>
                <th className="px-3 py-2.5 text-right">Preço Atual</th>
                <th className="px-3 py-2.5">Perfil Fiscal</th>
                <th className="px-3 py-2.5 text-right">Custo &amp; IPI</th>
                <th className="px-3 py-2.5 text-right">Comissão &amp; Frete</th>
                <th className="px-3 py-2.5 text-right">Margem s/ Rec. Líq.</th>
                <th className="px-3 py-2.5 text-right">Simulador</th>
              </tr>
            </thead>
            <tbody>
              {loading && items.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-14 text-center text-xs text-slate-500">
                    <div className="inline-flex items-center gap-2 font-semibold">
                      <Loader2 className="w-4 h-4 animate-spin text-sky-600" />
                      <span>Calculando margens com aritmética decimal exata...</span>
                    </div>
                  </td>
                </tr>
              ) : items.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-14 text-center">
                    <div className="max-w-md mx-auto space-y-1.5 px-4">
                      <div className="text-sm font-bold text-slate-800">
                        Nenhuma opção precificável encontrada para os filtros atuais
                      </div>
                      <p className="text-xs text-slate-500">
                        Ajuste os filtros acima ou sincronize seus catálogos em{" "}
                        <strong>Anúncios &amp; Catálogo</strong>. Nenhum anúncio sem custo é
                        ocultado — verifique também o filtro de loja no topo.
                      </p>
                    </div>
                  </td>
                </tr>
              ) : groupByFamily && groupedItems ? (
                groupedItems.map((group) => (
                  <React.Fragment key={group.groupKey}>
                    {group.items.length > 1 && (
                      <tr className="bg-slate-100/90 border-y border-slate-200">
                        <td colSpan={8} className="px-3 py-1.5">
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                            <div className="flex items-center gap-2 font-bold text-slate-800">
                              <Layers className="w-3.5 h-3.5 text-sky-700" />
                              <span>{group.groupTitle}</span>
                              {group.internalProductSku && (
                                <span className="px-1.5 py-0.2 rounded bg-emerald-100 text-emerald-900 font-mono text-[10px]">
                                  Produto ERP: {group.internalProductSku}
                                </span>
                              )}
                            </div>
                            <span className="text-[10px] font-semibold text-slate-600">
                              {group.items.length} opções precificáveis neste grupo (comparáveis lado a lado)
                            </span>
                          </div>
                        </td>
                      </tr>
                    )}
                    {group.items.map((item) =>
                      renderListingRow(item, group.items.length > 1)
                    )}
                  </React.Fragment>
                ))
              ) : (
                items.map((row) => renderListingRow(row, false))
              )}
            </tbody>
          </table>
        </div>

        {/* Rodapé de Paginação Server-Side */}
        <div className="px-4 py-2.5 bg-slate-50 border-t border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-600">
          <div className="flex items-center gap-2">
            <span>
              Exibindo <strong>{items.length}</strong> de{" "}
              <strong>{pagination.totalItems}</strong> opções precificáveis
            </span>
            <select
              value={pagination.pageSize}
              onChange={(e) => onChangePageSize(Number(e.target.value))}
              aria-label="Itens por página"
              className="px-2 py-1 rounded border border-slate-300 bg-white text-[11px] font-semibold text-slate-800"
            >
              <option value={25}>25 / pág.</option>
              <option value={50}>50 / pág.</option>
              <option value={100}>100 / pág.</option>
            </select>
          </div>

          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={pagination.page <= 1 || loading}
              onClick={() => onChangePage(pagination.page - 1)}
              className="px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 font-semibold inline-flex items-center gap-1"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>Anterior</span>
            </button>
            <span className="px-2.5 py-1 font-bold text-slate-800">
              Página {pagination.page} de {pagination.totalPages}
            </span>
            <button
              type="button"
              disabled={pagination.page >= pagination.totalPages || loading}
              onClick={() => onChangePage(pagination.page + 1)}
              className="px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 font-semibold inline-flex items-center gap-1"
            >
              <span>Próxima</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>

      {/* Modal leve de Zoom da Foto do Anúncio */}
      {zoomedImage && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-[1px] flex items-center justify-center p-4"
          onClick={() => setZoomedImage(null)}
          role="dialog"
          aria-modal="true"
          aria-label="Visualização ampliada da foto do anúncio"
        >
          <div
            className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-md w-full overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-2.5 border-b border-slate-200 flex items-center justify-between gap-2 bg-slate-50">
              <span className="text-xs font-bold text-slate-800 truncate">
                {zoomedImage.title}
              </span>
              <button
                type="button"
                onClick={() => setZoomedImage(null)}
                aria-label="Fechar ampliação"
                className="p-1 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-200/70"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-5 bg-white flex items-center justify-center">
              <img
                src={zoomedImage.url.replace(/-I\.(\w+)$/i, "-O.$1")}
                onError={(e) => {
                  const img = e.currentTarget;
                  if (img.src !== zoomedImage.url) {
                    img.src = zoomedImage.url;
                  }
                }}
                alt={zoomedImage.title}
                className="max-h-[360px] w-auto object-contain rounded-lg"
              />
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
