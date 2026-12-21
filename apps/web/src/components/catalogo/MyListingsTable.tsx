"use client";

import React, { useState, useMemo, useEffect } from "react";
import Link from "next/link";
import {
  Tag,
  ExternalLink,
  ChevronDown,
  ChevronUp,
  ChevronLeft,
  ChevronRight,
  Search,
  Filter,
  Eye,
  ShoppingCart,
  TrendingUp,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  RotateCcw,
  SlidersHorizontal,
  X,
  Copy,
  Check,
  Info,
  AlertCircle,
  Zap,
  MoreVertical,
  CheckCircle2,
} from "lucide-react";
import {
  buildMercadoLivreHierarchy,
  type MyListingItem,
  type GroupedFamilyProduct,
  type GroupedVariationNode,
  type SellingOptionItem,
} from "@/lib/catalogo/mlGroupingEngine";
import { useErpListingLinks } from "@/hooks/useErpListingLinks";
import { ErpListingLinkBadge } from "@/components/produtos/ErpListingLinkBadge";
import { LinkListingModal } from "@/components/produtos/LinkListingModal";
import { ProductDetailDrawer } from "@/components/produtos/ProductDetailDrawer";
import type { ErpListingLink, ErpProductWithSummary } from "@/types/erp-products";

export type { MyListingItem };

interface ListingsTableProps {
  families?: GroupedFamilyProduct[];
  totalSaleOptions?: number;
  items?: MyListingItem[];
}

type StatusTab =
  | "all"
  | "active"
  | "paused"
  | "pending_fix"
  | "sales_7d"
  | "wholesale";

type SortField =
  | "title"
  | "price"
  | "net"
  | "visits"
  | "sales"
  | "conversion"
  | "quality"
  | "status"
  | "stock";
type SortDirection = "asc" | "desc";

function formatBRL(val: number): string {
  return `R$ ${val.toLocaleString("pt-BR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}`;
}

function CopyInlineButton({ text, label }: { text: string; label?: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = (e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  return (
    <button
      type="button"
      onClick={handleCopy}
      className="inline-flex items-center text-slate-400 hover:text-[#3483FA] transition-colors p-0.5 rounded hover:bg-slate-100 cursor-pointer"
      title={`Copiar ${label || text}`}
    >
      {copied ? (
        <Check className="w-3 h-3 text-emerald-600" />
      ) : (
        <Copy className="w-3 h-3" />
      )}
    </button>
  );
}

/**
 * Medidor Circular de Qualidade idêntico ao painel do Mercado Livre (verde >= 65, laranja 45-64, vermelho < 45)
 */
function QualityGauge({
  score,
  objectivesCount,
  isParent = false,
}: {
  score: number | null;
  objectivesCount: number;
  isParent?: boolean;
}) {
  if (isParent) {
    return (
      <div className="flex flex-col items-center justify-center">
        <div
          className={`w-5 h-5 rounded-full text-white flex items-center justify-center font-black text-[11px] shadow-2xs ${
            objectivesCount > 0 ? "bg-amber-500" : "bg-[#00A650]"
          }`}
        >
          {objectivesCount > 0 ? "!" : "✓"}
        </div>
        <span className="text-[10.5px] font-semibold text-[#3483FA] mt-1">
          {objectivesCount > 0
            ? `${objectivesCount} ${objectivesCount === 1 ? "objetivo" : "objetivos"}`
            : "Sem pendências"}
        </span>
      </div>
    );
  }

  if (score === null || !Number.isFinite(score)) {
    return (
      <div className="flex flex-col items-center justify-center">
        <span className="text-xs font-semibold text-slate-400">—</span>
        {objectivesCount > 0 && (
          <span className="text-[10.5px] font-semibold text-[#3483FA] leading-tight mt-0.5">
            {objectivesCount} {objectivesCount === 1 ? "objetivo" : "objetivos"}
          </span>
        )}
      </div>
    );
  }

  const isGood = score >= 65;
  const isMedium = score >= 45 && score < 65;
  const strokeColor = isGood ? "#00A650" : isMedium ? "#F59E0B" : "#EF4444";
  const textColor = isGood
    ? "text-[#00A650]"
    : isMedium
    ? "text-amber-600"
    : "text-rose-600";

  const radius = 15;
  const circumference = 2 * Math.PI * radius;
  const arcLength = circumference * 0.72;
  const filledLength = (Math.min(100, Math.max(0, score)) / 100) * arcLength;

  return (
    <div className="flex flex-col items-center justify-center">
      <div className="relative w-10 h-9 flex items-center justify-center">
        <svg className="w-10 h-10 -rotate-[200deg]" viewBox="0 0 40 40">
          <circle
            cx="20"
            cy="20"
            r={radius}
            fill="none"
            stroke="#E2E8F0"
            strokeWidth="3.2"
            strokeDasharray={`${arcLength} ${circumference}`}
            strokeLinecap="round"
          />
          <circle
            cx="20"
            cy="20"
            r={radius}
            fill="none"
            stroke={strokeColor}
            strokeWidth="3.2"
            strokeDasharray={`${filledLength} ${circumference}`}
            strokeLinecap="round"
          />
        </svg>
        <span className={`absolute text-[11px] font-extrabold ${textColor}`}>
          {score}
        </span>
      </div>
      <span className="text-[10.5px] font-semibold text-[#3483FA] leading-tight">
        {objectivesCount > 0
          ? `${objectivesCount} ${objectivesCount === 1 ? "objetivo" : "objetivos"}`
          : "Profissional"}
      </span>
    </div>
  );
}

/**
 * Badge da coluna "Experiência" igual à Central de Vendedores do Mercado Livre ("Muito bem!", "Boa", "Média", "Ruim")
 */
function ExperienceBadge({
  status,
  color,
  score,
}: {
  status?: string | null;
  color?: string | null;
  score?: number | null;
}) {
  if (!status) {
    return (
      <div className="flex flex-col items-center justify-center text-slate-300 text-xs">
        —
      </div>
    );
  }

  const normColor = (color || "").toLowerCase();
  const isGreen =
    normColor === "green" ||
    status.toLowerCase().includes("muito bem") ||
    status.toLowerCase() === "boa";
  const isYellow = normColor === "yellow" || normColor === "orange";

  return (
    <div
      className="flex flex-col items-center justify-center text-center"
      title={
        score !== null && score !== undefined
          ? `Experiência de compra: ${status} (${score}/100)`
          : `Experiência de compra: ${status}`
      }
    >
      {isGreen ? (
        <CheckCircle2 className="w-4 h-4 fill-[#00A650] text-white shrink-0" />
      ) : (
        <AlertCircle
          className={`w-4 h-4 shrink-0 ${
            isYellow ? "text-amber-500" : "text-rose-500"
          }`}
        />
      )}
      <span className="text-[10.5px] font-medium text-slate-600 mt-1 leading-tight">
        {status}
      </span>
    </div>
  );
}

function FamilyThumbnailCollage({
  thumbnails,
  extraCount,
  title,
}: {
  thumbnails: string[];
  extraCount: number;
  title: string;
}) {
  if (thumbnails.length === 0) {
    return (
      <div className="w-14 h-14 rounded border border-slate-200 bg-slate-50 shrink-0 flex items-center justify-center text-slate-400">
        <Tag className="w-5 h-5" />
      </div>
    );
  }

  if (thumbnails.length === 1) {
    return (
      <div className="w-14 h-14 rounded border border-slate-200 bg-white shrink-0 overflow-hidden flex items-center justify-center p-0.5">
        <img src={thumbnails[0]} alt={title} className="w-full h-full object-contain" />
      </div>
    );
  }

  const cells = [
    thumbnails[0],
    thumbnails[1] || thumbnails[0],
    thumbnails[2] || thumbnails[0],
    thumbnails[3] || thumbnails[1] || thumbnails[0],
  ];

  return (
    <div className="w-14 h-14 rounded border border-slate-200 bg-white shrink-0 grid grid-cols-2 grid-rows-2 gap-0.5 p-0.5 overflow-hidden shadow-2xs">
      {cells.map((src, idx) => (
        <div
          key={idx}
          className="relative w-full h-full bg-slate-50 rounded-[2px] overflow-hidden flex items-center justify-center"
        >
          <img
            src={src}
            alt={`${title} ${idx + 1}`}
            className="w-full h-full object-cover"
          />
          {idx === 3 && extraCount > 0 && (
            <div className="absolute inset-0 bg-slate-900/65 text-white text-[9px] font-bold flex items-center justify-center">
              +{extraCount}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function MlStatusSwitch({ active }: { active: boolean }) {
  return (
    <div
      className={`w-8 h-4.5 rounded-full p-0.5 transition-colors inline-flex items-center shrink-0 ${
        active ? "bg-[#3483FA] justify-end" : "bg-slate-300 justify-start"
      }`}
      title={active ? "Anúncio Ativo no Mercado Livre" : "Anúncio Pausado/Inativo"}
    >
      <span className="w-3.5 h-3.5 rounded-full bg-white shadow-xs block" />
    </div>
  );
}

function isOptionPendingFix(opt: SellingOptionItem): boolean {
  return (
    opt.status === "under_review" ||
    opt.status === "inactive" ||
    opt.status === "payment_required" ||
    Boolean(opt.subStatus && opt.subStatus.includes("waiting_for_patch")) ||
    opt.objectivesCount > 0
  );
}

export function MyListingsTable({
  families,
  totalSaleOptions,
  items = [],
}: ListingsTableProps) {
  const [statusTab, setStatusTab] = useState<StatusTab>("all");
  const [searchTerm, setSearchTerm] = useState("");
  const [priceFilter, setPriceFilter] = useState("all");
  const [channelFilter, setChannelFilter] = useState("all");
  const [visitsFilter, setVisitsFilter] = useState("all");
  const [salesFilter, setSalesFilter] = useState("all");
  const [conversionFilter, setConversionFilter] = useState("all");
  const [shippingFilter, setShippingFilter] = useState("all");
  const [showColumnFilters, setShowColumnFilters] = useState(true);

  const [sortField, setSortField] = useState<SortField | null>(null);
  const [sortDirection, setSortDirection] = useState<SortDirection>("desc");

  const [currentPage, setCurrentPage] = useState(1);
  const [pageSize, setPageSize] = useState<number>(50);

  const familyGroups = useMemo(() => {
    if (Array.isArray(families)) return families;
    return buildMercadoLivreHierarchy(items);
  }, [families, items]);

  const tabCounts = useMemo(() => {
    let all = 0;
    let active = 0;
    let paused = 0;
    let pendingFix = 0;
    let sales7d = 0;
    let wholesale = 0;

    for (const f of familyGroups) {
      for (const v of f.variations) {
        for (const o of v.sellingOptions) {
          all++;
          if (o.status === "active") active++;
          else paused++;
          if (isOptionPendingFix(o)) pendingFix++;
          if (o.sales7d > 0) sales7d++;
          if (o.hasWholesale) wholesale++;
        }
      }
    }
    return { all, active, paused, pendingFix, sales7d, wholesale };
  }, [familyGroups]);

  const [expandedFamilies, setExpandedFamilies] = useState<Record<string, boolean>>({});
  const [expandedExtraOptions, setExpandedExtraOptions] = useState<Record<string, boolean>>({});

  const erpLinks = useErpListingLinks();
  const [erpDetailState, setErpDetailState] = useState<{
    product: ErpProductWithSummary;
    qty: number;
    contextLabel?: string;
  } | null>(null);
  const [erpLinkModalState, setErpLinkModalState] = useState<{
    initialListing: {
      platform: "mercadolivre";
      external_listing_id: string;
      listing_sku?: string | null;
      listing_title?: string | null;
      listing_thumbnail?: string | null;
    };
    existingLink?: ErpListingLink | null;
  } | null>(null);

  useEffect(() => {
    setCurrentPage(1);
  }, [
    statusTab,
    searchTerm,
    priceFilter,
    channelFilter,
    visitsFilter,
    salesFilter,
    conversionFilter,
    shippingFilter,
    sortField,
    sortDirection,
    pageSize,
  ]);

  const isFamilyExpanded = (groupKey: string) => expandedFamilies[groupKey] ?? true;

  const toggleFamily = (groupKey: string) => {
    setExpandedFamilies((prev) => ({
      ...prev,
      [groupKey]: !(prev[groupKey] ?? true),
    }));
  };

  const toggleExtraOptions = (varKey: string) => {
    setExpandedExtraOptions((prev) => ({
      ...prev,
      [varKey]: !prev[varKey],
    }));
  };

  const activeFiltersCount = useMemo(() => {
    let count = 0;
    if (statusTab !== "all") count++;
    if (searchTerm.trim() !== "") count++;
    if (priceFilter !== "all") count++;
    if (channelFilter !== "all") count++;
    if (visitsFilter !== "all") count++;
    if (salesFilter !== "all") count++;
    if (conversionFilter !== "all") count++;
    if (shippingFilter !== "all") count++;
    return count;
  }, [
    statusTab,
    searchTerm,
    priceFilter,
    channelFilter,
    visitsFilter,
    salesFilter,
    conversionFilter,
    shippingFilter,
  ]);

  const clearAllFilters = () => {
    setStatusTab("all");
    setSearchTerm("");
    setPriceFilter("all");
    setChannelFilter("all");
    setVisitsFilter("all");
    setSalesFilter("all");
    setConversionFilter("all");
    setShippingFilter("all");
    setSortField(null);
  };

  const handleSort = (field: SortField) => {
    if (sortField === field) {
      if (sortDirection === "desc") {
        setSortDirection("asc");
      } else {
        setSortField(null);
        setSortDirection("desc");
      }
    } else {
      setSortField(field);
      setSortDirection(field === "title" ? "asc" : "desc");
    }
  };

  // Filtra opções internas por aba ativa (ex: aba "Ativos" oculta opções pausadas dentro da variação)
  const processedFamilies = useMemo(() => {
    const q = searchTerm.toLowerCase().replace(/^#/, "").trim();

    const mapped: GroupedFamilyProduct[] = [];

    for (const family of familyGroups) {
      // 1. Filtra variações e opções de acordo com a aba selecionada
      const nextVariations: GroupedVariationNode[] = [];

      for (const variation of family.variations) {
        const filteredOpts = variation.sellingOptions.filter((opt) => {
          if (statusTab === "active" && opt.status !== "active") return false;
          if (statusTab === "paused" && opt.status === "active") return false;
          if (statusTab === "pending_fix" && !isOptionPendingFix(opt)) return false;
          if (statusTab === "sales_7d" && opt.sales7d <= 0) return false;
          if (statusTab === "wholesale" && !opt.hasWholesale) return false;
          return true;
        });

        if (filteredOpts.length === 0) continue;

        // Se há busca por um MLB/SKU específico dentro de uma família grande, mantém a variação correspondente
        if (q !== "") {
          const matchFam =
            family.familyTitle.toLowerCase().includes(q) ||
            family.familyId.toLowerCase().includes(q);
          const matchVar =
            variation.variationName.toLowerCase().includes(q) ||
            Boolean(variation.sku && variation.sku.toLowerCase().includes(q)) ||
            filteredOpts.some(
              (o) =>
                o.externalId.toLowerCase().includes(q) ||
                o.cleanMlbDigits.toLowerCase().includes(q)
            );
          if (!matchFam && !matchVar) continue;
        }

        const nextMlbs = filteredOpts.map((o) => ({
          externalId: o.externalId,
          cleanDigits: o.cleanMlbDigits,
          permalink: o.permalink,
          channelLabel: o.channelLabel,
          isCatalog: o.isCatalog,
          status: o.status,
        }));

        nextVariations.push({
          ...variation,
          mlbIds: nextMlbs,
          sellingOptions: filteredOpts,
          totalVisits: filteredOpts.reduce((s, o) => s + o.visits, 0),
          totalSales7d: filteredOpts.reduce((s, o) => s + o.sales7d, 0),
          totalUnits7d: filteredOpts.reduce((s, o) => s + (o.units7d ?? o.sales7d), 0),
          missingVideo: filteredOpts.some((o) => Boolean(o.missingVideo)),
        });
      }

      if (nextVariations.length === 0) continue;

      const activeFilteredOpts = nextVariations.flatMap((v) => v.sellingOptions);
      const hasClassic = activeFilteredOpts.some((o) => o.channelType === "classic");
      const hasPremium = activeFilteredOpts.some((o) => o.channelType === "premium");

      const tabTotalVisits = activeFilteredOpts.reduce((acc, o) => acc + o.visits, 0);
      const tabTotalSales7d = activeFilteredOpts.reduce((acc, o) => acc + o.sales7d, 0);
      const tabTotalUnits7d = activeFilteredOpts.reduce(
        (acc, o) => acc + (o.units7d ?? o.sales7d),
        0
      );
      const tabConversionRate =
        tabTotalVisits > 0 ? Number(((tabTotalSales7d / tabTotalVisits) * 100).toFixed(1)) : 0;
      const tabPrices = activeFilteredOpts.map((o) => o.price).filter((p) => p > 0);
      const tabBasePrices = activeFilteredOpts.map((o) => o.basePrice).filter((p) => p > 0);
      const tabNets = activeFilteredOpts.map((o) => o.netAmount);
      const tabMinPrice = tabPrices.length > 0 ? Math.min(...tabPrices) : family.minPrice;
      const tabMaxPrice = tabPrices.length > 0 ? Math.max(...tabPrices) : family.maxPrice;

      if (priceFilter !== "all") {
        if (priceFilter === "0-50" && tabMinPrice > 50) continue;
        if (priceFilter === "50-100" && (tabMaxPrice < 50 || tabMinPrice > 100))
          continue;
        if (priceFilter === "100-200" && (tabMaxPrice < 100 || tabMinPrice > 200))
          continue;
        if (priceFilter === "200+" && tabMaxPrice < 200) continue;
      }

      if (channelFilter !== "all") {
        if (channelFilter === "both" && !(hasClassic && hasPremium)) continue;
        if (channelFilter === "classic" && !hasClassic) continue;
        if (channelFilter === "premium" && !hasPremium) continue;
      }

      if (visitsFilter !== "all") {
        const v = tabTotalVisits;
        if (visitsFilter === "500+" && v < 500) continue;
        if (visitsFilter === "100+" && v < 100) continue;
        if (visitsFilter === "10+" && v < 10) continue;
        if (visitsFilter === "0-10" && v >= 10) continue;
      }

      if (salesFilter !== "all") {
        if (salesFilter === "with-sales" && family.totalSold === 0 && tabTotalSales7d === 0)
          continue;
        if (salesFilter === "no-sales" && (family.totalSold > 0 || tabTotalSales7d > 0))
          continue;
        if (salesFilter === "sales-7d" && tabTotalSales7d === 0) continue;
      }

      if (conversionFilter !== "all") {
        const c = tabConversionRate;
        if (conversionFilter === "high" && c < 5.0) continue;
        if (conversionFilter === "medium" && (c < 1.5 || c >= 5.0)) continue;
        if (conversionFilter === "low" && (c <= 0 || c >= 1.5)) continue;
      }

      if (shippingFilter !== "all") {
        if (shippingFilter === "free" && !activeFilteredOpts.some((o) => o.freeShipping))
          continue;
        if (shippingFilter === "buyer" && !activeFilteredOpts.some((o) => !o.freeShipping))
          continue;
        if (shippingFilter === "ml_full" && !activeFilteredOpts.some((o) => o.shippingType === "ml_full"))
          continue;
      }

      mapped.push({
        ...family,
        isSingleVariation: nextVariations.length === 1,
        variations: nextVariations,
        totalStock: nextVariations.reduce((acc, v) => acc + v.stock, 0),
        totalVisits: tabTotalVisits,
        totalSales7d: tabTotalSales7d,
        totalUnits7d: tabTotalUnits7d,
        conversionRate: tabConversionRate,
        minPrice: tabMinPrice,
        maxPrice: tabMaxPrice,
        minBasePrice: tabBasePrices.length > 0 ? Math.min(...tabBasePrices) : family.minBasePrice,
        maxBasePrice: tabBasePrices.length > 0 ? Math.max(...tabBasePrices) : family.maxBasePrice,
        minNetAmount: tabNets.length > 0 ? Math.min(...tabNets) : family.minNetAmount,
        maxNetAmount: tabNets.length > 0 ? Math.max(...tabNets) : family.maxNetAmount,
        hasClassic,
        hasPremium,
        hasBothChannels: hasClassic && hasPremium,
      });
    }

    if (sortField) {
      mapped.sort((a, b) => {
        let valA: number | string = 0;
        let valB: number | string = 0;

        switch (sortField) {
          case "title":
            return sortDirection === "asc"
              ? a.familyTitle.localeCompare(b.familyTitle)
              : b.familyTitle.localeCompare(a.familyTitle);
          case "price":
            valA = a.minPrice;
            valB = b.minPrice;
            break;
          case "net":
            valA = a.minNetAmount;
            valB = b.minNetAmount;
            break;
          case "visits":
            valA = a.totalVisits;
            valB = b.totalVisits;
            break;
          case "sales":
            valA = a.totalSales7d;
            valB = b.totalSales7d;
            break;
          case "conversion":
            valA = a.conversionRate;
            valB = b.conversionRate;
            break;
          case "quality":
            valA = a.avgQualityScore ?? -1;
            valB = b.avgQualityScore ?? -1;
            break;
          case "stock":
            valA = a.totalStock;
            valB = b.totalStock;
            break;
          case "status":
            valA = a.primaryStatus === "active" ? 1 : 0;
            valB = b.primaryStatus === "active" ? 1 : 0;
            break;
        }

        if (valA < valB) return sortDirection === "asc" ? -1 : 1;
        if (valA > valB) return sortDirection === "asc" ? 1 : -1;
        return 0;
      });
    }

    return mapped;
  }, [
    familyGroups,
    statusTab,
    searchTerm,
    priceFilter,
    channelFilter,
    visitsFilter,
    salesFilter,
    conversionFilter,
    shippingFilter,
    sortField,
    sortDirection,
  ]);

  const filteredOptionsCount = useMemo(
    () =>
      processedFamilies.reduce(
        (acc, f) =>
          acc + f.variations.reduce((vAcc, v) => vAcc + v.sellingOptions.length, 0),
        0
      ),
    [processedFamilies]
  );

  const totalVariationsShown = useMemo(
    () => processedFamilies.reduce((acc, f) => acc + f.variations.length, 0),
    [processedFamilies]
  );

  const totalPages =
    pageSize > 0 ? Math.max(1, Math.ceil(processedFamilies.length / pageSize)) : 1;
  const safePage = Math.min(currentPage, totalPages);

  const paginatedFamilies = useMemo(() => {
    if (pageSize <= 0) return processedFamilies;
    const start = (safePage - 1) * pageSize;
    return processedFamilies.slice(start, start + pageSize);
  }, [processedFamilies, safePage, pageSize]);

  const renderSortIcon = (field: SortField) => {
    if (sortField !== field) {
      return (
        <ArrowUpDown className="w-3 h-3 text-slate-300 group-hover:text-slate-600 transition-colors" />
      );
    }
    return sortDirection === "asc" ? (
      <ArrowUp className="w-3 h-3 text-[#3483FA] font-bold" />
    ) : (
      <ArrowDown className="w-3 h-3 text-[#3483FA] font-bold" />
    );
  };

  if (familyGroups.length === 0) {
    return (
      <div className="py-12 text-center text-slate-400 text-xs">
        Nenhum anúncio carregado ainda. Clique em &quot;Sincronizar&quot; no topo direito para
        importar todos os seus anúncios do Mercado Livre.
      </div>
    );
  }

  void totalSaleOptions;

  /**
   * Renderiza as células empilhadas da direita (Colunas 3 a 9) para uma Opção de Venda (Clássico ou Premium)
   * idênticas à Central de Vendedores do Mercado Livre.
   */
  const renderOptionCells = (
    opt: SellingOptionItem,
    variation: GroupedVariationNode,
    isLastVisibleOption: boolean,
    hiddenOptionsCount: number,
    showAllOpts: boolean
  ) => {
    const units7d = opt.units7d ?? opt.sales7d;

    return (
      <>
        {/* Coluna 3: Preço + Atacado */}
        <td className="py-3.5 px-3 align-top">
          <div className="font-bold text-slate-900 text-[12.5px]">
            {formatBRL(opt.basePrice)}
          </div>
          {opt.hasPromo && (
            <div className="text-[11px] text-slate-700 mt-0.5">
              em promoção{" "}
              <strong className="font-semibold text-emerald-700">
                a {formatBRL(opt.price)}
              </strong>
              {opt.discountPct ? (
                <span className="ml-1 text-[10px] font-bold text-emerald-700">
                  ({opt.discountPct}% OFF)
                </span>
              ) : null}
            </div>
          )}
          {opt.hasWholesale && (
            <div
              className="text-[11px] text-slate-600 mt-1 flex items-center gap-1"
              title="Anúncio possui tabela de preços de atacado ativa no Mercado Livre"
            >
              <span>Com preços de atacado</span>
              <Info className="w-3 h-3 text-[#3483FA] shrink-0" />
            </div>
          )}
        </td>

        {/* Coluna 4: Condições (Clássico/Premium + Tarifa + Frete) */}
        <td className="py-3.5 px-3 align-top">
          <div className="flex items-center gap-1.5">
            <span className="font-semibold text-slate-900 text-[12px]">
              {opt.channelLabel}
            </span>
            {opt.isCatalog && (
              <span className="text-[9.5px] font-bold px-1.5 py-0.2 rounded bg-sky-100 text-sky-800 border border-sky-200">
                Catálogo
              </span>
            )}
          </div>
          <div className="text-[11px] text-slate-400 leading-tight mt-0.5">
            A pagar {formatBRL(opt.saleFeeAmount)}
          </div>

          <div className="text-[11.5px] font-semibold text-slate-800 mt-1.5 leading-tight">
            {opt.freeShipping
              ? "Você oferece frete grátis"
              : opt.shippingModeLabel || "Envio por conta do comprador"}
          </div>
          {opt.freeShipping && opt.shippingCost > 0 && (
            <div className="text-[11px] text-slate-400 leading-tight mt-0.5">
              A pagar {formatBRL(opt.shippingCost)}
            </div>
          )}
        </td>

        {/* Coluna 5: Você recebe */}
        <td className="py-3.5 px-3 align-top">
          <div className="font-bold text-slate-900 text-[12.5px] inline-flex items-center gap-1">
            <span>{formatBRL(opt.netAmount)}</span>
            <span
              title={`Cálculo líquido: ${formatBRL(opt.price)} − Tarifa ${formatBRL(
                opt.saleFeeAmount
              )} − Envio ${formatBRL(opt.shippingCost)} = ${formatBRL(opt.netAmount)}`}
              className="inline-flex"
            >
              <Info className="w-3.5 h-3.5 text-[#3483FA] shrink-0" />
            </span>
          </div>
        </td>

        {/* Coluna 6: Métricas últ. 7 dias (Visitas, Vendas pagas e Conversão) */}
        <td className="py-3.5 px-3 align-top">
          <div className="space-y-1 text-[11.5px] text-slate-700">
            <div
              className="flex items-center gap-1.5"
              title={`Visitas nos últimos 7 dias: ${opt.visits.toLocaleString("pt-BR")}`}
            >
              <Eye className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              {opt.visits > 0 ? (
                <>
                  <span className="font-semibold text-slate-800">
                    {opt.visits.toLocaleString("pt-BR")}
                  </span>
                  <span
                    className={`text-[9px] ${
                      opt.trend === "down" ? "text-rose-500" : "text-[#00A650]"
                    }`}
                  >
                    {opt.trend === "down" ? "▼" : "▲"}
                  </span>
                </>
              ) : (
                <span className="text-slate-400">-</span>
              )}
            </div>

            <div
              className="flex items-center gap-1.5"
              title={`Vendas pagas (7d): ${opt.sales7d} (${units7d} un. vendidas) | Vendas 30d: ${opt.sales30d} | Acumulado histórico: ${opt.sold} un.`}
            >
              <ShoppingCart className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              {opt.sales7d > 0 ? (
                <span className="font-semibold text-slate-800">
                  {opt.sales7d}
                  {units7d > opt.sales7d && (
                    <span className="text-[10px] font-normal text-slate-400 ml-1">
                      ({units7d} un.)
                    </span>
                  )}
                </span>
              ) : (
                <span className="text-slate-400">-</span>
              )}
            </div>

            <div
              className="flex items-center gap-1.5"
              title="Conversão nos últimos 7 dias (Vendas ÷ Visitas)"
            >
              <TrendingUp className="w-3.5 h-3.5 text-slate-400 shrink-0" />
              {opt.sales7d > 0 && opt.conversionRate > 0 ? (
                <span className="font-semibold text-slate-800">
                  {opt.conversionRate.toFixed(1).replace(".", ",")}%
                </span>
              ) : (
                <span className="text-slate-400">-</span>
              )}
            </div>
          </div>
        </td>

        {/* Coluna 7: Qualidade */}
        <td className="py-3.5 px-2.5 align-top text-center">
          <QualityGauge score={opt.qualityScore} objectivesCount={opt.objectivesCount} />
        </td>

        {/* Coluna 8: Experiência (Nova coluna idêntica ao ML) */}
        <td className="py-3.5 px-2.5 align-top text-center">
          <ExperienceBadge
            status={opt.experienceStatus}
            color={opt.experienceColor}
            score={opt.experienceScore}
          />
        </td>

        {/* Coluna 9: Status e recomendações */}
        <td className="py-3.5 px-3 align-top">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              {opt.status === "under_review" ? (
                <>
                  <div className="font-bold text-amber-700 text-[11.5px] flex items-center gap-1">
                    <AlertCircle className="w-3 h-3 text-amber-600 shrink-0" />
                    <span>Pendente para corrigir</span>
                  </div>
                  {opt.subStatus && (
                    <div className="text-[10.5px] text-slate-500 mt-0.5">
                      Motivo: {opt.subStatus}
                    </div>
                  )}
                </>
              ) : opt.status !== "active" ? (
                <>
                  <div className="font-bold text-slate-600 text-[11.5px]">
                    {opt.stock === 0 ? "Pausado (sem estoque)" : "Anúncio pausado"}
                  </div>
                  {opt.subStatus && (
                    <div className="text-[10.5px] text-slate-400 mt-0.5">
                      {opt.subStatus}
                    </div>
                  )}
                </>
              ) : opt.recommendationTitle ? (
                <>
                  <div className="font-bold text-slate-900 text-[11.5px] leading-snug">
                    {opt.recommendationTitle}
                  </div>
                  {opt.recommendationAction && (
                    <div className="text-[10.5px] text-slate-500 mt-0.5 leading-snug">
                      {opt.recommendationAction}
                    </div>
                  )}
                </>
              ) : opt.shippingType === "ml_full" ? (
                <>
                  <div className="font-bold text-emerald-800 text-[11.5px] flex items-center gap-1">
                    <Zap className="w-3 h-3 fill-emerald-600 text-emerald-600" />
                    <span>Mercado Envios Full</span>
                  </div>
                  <div className="text-[10.5px] text-slate-500 mt-0.5">
                    Anúncio com exposição máxima.
                  </div>
                </>
              ) : (
                <>
                  <div className="font-bold text-emerald-700 text-[11.5px]">
                    Anúncio ativo
                  </div>
                  <div className="text-[10.5px] text-slate-500 mt-0.5">
                    {opt.objectivesCount > 0
                      ? `${opt.objectivesCount} ${
                          opt.objectivesCount === 1
                            ? "objetivo pendente"
                            : "objetivos pendentes"
                        }`
                      : "Sem pendências de qualidade"}
                  </div>
                </>
              )}

              <div className="mt-2 flex flex-wrap items-center gap-1.5">
                <a
                  href={opt.permalink}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="px-2.5 py-1 rounded bg-[#E3EDFB] hover:bg-[#D4E4FA] text-[#3483FA] font-bold text-[10.5px] inline-flex items-center gap-1 transition-colors"
                >
                  <span>
                    {opt.status === "active" && opt.recommendationButton
                      ? opt.recommendationButton
                      : `Abrir #${opt.cleanMlbDigits}`}
                  </span>
                  <ExternalLink className="w-2.5 h-2.5" />
                </a>
              </div>

              {isLastVisibleOption && hiddenOptionsCount > 0 && (
                <div className="mt-2">
                  <button
                    type="button"
                    onClick={() => toggleExtraOptions(variation.variationKey)}
                    className="px-2.5 py-0.5 rounded-full border border-slate-200 bg-white hover:bg-slate-50 text-[#3483FA] font-semibold text-[10.5px] shadow-2xs inline-flex items-center gap-1 cursor-pointer"
                  >
                    <span>
                      {showAllOpts
                        ? "Ocultar opções extras"
                        : `Ver mais ${hiddenOptionsCount} ${
                            hiddenOptionsCount === 1 ? "opção" : "opções"
                          }`}
                    </span>
                    {showAllOpts ? (
                      <ChevronUp className="w-3 h-3" />
                    ) : (
                      <ChevronDown className="w-3 h-3" />
                    )}
                  </button>
                </div>
              )}
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              <MlStatusSwitch active={opt.status === "active"} />
              <MoreVertical className="w-4 h-4 text-slate-400" />
            </div>
          </div>
        </td>
      </>
    );
  };

  return (
    <div className="space-y-0">
      {/* ABAS DE STATUS ESTILO CENTRAL DE VENDEDORES DO MERCADO LIVRE */}
      <div className="px-3 pt-2.5 bg-white border-b border-slate-200 flex items-center justify-between gap-3 flex-wrap">
        <div className="flex items-center gap-1 overflow-x-auto">
          {(
            [
              { id: "all", label: "Todos", count: tabCounts.all },
              { id: "active", label: "Ativos", count: tabCounts.active },
              { id: "paused", label: "Pausados / Inativos", count: tabCounts.paused },
              {
                id: "pending_fix",
                label: "Com objetivos / Pendentes",
                count: tabCounts.pendingFix,
              },
              { id: "sales_7d", label: "Com vendas (7d)", count: tabCounts.sales7d },
              { id: "wholesale", label: "Com atacado", count: tabCounts.wholesale },
            ] as Array<{ id: StatusTab; label: string; count: number }>
          ).map((tab) => {
            const isSelected = statusTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => setStatusTab(tab.id)}
                className={`px-3 py-2 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap flex items-center gap-1.5 cursor-pointer ${
                  isSelected
                    ? "border-[#3483FA] text-[#3483FA]"
                    : "border-transparent text-slate-600 hover:text-slate-900 hover:border-slate-200"
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`px-1.5 py-0.2 rounded-full text-[10px] font-bold ${
                    isSelected
                      ? "bg-[#E3EDFB] text-[#3483FA]"
                      : "bg-slate-100 text-slate-600"
                  }`}
                >
                  {tab.count.toLocaleString("pt-BR")}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* BARRA DE PESQUISA E CONTROLES */}
      <div className="p-3 bg-slate-50 border-b border-slate-200 flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 text-xs">
        <div className="relative flex-1 max-w-lg">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Buscar por título, variação, SKU, #Família ou #MLB..."
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="w-full bg-white border border-slate-300 rounded pl-8 pr-8 py-1.5 text-xs text-slate-800 focus:outline-none focus:ring-1 focus:ring-[#3483FA] placeholder:text-slate-400"
          />
          {searchTerm && (
            <button
              type="button"
              onClick={() => setSearchTerm("")}
              className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
              title="Limpar busca"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={() => setShowColumnFilters((prev) => !prev)}
            className={`px-2.5 py-1.5 rounded font-semibold text-[11px] border flex items-center gap-1.5 transition-colors cursor-pointer ${
              showColumnFilters
                ? "bg-sky-50 text-[#3483FA] border-sky-300 shadow-2xs"
                : "bg-white text-slate-700 border-slate-200 hover:bg-slate-100"
            }`}
          >
            <SlidersHorizontal className="w-3.5 h-3.5 text-[#3483FA]" />
            <span>Filtrar e ordenar</span>
            {activeFiltersCount > 0 && (
              <span className="w-4 h-4 rounded-full bg-[#3483FA] text-white text-[9.5px] font-bold flex items-center justify-center">
                {activeFiltersCount}
              </span>
            )}
          </button>

          {activeFiltersCount > 0 && (
            <button
              type="button"
              onClick={clearAllFilters}
              className="px-2.5 py-1.5 bg-rose-50 border border-rose-200 hover:bg-rose-100 text-rose-700 rounded font-semibold text-[11px] flex items-center gap-1 transition-colors cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" />
              Limpar ({activeFiltersCount})
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              const multiVarFams = paginatedFamilies.filter(
                (f) => f.variations.length > 1
              );
              const anyCollapsed = multiVarFams.some(
                (f) => !isFamilyExpanded(f.groupKey)
              );
              const nextState: Record<string, boolean> = { ...expandedFamilies };
              multiVarFams.forEach((f) => {
                nextState[f.groupKey] = anyCollapsed;
              });
              setExpandedFamilies(nextState);
            }}
            className="px-2.5 py-1.5 bg-white border border-slate-200 hover:bg-slate-100 rounded text-slate-700 font-medium text-[11px] transition-colors cursor-pointer"
          >
            Expandir / Recolher Variações
          </button>
        </div>
      </div>

      {/* RESUMO DA SELEÇÃO E SELETOR DE PÁGINA */}
      <div className="px-4 py-2 bg-[#F5F5F5] border-b border-slate-200 flex items-center justify-between gap-2 flex-wrap text-[11px] text-slate-600">
        <div className="flex items-center gap-2 flex-wrap">
          <span className="font-bold text-slate-800">
            {processedFamilies.length.toLocaleString("pt-BR")}{" "}
            {processedFamilies.length === 1 ? "publicação" : "publicações"}
          </span>
          <span>•</span>
          <span>
            <strong>{totalVariationsShown.toLocaleString("pt-BR")}</strong> variações
          </span>
          <span>•</span>
          <span>
            <strong>{filteredOptionsCount.toLocaleString("pt-BR")}</strong> anúncios MLB
            (Clássico / Premium)
          </span>
        </div>

        <div className="flex items-center gap-2 text-[11px]">
          <label htmlFor="catalog-page-size" className="text-slate-500">
            Exibir:
          </label>
          <select
            id="catalog-page-size"
            value={pageSize}
            onChange={(e) => setPageSize(Number(e.target.value))}
            className="bg-white border border-slate-300 rounded px-1.5 py-0.5 text-[11px] font-semibold text-slate-700"
          >
            <option value={50}>50 por página</option>
            <option value={100}>100 por página</option>
            <option value={250}>250 por página</option>
            <option value={0}>Todos ({processedFamilies.length})</option>
          </select>
        </div>
      </div>

      {/* TABELA NO PADRÃO EXATO DO MERCADO LIVRE */}
      <div className="overflow-x-auto">
        <table className="w-full text-left border-collapse text-xs min-w-[1280px]">
          <thead>
            <tr className="bg-[#EDEDED] border-b border-slate-300 text-slate-700 font-semibold text-[11.5px] select-none">
              <th className="py-3 px-2.5 w-10 text-center">
                <input
                  type="checkbox"
                  aria-label="Selecionar todos os anúncios"
                  className="w-3.5 h-3.5 rounded border-slate-300 text-[#3483FA] focus:ring-0"
                />
              </th>

              <th
                onClick={() => handleSort("title")}
                className="py-3 px-3 min-w-[335px] cursor-pointer hover:bg-slate-200/70 transition-colors group border-r border-slate-200/80"
              >
                <div className="flex items-center justify-between gap-1">
                  <span>Publicação</span>
                  {renderSortIcon("title")}
                </div>
              </th>

              <th
                onClick={() => handleSort("price")}
                className="py-3 px-3 min-w-[155px] cursor-pointer hover:bg-slate-200/70 transition-colors group border-r border-slate-200/80"
              >
                <div className="flex items-center justify-between gap-1">
                  <span>Preço</span>
                  {renderSortIcon("price")}
                </div>
              </th>

              <th className="py-3 px-3 min-w-[180px] border-r border-slate-200/80">
                <span>Condições</span>
              </th>

              <th
                onClick={() => handleSort("net")}
                className="py-3 px-3 min-w-[125px] cursor-pointer hover:bg-slate-200/70 transition-colors group border-r border-slate-200/80"
              >
                <div className="flex items-center justify-between gap-1">
                  <span>Você recebe</span>
                  {renderSortIcon("net")}
                </div>
              </th>

              <th
                onClick={() => handleSort("visits")}
                className="py-3 px-3 min-w-[130px] cursor-pointer hover:bg-slate-200/70 transition-colors group border-r border-slate-200/80"
              >
                <div className="flex items-center justify-between gap-1">
                  <span>Métricas últ. 7 dias</span>
                  {renderSortIcon("visits")}
                </div>
              </th>

              <th
                onClick={() => handleSort("quality")}
                className="py-3 px-2.5 text-center min-w-[90px] cursor-pointer hover:bg-slate-200/70 transition-colors group border-r border-slate-200/80"
              >
                <div className="flex items-center justify-center gap-1">
                  <span>Qualidade</span>
                  {renderSortIcon("quality")}
                </div>
              </th>

              <th className="py-3 px-2.5 text-center min-w-[90px] border-r border-slate-200/80">
                <span>Experiência</span>
              </th>

              <th
                onClick={() => handleSort("status")}
                className="py-3 px-3 min-w-[220px] cursor-pointer hover:bg-slate-200/70 transition-colors group"
              >
                <div className="flex items-center justify-between gap-1">
                  <span>Status e recomendações</span>
                  {renderSortIcon("status")}
                </div>
              </th>
            </tr>

            {showColumnFilters && (
              <tr className="bg-slate-100 border-b border-slate-300 text-[11px]">
                <td className="py-1.5 px-2 text-center">
                  <Filter className="w-3.5 h-3.5 text-slate-400 mx-auto" />
                </td>
                <td className="py-1.5 px-3 border-r border-slate-200/80">
                  <input
                    type="text"
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                    placeholder="Filtrar por nome, SKU, #família ou #MLB..."
                    className="w-full bg-white border border-slate-300 rounded px-2 py-1 text-[11px] text-slate-800 focus:outline-none focus:border-[#3483FA]"
                  />
                </td>
                <td className="py-1.5 px-3 border-r border-slate-200/80">
                  <select
                    value={priceFilter}
                    onChange={(e) => setPriceFilter(e.target.value)}
                    aria-label="Filtrar por faixa de preço"
                    className="w-full bg-white border border-slate-300 rounded px-1.5 py-1 text-[11px] text-slate-700"
                  >
                    <option value="all">Todos os preços</option>
                    <option value="0-50">Até R$ 50</option>
                    <option value="50-100">R$ 50 a R$ 100</option>
                    <option value="100-200">R$ 100 a R$ 200</option>
                    <option value="200+">Acima de R$ 200</option>
                  </select>
                </td>
                <td className="py-1.5 px-3 border-r border-slate-200/80">
                  <select
                    value={channelFilter}
                    onChange={(e) => setChannelFilter(e.target.value)}
                    aria-label="Filtrar por condição de venda"
                    className="w-full bg-white border border-slate-300 rounded px-1.5 py-1 text-[11px] text-slate-700"
                  >
                    <option value="all">Clássico e Premium</option>
                    <option value="both">Ambos (Clássico + Premium)</option>
                    <option value="classic">Possui Clássico</option>
                    <option value="premium">Possui Premium</option>
                  </select>
                </td>
                <td className="py-1.5 px-3 border-r border-slate-200/80">
                  <select
                    value={shippingFilter}
                    onChange={(e) => setShippingFilter(e.target.value)}
                    aria-label="Filtrar por tipo de envio"
                    className="w-full bg-white border border-slate-300 rounded px-1.5 py-1 text-[11px] text-slate-700"
                  >
                    <option value="all">Todos os envios</option>
                    <option value="free">Com frete grátis</option>
                    <option value="buyer">Por conta do comprador</option>
                    <option value="ml_full">⚡ Mercado Envios Full</option>
                  </select>
                </td>
                <td className="py-1.5 px-3 border-r border-slate-200/80">
                  <select
                    value={salesFilter}
                    onChange={(e) => setSalesFilter(e.target.value)}
                    aria-label="Filtrar por volume de vendas"
                    className="w-full bg-white border border-slate-300 rounded px-1.5 py-1 text-[11px] text-slate-700"
                  >
                    <option value="all">Todas as métricas</option>
                    <option value="sales-7d">Com vendas nos últ. 7 dias</option>
                    <option value="with-sales">Com histórico de vendas</option>
                    <option value="no-sales">Sem vendas</option>
                  </select>
                </td>
                <td className="py-1.5 px-2 border-r border-slate-200/80">
                  <select
                    value={conversionFilter}
                    onChange={(e) => setConversionFilter(e.target.value)}
                    aria-label="Filtrar por conversão"
                    className="w-full bg-white border border-slate-300 rounded px-1 py-1 text-[11px] text-slate-700"
                  >
                    <option value="all">Todas conv.</option>
                    <option value="high">Conv. ≥ 5%</option>
                    <option value="medium">1,5% - 5%</option>
                    <option value="low">&lt; 1,5%</option>
                  </select>
                </td>
                <td className="py-1.5 px-2 border-r border-slate-200/80 text-center text-slate-400">
                  —
                </td>
                <td className="py-1.5 px-3 flex items-center justify-between gap-1.5">
                  <select
                    value={visitsFilter}
                    onChange={(e) => setVisitsFilter(e.target.value)}
                    aria-label="Filtrar por visitas"
                    className="flex-1 bg-white border border-slate-300 rounded px-1.5 py-1 text-[11px] text-slate-700"
                  >
                    <option value="all">Todas visitas</option>
                    <option value="500+">500+ visitas</option>
                    <option value="100+">100+ visitas</option>
                    <option value="10+">10+ visitas</option>
                    <option value="0-10">0 a 9 visitas</option>
                  </select>
                  <button
                    type="button"
                    onClick={clearAllFilters}
                    className="px-2 py-1 rounded bg-slate-200 hover:bg-slate-300 text-slate-700 text-[10px] font-bold transition-colors cursor-pointer"
                  >
                    Reset
                  </button>
                </td>
              </tr>
            )}
          </thead>

          <tbody>
            {paginatedFamilies.length === 0 ? (
              <tr>
                <td colSpan={9} className="py-12 text-center">
                  <div className="flex flex-col items-center justify-center space-y-2">
                    <Filter className="w-8 h-8 text-slate-300" />
                    <p className="text-xs font-semibold text-slate-700">
                      Nenhuma publicação corresponde aos filtros aplicados.
                    </p>
                    <button
                      type="button"
                      onClick={clearAllFilters}
                      className="px-3 py-1 bg-sky-50 text-[#3483FA] hover:bg-sky-100 border border-sky-300 rounded text-xs font-semibold transition-colors cursor-pointer"
                    >
                      Limpar Filtros
                    </button>
                  </div>
                </td>
              </tr>
            ) : (
              paginatedFamilies.map((family) => {
                const isSingleVariation = family.variations.length === 1;

                // ===============================================================
                // MODO 1 (RECOMENDADO — IGUAL AO MERCADO LIVRE):
                // Produto com apenas 1 Variação → Renderiza linha direta compacta
                // com Clássico + Premium empilhados (sem duplicar cabeçalho Pai!)
                // ===============================================================
                if (isSingleVariation) {
                  const singleVar = family.variations[0];
                  const showAllOpts = !!expandedExtraOptions[singleVar.variationKey];
                  const visibleOptions: SellingOptionItem[] = showAllOpts
                    ? singleVar.sellingOptions
                    : singleVar.sellingOptions.slice(0, 2);
                  const hiddenOptionsCount = Math.max(
                    0,
                    singleVar.sellingOptions.length - 2
                  );
                  const rowSpanCount = visibleOptions.length;

                  const hasDistinctVarAttribute =
                    singleVar.variationName &&
                    singleVar.variationName.trim().toLowerCase() !==
                      family.familyTitle.trim().toLowerCase();

                  return (
                    <React.Fragment key={family.groupKey}>
                      {visibleOptions.map((opt, optIdx) => {
                        const isFirstOption = optIdx === 0;
                        const isLastVisibleOption =
                          optIdx === visibleOptions.length - 1;

                        return (
                          <tr
                            key={opt.optionKey}
                            className={`bg-white hover:bg-slate-50/50 transition-colors ${
                              isFirstOption
                                ? "border-t-[6px] border-t-[#EDEDED]"
                                : "border-t border-slate-100"
                            }`}
                          >
                            {isFirstOption && (
                              <>
                                <td
                                  rowSpan={rowSpanCount}
                                  className="py-3.5 px-2.5 align-top text-center bg-white"
                                >
                                  <input
                                    type="checkbox"
                                    aria-label={`Selecionar ${family.familyTitle}`}
                                    className="w-3.5 h-3.5 rounded border-slate-300 text-[#3483FA] focus:ring-0 mt-1"
                                  />
                                </td>

                                <td
                                  rowSpan={rowSpanCount}
                                  className="py-3.5 px-3 align-top border-r border-slate-100 bg-white"
                                >
                                  <div className="flex items-start gap-3">
                                    {/* Miniatura + selo "Sem vídeo" igual ao print do ML */}
                                    <div className="flex flex-col items-center shrink-0">
                                      <a
                                        href={
                                          singleVar.mlbIds[0]?.permalink ||
                                          opt.permalink
                                        }
                                        target="_blank"
                                        rel="noopener noreferrer"
                                        className="w-14 h-14 rounded border border-slate-200 bg-white flex items-center justify-center overflow-hidden p-0.5 hover:border-[#3483FA] transition-colors"
                                        title="Abrir anúncio no Mercado Livre"
                                      >
                                        {singleVar.thumbnail || family.thumbnail ? (
                                          <img
                                            src={
                                              singleVar.thumbnail ||
                                              family.thumbnail ||
                                              ""
                                            }
                                            alt={family.familyTitle}
                                            className="w-full h-full object-contain"
                                          />
                                        ) : (
                                          <Tag className="w-5 h-5 text-slate-400" />
                                        )}
                                      </a>
                                      {singleVar.missingVideo && (
                                        <span
                                          className="mt-1 px-1.5 py-0.2 rounded bg-orange-50 text-orange-700 border border-orange-200 text-[9.5px] font-bold whitespace-nowrap"
                                          title="Este anúncio ainda não possui vídeo/clip cadastrado no Mercado Livre"
                                        >
                                          Sem vídeo
                                        </span>
                                      )}
                                    </div>

                                    <div className="min-w-0 flex-1">
                                      <div className="flex flex-wrap items-center gap-1.5">
                                        <a
                                          href={
                                            singleVar.mlbIds[0]?.permalink ||
                                            opt.permalink
                                          }
                                          target="_blank"
                                          rel="noopener noreferrer"
                                          className="font-bold text-slate-900 text-[12.5px] leading-snug hover:text-[#3483FA] transition-colors line-clamp-2"
                                          title={family.familyTitle}
                                        >
                                          {family.familyTitle}
                                        </a>
                                      </div>

                                      {hasDistinctVarAttribute && (
                                        <div className="mt-0.5">
                                          <span className="inline-block px-1.5 py-0.2 rounded bg-slate-100 text-slate-700 text-[10.5px] font-semibold">
                                            {singleVar.variationName}
                                          </span>
                                        </div>
                                      )}

                                      {/* Lista vertical de #MLBs igual ao Mercado Livre */}
                                      <div className="mt-1 space-y-0.5">
                                        {singleVar.mlbIds.map((mlbObj) => (
                                          <div
                                            key={mlbObj.externalId}
                                            className="flex items-center gap-1 text-[11px] text-slate-500 font-mono leading-tight"
                                          >
                                            <a
                                              href={mlbObj.permalink}
                                              target="_blank"
                                              rel="noopener noreferrer"
                                              className="hover:text-[#3483FA] hover:underline"
                                              title={`Abrir #${mlbObj.cleanDigits} (${mlbObj.channelLabel})`}
                                            >
                                              #{mlbObj.cleanDigits}
                                            </a>
                                            <CopyInlineButton
                                              text={mlbObj.cleanDigits}
                                              label={`#${mlbObj.cleanDigits}`}
                                            />
                                            <span className="font-sans text-[9.5px] font-semibold px-1 py-0 rounded bg-slate-100 text-slate-600">
                                              {mlbObj.channelLabel}
                                              {mlbObj.isCatalog ? " • Cat." : ""}
                                            </span>
                                          </div>
                                        ))}
                                      </div>

                                      {/* SKU */}
                                      {singleVar.sku && singleVar.sku !== "SEM-SKU" && (
                                        <div className="flex items-center gap-1 text-[11px] text-slate-500 mt-0.5">
                                          <span>SKU {singleVar.sku}</span>
                                          <CopyInlineButton
                                            text={singleVar.sku}
                                            label={`SKU ${singleVar.sku}`}
                                          />
                                        </div>
                                      )}

                                      {/* Depósito + Loja + #Família */}
                                      <div className="flex flex-wrap items-center gap-2 mt-1">
                                        <span className="text-[11.5px] font-semibold text-slate-800">
                                          Depósito:{" "}
                                          {singleVar.stock.toLocaleString("pt-BR")} un.
                                        </span>
                                        {family.storeName && (
                                          <span
                                            className={`px-1.5 py-0.2 rounded font-sans font-bold text-[9.5px] border ${
                                              family.platform === "shopee"
                                                ? "bg-orange-50 text-[#EE4D2D] border-orange-200"
                                                : "bg-amber-50 text-amber-900 border-amber-200"
                                            }`}
                                          >
                                            {family.platform === "shopee"
                                              ? "Shopee"
                                              : "ML"}{" "}
                                            • {family.storeName}
                                          </span>
                                        )}
                                        {family.isOfficialFamilyId && (
                                          <span
                                            className="inline-flex items-center gap-0.5 text-[10px] text-slate-400 font-mono"
                                            title="Código da Família (User Product Family ID)"
                                          >
                                            <span>Fam. #{family.familyId}</span>
                                            <CopyInlineButton
                                              text={family.familyId}
                                              label={`Família #${family.familyId}`}
                                            />
                                          </span>
                                        )}
                                      </div>

                                      {/* Vínculo ERP e Buybox */}
                                      <div className="mt-1.5 flex flex-wrap items-center gap-2">
                                        {erpLinks.schemaReady &&
                                          singleVar.mlbIds[0] &&
                                          (() => {
                                            const primaryMlb =
                                              singleVar.mlbIds[0].externalId.toUpperCase();
                                            const matchedLink =
                                              singleVar.mlbIds
                                                .map((m) =>
                                                  erpLinks.linkByExternalId.get(
                                                    m.externalId.toUpperCase()
                                                  )
                                                )
                                                .find(Boolean) ?? null;
                                            return (
                                              <ErpListingLinkBadge
                                                link={matchedLink}
                                                onInspect={(prod, qty) =>
                                                  setErpDetailState({
                                                    product: prod,
                                                    qty,
                                                    contextLabel: `Anúncio ${
                                                      matchedLink?.external_listing_id ||
                                                      primaryMlb
                                                    }`,
                                                  })
                                                }
                                                onLinkClick={() =>
                                                  setErpLinkModalState({
                                                    initialListing: {
                                                      platform: "mercadolivre",
                                                      external_listing_id:
                                                        matchedLink?.external_listing_id ||
                                                        primaryMlb,
                                                      listing_sku:
                                                        singleVar.sku &&
                                                        singleVar.sku !== "SEM-SKU"
                                                          ? singleVar.sku
                                                          : null,
                                                      listing_title:
                                                        family.familyTitle || primaryMlb,
                                                      listing_thumbnail:
                                                        singleVar.thumbnail ||
                                                        family.thumbnail ||
                                                        null,
                                                    },
                                                    existingLink: matchedLink,
                                                  })
                                                }
                                              />
                                            );
                                          })()}

                                        <Link
                                          href={`/inteligencia?q=${encodeURIComponent(
                                            family.familyTitle
                                          )}`}
                                          className="text-[10.5px] font-semibold text-[#3483FA] hover:underline"
                                        >
                                          Comparar Buybox →
                                        </Link>
                                      </div>
                                    </div>
                                  </div>
                                </td>
                              </>
                            )}

                            {renderOptionCells(
                              opt,
                              singleVar,
                              isLastVisibleOption,
                              hiddenOptionsCount,
                              showAllOpts
                            )}
                          </tr>
                        );
                      })}
                    </React.Fragment>
                  );
                }

                // ===============================================================
                // MODO 2: FAMÍLIA COM 2+ VARIAÇÕES → Cabeçalho Expansível + Filhos
                // ===============================================================
                const expanded = isFamilyExpanded(family.groupKey);

                return (
                  <React.Fragment key={family.groupKey}>
                    <tr className="bg-white hover:bg-slate-50/60 border-t-[6px] border-t-[#EDEDED] border-b border-b-slate-200 transition-colors">
                      <td className="py-3.5 px-2.5 align-top text-center">
                        <div className="flex flex-col items-center gap-2.5">
                          <input
                            type="checkbox"
                            aria-label={`Selecionar família ${family.familyTitle}`}
                            className="w-3.5 h-3.5 rounded border-slate-300 text-[#3483FA] focus:ring-0"
                          />
                          <button
                            type="button"
                            onClick={() => toggleFamily(family.groupKey)}
                            className="p-0.5 text-[#3483FA] hover:bg-sky-50 rounded transition-colors cursor-pointer"
                            title={
                              expanded
                                ? "Recolher variações"
                                : "Expandir variações"
                            }
                          >
                            {expanded ? (
                              <ChevronUp className="w-4 h-4 stroke-[2.5]" />
                            ) : (
                              <ChevronDown className="w-4 h-4 stroke-[2.5]" />
                            )}
                          </button>
                        </div>
                      </td>

                      <td className="py-3.5 px-3 align-top">
                        <div className="flex items-start gap-3">
                          <FamilyThumbnailCollage
                            thumbnails={family.collageThumbnails}
                            extraCount={family.extraPhotosCount}
                            title={family.familyTitle}
                          />
                          <div className="min-w-0 flex-1">
                            <button
                              type="button"
                              onClick={() => toggleFamily(family.groupKey)}
                              className="text-left font-bold text-slate-900 text-[12.5px] leading-snug hover:text-[#3483FA] transition-colors line-clamp-2 cursor-pointer"
                            >
                              {family.familyTitle}
                            </button>

                            <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500 font-mono mt-1">
                              <span>#{family.familyId}</span>
                              <CopyInlineButton
                                text={family.familyId}
                                label="ID da Família"
                              />
                              {family.storeName && (
                                <span
                                  className={`px-1.5 py-0.2 rounded font-sans font-bold text-[10px] border ${
                                    family.platform === "shopee"
                                      ? "bg-orange-50 text-[#EE4D2D] border-orange-200"
                                      : "bg-amber-50 text-amber-900 border-amber-200"
                                  }`}
                                >
                                  {family.platform === "shopee" ? "Shopee" : "ML"} •{" "}
                                  {family.storeName}
                                </span>
                              )}
                            </div>

                            <div className="text-[11.5px] font-semibold text-slate-700 mt-0.5">
                              Depósito: {family.totalStock.toLocaleString("pt-BR")} un.{" "}
                              <span className="text-slate-400 font-normal">
                                ({family.variations.length} variações)
                              </span>
                            </div>
                          </div>
                        </div>
                      </td>

                      <td className="py-3.5 px-3 align-top">
                        <div className="text-[12.5px] font-bold text-slate-900 leading-snug">
                          {family.minBasePrice === family.maxBasePrice ? (
                            <span>{formatBRL(family.minBasePrice)}</span>
                          ) : (
                            <span>
                              {formatBRL(family.minBasePrice)} a{" "}
                              {formatBRL(family.maxBasePrice)}
                            </span>
                          )}
                        </div>

                        {family.hasPromoInFamily && (
                          <div className="text-[11px] text-slate-700 mt-0.5 leading-snug">
                            em promoção{" "}
                            {family.minPromoPrice === family.maxPromoPrice ? (
                              <strong className="font-semibold text-emerald-700">
                                a {formatBRL(family.minPromoPrice)}
                              </strong>
                            ) : (
                              <span>
                                de{" "}
                                <strong className="font-semibold text-emerald-700">
                                  {formatBRL(family.minPromoPrice)}
                                </strong>{" "}
                                a{" "}
                                <strong className="font-semibold text-emerald-700">
                                  {formatBRL(family.maxPromoPrice)}
                                </strong>
                              </span>
                            )}
                          </div>
                        )}

                        {family.hasWholesaleInFamily && (
                          <div className="text-[11px] text-slate-600 mt-1 flex items-center gap-1">
                            <span>Com preços de atacado</span>
                            <Info className="w-3 h-3 text-[#3483FA] shrink-0" />
                          </div>
                        )}
                      </td>

                      <td className="py-3.5 px-3 align-top">
                        <div className="text-[12px] font-semibold text-slate-900">
                          {family.hasBothChannels
                            ? "Clássico e Premium"
                            : family.hasPremium
                            ? "Premium"
                            : "Clássico"}
                        </div>
                        <div className="text-[11px] text-slate-400 leading-tight mt-0.5">
                          Você paga até {formatBRL(family.maxSaleFee)}
                        </div>

                        <div className="text-[11.5px] font-semibold text-slate-800 mt-1.5 leading-tight">
                          {family.hasFreeShipping && family.hasBuyerShipping
                            ? "Com e sem frete grátis"
                            : family.hasFreeShipping
                            ? "Você oferece frete grátis"
                            : "Envio por conta do comprador"}
                        </div>
                        {family.maxShippingCost > 0 && (
                          <div className="text-[11px] text-slate-400 leading-tight mt-0.5">
                            Você paga até {formatBRL(family.maxShippingCost)}
                          </div>
                        )}
                      </td>

                      <td className="py-3.5 px-3 align-top">
                        <div className="text-[12.5px] font-bold text-slate-900 leading-snug inline-flex items-center gap-1 flex-wrap">
                          {family.minNetAmount === family.maxNetAmount ? (
                            <span>{formatBRL(family.minNetAmount)}</span>
                          ) : (
                            <span>
                              {formatBRL(family.minNetAmount)} a{" "}
                              {formatBRL(family.maxNetAmount)}
                            </span>
                          )}
                          <Info className="w-3.5 h-3.5 text-[#3483FA] shrink-0" />
                        </div>
                      </td>

                      <td className="py-3.5 px-3 align-top">
                        <div className="space-y-1 text-[11.5px] text-slate-700">
                          <div className="flex items-center gap-1.5">
                            <Eye className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            <span className="font-semibold text-slate-800">
                              {family.totalVisits > 0
                                ? family.totalVisits.toLocaleString("pt-BR")
                                : "-"}
                            </span>
                            {family.totalVisits > 0 && (
                              <span
                                className={`text-[9px] ${
                                  family.trend === "down"
                                    ? "text-rose-500"
                                    : "text-[#00A650]"
                                }`}
                              >
                                {family.trend === "down" ? "▼" : "▲"}
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5">
                            <ShoppingCart className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            <span className="font-semibold text-slate-800">
                              {family.totalSales7d > 0 ? family.totalSales7d : "-"}
                            </span>
                            {(family.totalUnits7d ?? 0) > family.totalSales7d && (
                              <span className="text-[10px] text-slate-400">
                                ({family.totalUnits7d} un.)
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-1.5">
                            <TrendingUp className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                            <span className="font-semibold text-slate-800">
                              {family.totalSales7d > 0 && family.conversionRate > 0
                                ? `${family.conversionRate
                                    .toFixed(1)
                                    .replace(".", ",")}%`
                                : "-"}
                            </span>
                          </div>
                        </div>
                      </td>

                      <td className="py-3.5 px-2.5 align-top text-center">
                        <QualityGauge
                          score={family.avgQualityScore}
                          objectivesCount={family.totalObjectives}
                          isParent
                        />
                      </td>

                      <td className="py-3.5 px-2.5 align-top text-center">
                        <ExperienceBadge
                          status={
                            family.variations[0]?.sellingOptions[0]?.experienceStatus
                          }
                          color={
                            family.variations[0]?.sellingOptions[0]?.experienceColor
                          }
                          score={
                            family.variations[0]?.sellingOptions[0]?.experienceScore
                          }
                        />
                      </td>

                      <td className="py-3.5 px-3 align-top">
                        <div className="flex items-start justify-between gap-2">
                          <div className="text-[11px] leading-snug">
                            {family.inactiveVariationsCount > 0 ? (
                              <>
                                <div className="font-bold text-amber-700">
                                  {family.inactiveVariationsCount}{" "}
                                  {family.inactiveVariationsCount === 1
                                    ? "variação pausada"
                                    : "variações pausadas"}
                                </div>
                                <div className="text-[10.5px] text-slate-500 mt-0.5">
                                  {family.variations.length} variações no total
                                </div>
                              </>
                            ) : (
                              <>
                                <div className="font-bold text-slate-800">
                                  Família ativa
                                </div>
                                <div className="text-[10.5px] text-slate-500 mt-0.5">
                                  {family.variations.length} variações ativas
                                </div>
                              </>
                            )}
                            <Link
                              href={`/inteligencia?q=${encodeURIComponent(
                                family.familyTitle
                              )}`}
                              className="inline-flex items-center gap-1 mt-1.5 text-[10.5px] font-semibold text-[#3483FA] hover:underline"
                            >
                              <span>Comparar Buybox →</span>
                            </Link>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <MlStatusSwitch active={family.primaryStatus === "active"} />
                            <MoreVertical className="w-4 h-4 text-slate-400" />
                          </div>
                        </div>
                      </td>
                    </tr>

                    {expanded &&
                      family.variations.map((variation: GroupedVariationNode) => {
                        const showAllOpts =
                          !!expandedExtraOptions[variation.variationKey];
                        const visibleOptions: SellingOptionItem[] = showAllOpts
                          ? variation.sellingOptions
                          : variation.sellingOptions.slice(0, 2);
                        const hiddenOptionsCount = Math.max(
                          0,
                          variation.sellingOptions.length - 2
                        );
                        const rowSpanCount = visibleOptions.length;

                        return (
                          <React.Fragment key={variation.variationKey}>
                            {visibleOptions.map((opt, optIdx) => {
                              const isFirstOption = optIdx === 0;
                              const isLastVisibleOption =
                                optIdx === visibleOptions.length - 1;

                              return (
                                <tr
                                  key={opt.optionKey}
                                  className={`bg-white hover:bg-slate-50/50 transition-colors ${
                                    isFirstOption
                                      ? "border-t border-slate-200"
                                      : "border-t border-slate-100"
                                  }`}
                                >
                                  {isFirstOption && (
                                    <>
                                      <td
                                        rowSpan={rowSpanCount}
                                        className="py-3.5 pl-6 pr-1 align-top text-center bg-slate-50/30"
                                      >
                                        <input
                                          type="checkbox"
                                          aria-label={`Selecionar variação ${variation.variationName}`}
                                          className="w-3.5 h-3.5 rounded border-slate-300 text-[#3483FA] focus:ring-0 mt-1"
                                        />
                                      </td>

                                      <td
                                        rowSpan={rowSpanCount}
                                        className="py-3.5 px-3 align-top border-r border-slate-100 bg-slate-50/30"
                                      >
                                        <div className="flex items-start gap-3">
                                          <div className="flex flex-col items-center shrink-0">
                                            <a
                                              href={
                                                variation.mlbIds[0]?.permalink ||
                                                opt.permalink
                                              }
                                              target="_blank"
                                              rel="noopener noreferrer"
                                              className="w-11 h-11 rounded border border-slate-200 bg-white flex items-center justify-center overflow-hidden p-0.5 hover:border-[#3483FA] transition-colors"
                                            >
                                              {variation.thumbnail ||
                                              family.thumbnail ? (
                                                <img
                                                  src={
                                                    variation.thumbnail ||
                                                    family.thumbnail ||
                                                    ""
                                                  }
                                                  alt={variation.variationName}
                                                  className="w-full h-full object-contain"
                                                />
                                              ) : (
                                                <Tag className="w-4 h-4 text-slate-400" />
                                              )}
                                            </a>
                                            {variation.missingVideo && (
                                              <span className="mt-1 px-1 py-0.2 rounded bg-orange-50 text-orange-700 border border-orange-200 text-[9px] font-bold whitespace-nowrap">
                                                Sem vídeo
                                              </span>
                                            )}
                                          </div>

                                          <div className="min-w-0 flex-1">
                                            <div
                                              className="font-bold text-slate-900 text-[12px] leading-snug line-clamp-2"
                                              title={variation.variationName}
                                            >
                                              {variation.variationName}
                                            </div>

                                            <div className="mt-1 space-y-0.5">
                                              {variation.mlbIds.map((mlbObj) => (
                                                <div
                                                  key={mlbObj.externalId}
                                                  className="flex items-center gap-1 text-[11px] text-slate-500 font-mono leading-tight"
                                                >
                                                  <a
                                                    href={mlbObj.permalink}
                                                    target="_blank"
                                                    rel="noopener noreferrer"
                                                    className="hover:text-[#3483FA] hover:underline"
                                                  >
                                                    #{mlbObj.cleanDigits}
                                                  </a>
                                                  <CopyInlineButton
                                                    text={mlbObj.cleanDigits}
                                                    label={`#${mlbObj.cleanDigits}`}
                                                  />
                                                  <span className="font-sans text-[9.5px] font-semibold px-1 py-0 rounded bg-slate-100 text-slate-600">
                                                    {mlbObj.channelLabel}
                                                    {mlbObj.isCatalog ? " • Cat." : ""}
                                                  </span>
                                                </div>
                                              ))}
                                            </div>

                                            {erpLinks.schemaReady &&
                                              variation.mlbIds[0] &&
                                              (() => {
                                                const primaryMlb =
                                                  variation.mlbIds[0].externalId.toUpperCase();
                                                const matchedLink =
                                                  variation.mlbIds
                                                    .map((m) =>
                                                      erpLinks.linkByExternalId.get(
                                                        m.externalId.toUpperCase()
                                                      )
                                                    )
                                                    .find(Boolean) ?? null;
                                                return (
                                                  <ErpListingLinkBadge
                                                    link={matchedLink}
                                                    onInspect={(prod, qty) =>
                                                      setErpDetailState({
                                                        product: prod,
                                                        qty,
                                                        contextLabel: `Anúncio ${
                                                          matchedLink?.external_listing_id ||
                                                          primaryMlb
                                                        }`,
                                                      })
                                                    }
                                                    onLinkClick={() =>
                                                      setErpLinkModalState({
                                                        initialListing: {
                                                          platform: "mercadolivre",
                                                          external_listing_id:
                                                            matchedLink?.external_listing_id ||
                                                            primaryMlb,
                                                          listing_sku:
                                                            variation.sku &&
                                                            variation.sku !== "SEM-SKU"
                                                              ? variation.sku
                                                              : null,
                                                          listing_title:
                                                            variation.variationName ||
                                                            primaryMlb,
                                                          listing_thumbnail:
                                                            variation.thumbnail ||
                                                            family.thumbnail ||
                                                            null,
                                                        },
                                                        existingLink: matchedLink,
                                                      })
                                                    }
                                                  />
                                                );
                                              })()}

                                            {variation.sku &&
                                              variation.sku !== "SEM-SKU" && (
                                                <div className="flex items-center gap-1 text-[11px] text-slate-500 mt-0.5">
                                                  <span>SKU {variation.sku}</span>
                                                  <CopyInlineButton
                                                    text={variation.sku}
                                                    label={`SKU ${variation.sku}`}
                                                  />
                                                </div>
                                              )}

                                            <div className="text-[11.5px] font-semibold text-slate-800 mt-1">
                                              Depósito:{" "}
                                              {variation.stock.toLocaleString("pt-BR")} un.
                                            </div>
                                          </div>
                                        </div>
                                      </td>
                                    </>
                                  )}

                                  {renderOptionCells(
                                    opt,
                                    variation,
                                    isLastVisibleOption,
                                    hiddenOptionsCount,
                                    showAllOpts
                                  )}
                                </tr>
                              );
                            })}
                          </React.Fragment>
                        );
                      })}
                  </React.Fragment>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* PAGINAÇÃO RODAPÉ */}
      {pageSize > 0 && totalPages > 1 && (
        <div className="px-4 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-3 flex-wrap text-xs">
          <div className="text-slate-600">
            Página <strong>{safePage}</strong> de <strong>{totalPages}</strong> (
            {processedFamilies.length.toLocaleString("pt-BR")} publicações)
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              disabled={safePage <= 1}
              onClick={() => setCurrentPage((p) => Math.max(1, p - 1))}
              className="px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 font-semibold inline-flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed"
            >
              <ChevronLeft className="w-3.5 h-3.5" />
              <span>Anterior</span>
            </button>
            <button
              type="button"
              disabled={safePage >= totalPages}
              onClick={() => setCurrentPage((p) => Math.min(totalPages, p + 1))}
              className="px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 disabled:opacity-40 font-semibold inline-flex items-center gap-1 cursor-pointer disabled:cursor-not-allowed"
            >
              <span>Próxima</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      )}

      <LinkListingModal
        open={Boolean(erpLinkModalState)}
        products={erpLinks.products}
        initialListing={erpLinkModalState?.initialListing ?? null}
        existingLink={erpLinkModalState?.existingLink ?? null}
        onClose={() => setErpLinkModalState(null)}
        onSaved={() => erpLinks.refresh()}
      />

      <ProductDetailDrawer
        open={Boolean(erpDetailState)}
        product={erpDetailState?.product ?? null}
        links={erpLinks.links}
        quantityMultiplier={erpDetailState?.qty ?? 1}
        contextLabel={erpDetailState?.contextLabel}
        onClose={() => setErpDetailState(null)}
      />
    </div>
  );
}
