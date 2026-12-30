"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  ArrowLeftRight,
  BookmarkCheck,
  Calculator,
  CheckCircle2,
  CloudDownload,
  ExternalLink,
  History,
  Info,
  Loader2,
  Package,
  Plus,
  Save,
  ShieldCheck,
  Target,
  Trash2,
  X,
} from "lucide-react";
import type { PsychologicalRoundingMode } from "@/lib/pricing/decimal";
import type { PricingListingRowDto } from "@/lib/pricing/pricing-repository";
import type {
  ForwardCalculatedResult,
  ForwardCalculationResult,
  ReverseCalculationResult,
  ValueOrigin,
} from "@/lib/pricing/types";
import {
  apiGetListingProductsCatalog,
  apiGetMlReadOnlyQuote,
  apiGetSavedSimulations,
  apiRunPricingSimulation,
  apiSaveListingProducts,
  apiSaveListingTargetMargin,
  apiSaveSkuCost,
  computeCommissionAmountFromPct,
  computeCommissionPctFromAmount,
  formatCurrencyPtBr,
  formatDateTimePtBr,
  formatOriginLabelPtBr,
  formatPctPtBr,
  ROUNDING_MODE_LABELS_PT_BR,
  type PricingCatalogProductOptionDto,
  type PricingPermissionsDto,
  type PricingProfileRecordDto,
} from "@/lib/pricing/pricing-client";

interface ListingSimulationDrawerProps {
  listing: PricingListingRowDto | null;
  allVisibleListings: PricingListingRowDto[];
  profiles: PricingProfileRecordDto[];
  permissions: PricingPermissionsDto;
  defaultRoundingMode: PsychologicalRoundingMode;
  onClose: () => void;
  onSavedDataChanged: () => void;
}

export function ListingSimulationDrawer({
  listing,
  allVisibleListings,
  profiles,
  permissions,
  defaultRoundingMode,
  onClose,
  onSavedDataChanged,
}: ListingSimulationDrawerProps) {
  const [mode, setMode] = useState<"price_to_margin" | "margin_to_price">(
    "price_to_margin"
  );
  const [selectedProfileId, setSelectedProfileId] = useState<string>("");
  const [priceMode, setPriceMode] = useState<"active_promo" | "base_full">(
    "active_promo"
  );
  const [priceInput, setPriceInput] = useState<string>("");
  const [targetMarginInput, setTargetMarginInput] = useState<string>("20.00");
  const [roundingMode, setRoundingMode] =
    useState<PsychologicalRoundingMode>(defaultRoundingMode);

  const [costInput, setCostInput] = useState<string>("");
  const [costOrigin, setCostOrigin] = useState<ValueOrigin>("manual");
  const [ipiInput, setIpiInput] = useState<string>("0");
  const [ipiOrigin, setIpiOrigin] = useState<ValueOrigin>("manual");

  const [commissionPctInput, setCommissionPctInput] = useState<string>("11.50");
  const [commissionRsInput, setCommissionRsInput] = useState<string>("0.00");
  const [commissionOrigin, setCommissionOrigin] = useState<ValueOrigin>("api_ml");
  const [fixedFeeInput, setFixedFeeInput] = useState<string>("0.00");
  const [fixedFeeOrigin, setFixedFeeOrigin] = useState<ValueOrigin>("api_ml");
  const [shippingInput, setShippingInput] = useState<string>("0.00");
  const [shippingOrigin, setShippingOrigin] = useState<ValueOrigin>("api_ml");
  const [rebateInput, setRebateInput] = useState<string>("0.00");

  const [notesInput, setNotesInput] = useState<string>("");
  const [persistProfileOnSave, setPersistProfileOnSave] = useState<boolean>(true);

  const [simulating, setSimulating] = useState<boolean>(false);
  const [savingCost, setSavingCost] = useState<boolean>(false);
  const [alertTargetMarginInput, setAlertTargetMarginInput] = useState<string>("");
  const [alertHighDeltaInput, setAlertHighDeltaInput] = useState<string>("5");
  const [savingTargetMargin, setSavingTargetMargin] = useState<boolean>(false);
  const [quotingMl, setQuotingMl] = useState<boolean>(false);
  const [mlQuoteBanner, setMlQuoteBanner] = useState<string | null>(null);
  const [simError, setSimError] = useState<string | null>(null);
  const [feedbackMsg, setFeedbackMsg] = useState<string | null>(null);

  const [simOutput, setSimOutput] = useState<{
    mode: "price_to_margin" | "margin_to_price";
    result: ForwardCalculationResult | ReverseCalculationResult;
  } | null>(null);

  const [savedHistory, setSavedHistory] = useState<Array<Record<string, any>>>([]);
  const [loadingHistory, setLoadingHistory] = useState<boolean>(false);

  // Vínculo de 1 ou mais produtos (Kit) diretamente no anúncio
  const [productCatalog, setProductCatalog] = useState<PricingCatalogProductOptionDto[]>([]);
  const [loadingCatalog, setLoadingCatalog] = useState<boolean>(false);
  const [linkedItemsDraft, setLinkedItemsDraft] = useState<
    Array<{ productId: string; quantity: number }>
  >([]);
  const [kitNameDraft, setKitNameDraft] = useState<string>("");
  const [productSearchQuery, setProductSearchQuery] = useState<string>("");
  const [selectedAddProductId, setSelectedAddProductId] = useState<string>("");
  const [selectedAddQty, setSelectedAddQty] = useState<string>("1");
  const [savingLinkedProducts, setSavingLinkedProducts] = useState<boolean>(false);

  const lastInitializedKeyRef = useRef<string | null>(null);
  const quoteSeqRef = useRef<number>(0);
  const lastQuotedPriceKeyRef = useRef<string>("");
  const latestFormRef = useRef({
    mode,
    selectedProfileId,
    priceInput,
    targetMarginInput,
    roundingMode,
    costInput,
    costOrigin,
    ipiInput,
    ipiOrigin,
    rebateInput,
  });
  latestFormRef.current = {
    mode,
    selectedProfileId,
    priceInput,
    targetMarginInput,
    roundingMode,
    costInput,
    costOrigin,
    ipiInput,
    ipiOrigin,
    rebateInput,
  };

  const loadHistory = useCallback(async (canonicalKey: string) => {
    setLoadingHistory(true);
    try {
      const res = await apiGetSavedSimulations(canonicalKey);
      setSavedHistory(res.simulations ?? []);
    } catch {
      setSavedHistory([]);
    } finally {
      setLoadingHistory(false);
    }
  }, []);

  const fetchAndApplyMlLiveQuote = useCallback(
    async (
      targetListing: PricingListingRowDto,
      rawPriceToQuote: string,
      options?: { silentError?: boolean; autoRecalculate?: boolean }
    ) => {
      if (targetListing.platform !== "mercadolivre") return null;
      const numericPrice = Number(String(rawPriceToQuote || "").trim().replace(",", "."));
      if (!Number.isFinite(numericPrice) || numericPrice <= 0) return null;

      const normalizedPrice = numericPrice.toFixed(2);
      const listingType =
        targetListing.marketplaceInputs.listingType === "premium" ? "premium" : "classic";
      const quoteKey = `${targetListing.canonicalListingKey}|${normalizedPrice}|${listingType}`;
      lastQuotedPriceKeyRef.current = quoteKey;

      const reqSeq = ++quoteSeqRef.current;
      setQuotingMl(true);
      if (!options?.silentError) {
        setSimError(null);
      }

      try {
        const { quote } = await apiGetMlReadOnlyQuote({
          canonicalListingKey: targetListing.canonicalListingKey,
          sellerId: targetListing.sellerId,
          externalItemId: targetListing.externalItemId,
          simulatedPriceRs: normalizedPrice,
          listingType,
          freeShipping: Boolean(targetListing.marketplaceInputs.freeShipping),
        });

        if (reqSeq !== quoteSeqRef.current) return null;

        setCommissionPctInput(quote.commissionPctPoints);
        setCommissionRsInput(
          quote.commissionAmountRs ??
            computeCommissionAmountFromPct(quote.simulatedPriceRs, quote.commissionPctPoints)
        );
        setCommissionOrigin(quote.origin);
        setFixedFeeInput(quote.fixedFeeRs);
        setFixedFeeOrigin(quote.origin);
        setShippingInput(quote.sellerShippingRs);
        setShippingOrigin(quote.origin);

        setMlQuoteBanner(
          `${quote.message} — Comissão: ${formatPctPtBr(quote.commissionPctPoints)} (${formatCurrencyPtBr(
            quote.commissionAmountRs ?? quote.saleFeeAmountRs
          )}) • Frete Vendedor: ${formatCurrencyPtBr(quote.sellerShippingRs)} (${formatDateTimePtBr(
            quote.quotedAt
          )}${quote.fromCache ? " • Cache 30 min" : ""})`
        );

        // Se o usuário já preencheu custo > 0, recalcula automaticamente a margem com os dados reais da API
        const live = latestFormRef.current;
        const parsedCost = Number(String(live.costInput || "").trim().replace(",", "."));
        if (options?.autoRecalculate && Number.isFinite(parsedCost) && parsedCost > 0) {
          const simRes = await apiRunPricingSimulation({
            canonicalListingKey: targetListing.canonicalListingKey,
            platform: targetListing.platform,
            sellerId: targetListing.sellerId,
            externalItemId: targetListing.externalItemId,
            externalVariationId: targetListing.externalVariationId,
            internalProductId: targetListing.internalProductId,
            profileId: live.selectedProfileId,
            mode: live.mode,
            priceRs: live.mode === "price_to_margin" ? normalizedPrice : undefined,
            targetMarginPctPoints:
              live.mode === "margin_to_price" ? live.targetMarginInput : undefined,
            psychologicalRounding: live.roundingMode,
            currentListingPriceRs: targetListing.selectedPriceRs,
            costRs: live.costInput,
            costOrigin: live.costOrigin,
            ipiPctPoints: live.ipiInput === "" ? "0" : live.ipiInput,
            ipiOrigin: live.ipiOrigin,
            marketplace: {
              commissionPctPoints: quote.commissionPctPoints,
              commissionOrigin: quote.origin,
              fixedFeeRs: quote.fixedFeeRs,
              fixedFeeOrigin: quote.origin,
              sellerShippingRs: quote.sellerShippingRs,
              shippingOrigin: quote.origin,
              marketplaceRebateRs: live.rebateInput || "0",
              rebateOrigin: "manual",
              listingType,
              freeShipping: targetListing.marketplaceInputs.freeShipping ?? false,
              lastSyncedAt: targetListing.lastSyncedAt,
            },
            saveSnapshot: false,
            persistSelectedProfileOnListing: false,
          }).catch(() => null);

          if (simRes && reqSeq === quoteSeqRef.current) {
            setSimOutput({ mode: simRes.mode, result: simRes.result });
          }
        }

        return quote;
      } catch (err) {
        if (!options?.silentError && reqSeq === quoteSeqRef.current) {
          setSimError(
            err instanceof Error
              ? err.message
              : "Não foi possível cotar tarifa e frete na API do Mercado Livre."
          );
        }
        return null;
      } finally {
        if (reqSeq === quoteSeqRef.current) {
          setQuotingMl(false);
        }
      }
    },
    []
  );

  useEffect(() => {
    if (!listing) {
      lastInitializedKeyRef.current = null;
      lastQuotedPriceKeyRef.current = "";
      return;
    }
    if (lastInitializedKeyRef.current === listing.canonicalListingKey) {
      return;
    }
    lastInitializedKeyRef.current = listing.canonicalListingKey;

    const fallbackProfileId =
      listing.selectedProfileId ||
      profiles.find((p) => p.isActive)?.id ||
      profiles[0]?.id ||
      "";

    setMode("price_to_margin");
    setSelectedProfileId(fallbackProfileId);
    setPriceMode(listing.hasActivePromotion ? "active_promo" : "base_full");
    setPriceInput(listing.activePriceRs);
    setTargetMarginInput(
      listing.calculation.status === "ok" &&
        listing.calculation.marginPctOnNetRevenue
        ? listing.calculation.marginPctOnNetRevenue
        : "20.00"
    );
    setRoundingMode(defaultRoundingMode);

    setCostInput(listing.costRs ?? "");
    setCostOrigin((listing.costOrigin as ValueOrigin) || "manual");
    setIpiInput(listing.ipiPctPoints ?? "0");
    setIpiOrigin((listing.ipiOrigin as ValueOrigin) || "manual");

    const initPct = String(listing.marketplaceInputs.commissionPctPoints ?? "11.50");
    const initCommRs =
      listing.marketplaceInputs.commissionAmountRs ??
      computeCommissionAmountFromPct(listing.selectedPriceRs, initPct);

    setCommissionPctInput(initPct);
    setCommissionRsInput(initCommRs);
    setCommissionOrigin(listing.marketplaceInputs.commissionOrigin ?? "api_ml");
    setFixedFeeInput(String(listing.marketplaceInputs.fixedFeeRs ?? "0.00"));
    setFixedFeeOrigin(listing.marketplaceInputs.fixedFeeOrigin ?? "api_ml");
    setShippingInput(String(listing.marketplaceInputs.sellerShippingRs ?? "0.00"));
    setShippingOrigin(listing.marketplaceInputs.shippingOrigin ?? "api_ml");
    setRebateInput(String(listing.marketplaceInputs.marketplaceRebateRs ?? "0.00"));
    setAlertTargetMarginInput(
      listing.targetMarginAlert?.targetMarginPctPoints
        ? String(Number(listing.targetMarginAlert.targetMarginPctPoints))
        : ""
    );
    setAlertHighDeltaInput(
      listing.targetMarginAlert?.targetMarginHighDeltaPct
        ? String(Number(listing.targetMarginAlert.targetMarginHighDeltaPct))
        : "5"
    );

    setNotesInput("");
    setMlQuoteBanner(null);
    setSimError(null);
    setFeedbackMsg(null);
    setSimOutput({
      mode: "price_to_margin",
      result: listing.calculation,
    });

    loadHistory(listing.canonicalListingKey);

    // Carrega catálogo de produtos ERP + vínculo atual (simples ou kit) deste anúncio
    setLoadingCatalog(true);
    setProductSearchQuery("");
    setSelectedAddProductId("");
    setSelectedAddQty("1");
    void apiGetListingProductsCatalog({
      platform: listing.platform,
      externalItemId: listing.externalItemId,
    })
      .then((res) => {
        setProductCatalog(res.catalog ?? []);
        setLinkedItemsDraft(res.currentSelection?.items ?? []);
        setKitNameDraft(
          res.currentSelection?.kitName || `Kit — ${listing.title}`.slice(0, 120)
        );
      })
      .catch(() => {
        setProductCatalog([]);
        setLinkedItemsDraft([]);
      })
      .finally(() => setLoadingCatalog(false));

    // Cotação automática na API oficial do Mercado Livre ao abrir o anúncio (comissão % + R$ e frete vendedor real)
    if (listing.platform === "mercadolivre") {
      void fetchAndApplyMlLiveQuote(listing, listing.selectedPriceRs, {
        silentError: true,
        autoRecalculate: true,
      });
    }
  }, [listing, profiles, defaultRoundingMode, loadHistory, fetchAndApplyMlLiveQuote]);

  // Ao digitar novo Preço de Venda Simulado no modo Preço -> Margem em anúncio ML, atualiza tarifas e frete automaticamente via API
  useEffect(() => {
    if (!listing || listing.platform !== "mercadolivre" || mode !== "price_to_margin") {
      return;
    }
    const parsed = Number(String(priceInput || "").trim().replace(",", "."));
    if (!Number.isFinite(parsed) || parsed <= 0) return;

    const listingType =
      listing.marketplaceInputs.listingType === "premium" ? "premium" : "classic";
    const candidateKey = `${listing.canonicalListingKey}|${parsed.toFixed(2)}|${listingType}`;
    if (candidateKey === lastQuotedPriceKeyRef.current) return;

    const timer = setTimeout(() => {
      void fetchAndApplyMlLiveQuote(listing, parsed.toFixed(2), {
        silentError: true,
        autoRecalculate: true,
      });
    }, 550);

    return () => clearTimeout(timer);
  }, [listing, mode, priceInput, fetchAndApplyMlLiveQuote]);

  const siblingListings = useMemo(() => {
    if (!listing) return [];
    return allVisibleListings.filter((other) => {
      if (other.canonicalListingKey === listing.canonicalListingKey) return true;
      if (
        listing.internalProductId &&
        other.internalProductId === listing.internalProductId
      ) {
        return true;
      }
      if (
        listing.sku &&
        other.sku &&
        listing.sku.trim().toUpperCase() === other.sku.trim().toUpperCase()
      ) {
        return true;
      }
      return false;
    });
  }, [listing, allVisibleListings]);

  const catalogById = useMemo(
    () => new Map(productCatalog.map((p) => [p.id, p])),
    [productCatalog]
  );

  const filteredCatalogOptions = useMemo(() => {
    const rawQ = productSearchQuery.trim();
    const q = rawQ
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .toLowerCase();
    const qNoZeros = q.replace(/^0+/, "");

    const matchField = (val?: string | null) => {
      if (!val) return false;
      const norm = val
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase();
      if (norm.includes(q)) return true;
      if (qNoZeros.length >= 3 && norm.replace(/^0+/, "").includes(qNoZeros)) return true;
      return false;
    };

    return productCatalog
      .filter((p) => p.productType !== "kit")
      .filter((p) => {
        if (!q) return true;
        return (
          matchField(p.protheusCode) ||
          matchField(p.code) ||
          matchField(p.sku) ||
          matchField(p.name) ||
          matchField(p.category)
        );
      });
  }, [productCatalog, productSearchQuery]);

  // Auto-seleciona o produto quando a busca encontra correspondência exata ou resultado único
  useEffect(() => {
    const q = productSearchQuery.trim().toLowerCase();
    if (!q) return;
    if (filteredCatalogOptions.length === 1) {
      setSelectedAddProductId(filteredCatalogOptions[0].id);
      return;
    }
    const exact = filteredCatalogOptions.find(
      (p) =>
        (p.protheusCode || "").toLowerCase() === q ||
        p.code.toLowerCase() === q ||
        p.sku.toLowerCase() === q
    );
    if (exact) {
      setSelectedAddProductId(exact.id);
    } else if (
      selectedAddProductId &&
      !filteredCatalogOptions.some((p) => p.id === selectedAddProductId)
    ) {
      setSelectedAddProductId("");
    }
  }, [productSearchQuery, filteredCatalogOptions, selectedAddProductId]);

  if (!listing) return null;

  const handleAddProductToListingDraft = (explicitProductId?: string) => {
    const targetId = explicitProductId ?? selectedAddProductId;
    if (!targetId) return;
    const qty = Math.max(1, Number(selectedAddQty.replace(",", ".")) || 1);
    setLinkedItemsDraft((prev) => {
      const idx = prev.findIndex((i) => i.productId === targetId);
      if (idx >= 0) {
        return prev.map((it, i) =>
          i === idx ? { ...it, quantity: it.quantity + qty } : it
        );
      }
      return [...prev, { productId: targetId, quantity: qty }];
    });
    setSelectedAddProductId("");
    setProductSearchQuery("");
    setSelectedAddQty("1");
  };

  const handleSaveLinkedProducts = async () => {
    setSavingLinkedProducts(true);
    setSimError(null);
    setFeedbackMsg(null);
    try {
      const res = await apiSaveListingProducts({
        canonicalListingKey: listing.canonicalListingKey,
        platform: listing.platform,
        sellerId: listing.sellerId,
        externalItemId: listing.externalItemId,
        listingSku: listing.sku,
        listingTitle: listing.title,
        listingThumbnail: listing.thumbnailUrl,
        kitName: linkedItemsDraft.length >= 2 ? kitNameDraft.trim() || null : null,
        profileId: selectedProfileId || null,
        items: linkedItemsDraft,
      });

      if (res.resolvedCostRs) {
        setCostInput(res.resolvedCostRs);
        setCostOrigin(res.isKit ? "erp_kit_weighted" : "erp_product_computed");
      }
      if (res.resolvedIpiPctPoints !== null && res.resolvedIpiPctPoints !== undefined) {
        setIpiInput(res.resolvedIpiPctPoints);
        setIpiOrigin(res.isKit ? "erp_kit_weighted" : "erp_product_computed");
      }
      if (res.resolvedProfileId) {
        setSelectedProfileId(res.resolvedProfileId);
      }

      setFeedbackMsg(res.message);
      onSavedDataChanged();
    } catch (err) {
      setSimError(
        err instanceof Error ? err.message : "Erro ao vincular produtos ao anúncio."
      );
    } finally {
      setSavingLinkedProducts(false);
    }
  };

  const activeReferencePriceForCommission =
    mode === "margin_to_price" &&
    simOutput?.mode === "margin_to_price" &&
    simOutput.result.status === "ok" &&
    "suggestedPriceRs" in simOutput.result
      ? simOutput.result.suggestedPriceRs
      : priceInput || listing.selectedPriceRs;

  const handleSwitchPromoOrBase = (nextMode: "active_promo" | "base_full") => {
    setPriceMode(nextMode);
    const nextPrice =
      nextMode === "active_promo" && listing.promoPriceRs
        ? listing.promoPriceRs
        : listing.baseFullPriceRs;
    setPriceInput(nextPrice);
    setCommissionRsInput(computeCommissionAmountFromPct(nextPrice, commissionPctInput));
    if (listing.platform === "mercadolivre") {
      void fetchAndApplyMlLiveQuote(listing, nextPrice, {
        silentError: true,
        autoRecalculate: true,
      });
    }
  };

  const executeSimulation = async (saveSnapshot: boolean) => {
    setSimError(null);
    setFeedbackMsg(null);

    if (!costInput || Number(costInput.replace(",", ".")) <= 0) {
      setSimError(
        "Informe um custo unitário maior que zero para executar a simulação (você pode usar só nesta simulação ou salvar no cadastro do SKU)."
      );
      return;
    }

    setSimulating(true);
    try {
      let currentCommPct = commissionPctInput;
      let currentCommOrigin = commissionOrigin;
      let currentFixedFee = fixedFeeInput || "0";
      let currentFixedOrigin = fixedFeeOrigin;
      let currentShipping = shippingInput || "0";
      let currentShipOrigin = shippingOrigin;

      let res = await apiRunPricingSimulation({
        canonicalListingKey: listing.canonicalListingKey,
        platform: listing.platform,
        sellerId: listing.sellerId,
        externalItemId: listing.externalItemId,
        externalVariationId: listing.externalVariationId,
        internalProductId: listing.internalProductId,
        profileId: selectedProfileId,
        mode,
        priceRs: mode === "price_to_margin" ? priceInput : undefined,
        targetMarginPctPoints:
          mode === "margin_to_price" ? targetMarginInput : undefined,
        psychologicalRounding: roundingMode,
        currentListingPriceRs: listing.selectedPriceRs,
        costRs: costInput,
        costOrigin,
        ipiPctPoints: ipiInput === "" ? "0" : ipiInput,
        ipiOrigin,
        marketplace: {
          commissionPctPoints: currentCommPct,
          commissionOrigin: currentCommOrigin,
          fixedFeeRs: currentFixedFee,
          fixedFeeOrigin: currentFixedOrigin,
          sellerShippingRs: currentShipping,
          shippingOrigin: currentShipOrigin,
          marketplaceRebateRs: rebateInput || "0",
          rebateOrigin: "manual",
          listingType: listing.marketplaceInputs.listingType ?? "any",
          freeShipping: listing.marketplaceInputs.freeShipping ?? false,
          lastSyncedAt: listing.lastSyncedAt,
        },
        useExactMarketplaceInputs: mode === "margin_to_price",
        saveSnapshot: false,
        persistSelectedProfileOnListing: false,
        notes: notesInput.trim() || null,
      });

      // No sentido Margem -> Preço em anúncio ML, converge iterativamente (até 3 passos)
      // com a cotação oficial da API do ML na faixa exata do preço sugerido — sem sobrescrever
      // por tabela estática local e preservando override manual de frete se o usuário digitou.
      const userPinnedManualShipping =
        currentShipOrigin === "manual" || currentShipOrigin === "simulation_override";

      if (
        listing.platform === "mercadolivre" &&
        res.mode === "margin_to_price" &&
        res.result.status === "ok" &&
        "suggestedPriceRs" in res.result
      ) {
        const initialShippingBeforeLoop = Number(
          String(currentShipping || "0").replace(",", ".")
        ).toFixed(2);
        let finalShippingChangedNotice: string | null = null;

        for (let pass = 0; pass < 3; pass++) {
          if (res.result.status !== "ok" || !("suggestedPriceRs" in res.result)) {
            break;
          }
          const suggestedPrice = res.result.suggestedPriceRs;
          const quoteAtSuggested = await fetchAndApplyMlLiveQuote(
            listing,
            suggestedPrice,
            { silentError: true, autoRecalculate: false }
          );
          if (!quoteAtSuggested) break;

          const nextCommPct = quoteAtSuggested.commissionPctPoints;
          const nextFixedFee = quoteAtSuggested.fixedFeeRs;
          const nextShipping = userPinnedManualShipping
            ? Number(String(currentShipping || "0").replace(",", ".")).toFixed(2)
            : quoteAtSuggested.sellerShippingRs;

          // Se o usuário fixou frete manual, reaplica no input para não perder o valor manual
          if (userPinnedManualShipping) {
            setShippingInput(nextShipping);
            setShippingOrigin(currentShipOrigin);
          }

          const prevCommNorm = Number(String(currentCommPct || "0").replace(",", ".")).toFixed(2);
          const prevFixedNorm = Number(String(currentFixedFee || "0").replace(",", ".")).toFixed(2);
          const prevShipNorm = Number(String(currentShipping || "0").replace(",", ".")).toFixed(2);

          const feeOrShipChanged =
            nextShipping !== prevShipNorm ||
            nextCommPct !== prevCommNorm ||
            nextFixedFee !== prevFixedNorm;

          currentCommPct = nextCommPct;
          currentCommOrigin = quoteAtSuggested.origin;
          currentFixedFee = nextFixedFee;
          currentFixedOrigin = quoteAtSuggested.origin;
          if (!userPinnedManualShipping) {
            currentShipping = nextShipping;
            currentShipOrigin = quoteAtSuggested.origin;
          }

          if (!feeOrShipChanged) {
            setCommissionRsInput(
              computeCommissionAmountFromPct(suggestedPrice, currentCommPct)
            );
            break;
          }

          if (!userPinnedManualShipping && nextShipping !== initialShippingBeforeLoop) {
            finalShippingChangedNotice = `Na faixa do preço sugerido (${formatCurrencyPtBr(
              suggestedPrice
            )}), a API do Mercado Livre ajustou o frete vendedor de ${formatCurrencyPtBr(
              initialShippingBeforeLoop
            )} → ${formatCurrencyPtBr(
              nextShipping
            )}. Cálculo refeito automaticamente com a tarifa oficial dessa faixa.`;
          }

          res = await apiRunPricingSimulation({
            canonicalListingKey: listing.canonicalListingKey,
            platform: listing.platform,
            sellerId: listing.sellerId,
            externalItemId: listing.externalItemId,
            externalVariationId: listing.externalVariationId,
            internalProductId: listing.internalProductId,
            profileId: selectedProfileId,
            mode,
            targetMarginPctPoints: targetMarginInput,
            psychologicalRounding: roundingMode,
            currentListingPriceRs: suggestedPrice,
            costRs: costInput,
            costOrigin,
            ipiPctPoints: ipiInput === "" ? "0" : ipiInput,
            ipiOrigin,
            marketplace: {
              commissionPctPoints: currentCommPct,
              commissionOrigin: currentCommOrigin,
              fixedFeeRs: currentFixedFee,
              fixedFeeOrigin: currentFixedOrigin,
              sellerShippingRs: currentShipping,
              shippingOrigin: currentShipOrigin,
              marketplaceRebateRs: rebateInput || "0",
              rebateOrigin: "manual",
              listingType: listing.marketplaceInputs.listingType ?? "any",
              freeShipping: listing.marketplaceInputs.freeShipping ?? false,
              lastSyncedAt: listing.lastSyncedAt,
            },
            useExactMarketplaceInputs: true,
            saveSnapshot: false,
            persistSelectedProfileOnListing: false,
            notes: notesInput.trim() || null,
          });

          if (res.result.status === "ok" && "suggestedPriceRs" in res.result) {
            setCommissionRsInput(
              computeCommissionAmountFromPct(res.result.suggestedPriceRs, currentCommPct)
            );
          }
        }

        if (finalShippingChangedNotice) {
          setMlQuoteBanner(finalShippingChangedNotice);
        }
      }

      if (saveSnapshot) {
        res = await apiRunPricingSimulation({
          canonicalListingKey: listing.canonicalListingKey,
          platform: listing.platform,
          sellerId: listing.sellerId,
          externalItemId: listing.externalItemId,
          externalVariationId: listing.externalVariationId,
          internalProductId: listing.internalProductId,
          profileId: selectedProfileId,
          mode,
          priceRs: mode === "price_to_margin" ? priceInput : undefined,
          targetMarginPctPoints:
            mode === "margin_to_price" ? targetMarginInput : undefined,
          psychologicalRounding: roundingMode,
          currentListingPriceRs: listing.selectedPriceRs,
          costRs: costInput,
          costOrigin,
          ipiPctPoints: ipiInput === "" ? "0" : ipiInput,
          ipiOrigin,
          marketplace: {
            commissionPctPoints: currentCommPct,
            commissionOrigin: currentCommOrigin,
            fixedFeeRs: currentFixedFee,
            fixedFeeOrigin: currentFixedOrigin,
            sellerShippingRs: currentShipping,
            shippingOrigin: currentShipOrigin,
            marketplaceRebateRs: rebateInput || "0",
            rebateOrigin: "manual",
            listingType: listing.marketplaceInputs.listingType ?? "any",
            freeShipping: listing.marketplaceInputs.freeShipping ?? false,
            lastSyncedAt: listing.lastSyncedAt,
          },
          useExactMarketplaceInputs: mode === "margin_to_price",
          saveSnapshot: true,
          persistSelectedProfileOnListing: persistProfileOnSave,
          notes: notesInput.trim() || null,
        });
      }

      setSimOutput({ mode: res.mode, result: res.result });
      if (saveSnapshot && res.savedSimulationId) {
        setFeedbackMsg(
          "Simulação salva com snapshot completo (entradas, versão exata do perfil e fórmula)."
        );
        await loadHistory(listing.canonicalListingKey);
        onSavedDataChanged();
      }
    } catch (err) {
      setSimError(
        err instanceof Error ? err.message : "Falha ao executar simulação."
      );
    } finally {
      setSimulating(false);
    }
  };

  const handleSaveTargetMarginRule = async (removeRule = false) => {
    setSimError(null);
    setFeedbackMsg(null);
    if (!removeRule && !alertTargetMarginInput.trim()) {
      setSimError("Informe a meta de margem (%) antes de salvar (ex.: 30).");
      return;
    }

    setSavingTargetMargin(true);
    try {
      const res = await apiSaveListingTargetMargin({
        canonicalListingKey: listing.canonicalListingKey,
        platform: listing.platform,
        sellerId: listing.sellerId,
        externalItemId: listing.externalItemId,
        externalVariationId: listing.externalVariationId,
        targetMarginPctPoints: removeRule ? null : alertTargetMarginInput.trim(),
        targetMarginHighDeltaPct: alertHighDeltaInput.trim() || "5",
      });
      if (removeRule) {
        setAlertTargetMarginInput("");
      } else if (res.targetMarginPctPoints !== null) {
        setAlertTargetMarginInput(String(Number(res.targetMarginPctPoints)));
      }
      setFeedbackMsg(res.message);
      onSavedDataChanged();
    } catch (err) {
      setSimError(
        err instanceof Error
          ? err.message
          : "Erro ao salvar meta de margem deste anúncio."
      );
    } finally {
      setSavingTargetMargin(false);
    }
  };

  const handleSaveCostToSkuOrListing = async () => {
    setSimError(null);
    setFeedbackMsg(null);
    setSavingCost(true);
    try {
      // Salva sempre no override local do anúncio para nunca sobrescrever por engano
      // o custo unitário mestre do produto ERP (ex.: quando o anúncio vende kit/2 peças).
      await apiSaveSkuCost({
        target: "listing_override",
        canonicalListingKey: listing.canonicalListingKey,
        platform: listing.platform,
        sellerId: listing.sellerId,
        externalItemId: listing.externalItemId,
        externalVariationId: listing.externalVariationId,
        costRs: costInput,
        ipiPctPoints: ipiInput === "" ? "0" : ipiInput,
        defaultProfileId: selectedProfileId || null,
        manualRebateRs: rebateInput || "0",
        preferredPriceMode: "active_promo",
      });
      setCostOrigin("manual");
      setIpiOrigin("manual");
      setFeedbackMsg(
        "Custo, IPI e perfil salvos apenas para este anúncio (o custo unitário mestre em /produtos permanece preservado)."
      );
      onSavedDataChanged();
    } catch (err) {
      setSimError(
        err instanceof Error ? err.message : "Erro ao salvar custo/IPI."
      );
    } finally {
      setSavingCost(false);
    }
  };

  const handleResolveProtheusDivergence = async (
    resolution: "keep_manual" | "accept_protheus"
  ) => {
    if (!listing.internalProductId) return;
    setSavingCost(true);
    setSimError(null);
    try {
      await apiSaveSkuCost({
        target: "resolve_protheus_divergence",
        productId: listing.internalProductId,
        divergenceResolution: resolution,
      });
      setFeedbackMsg(
        resolution === "keep_manual"
          ? "Divergência resolvida: valor manual mantido com prioridade."
          : "Divergência resolvida: valores do Protheus aceitos para este SKU."
      );
      onSavedDataChanged();
    } catch (err) {
      setSimError(
        err instanceof Error ? err.message : "Erro ao resolver divergência."
      );
    } finally {
      setSavingCost(false);
    }
  };

  const handleQuoteMlReadOnly = async () => {
    if (listing.platform !== "mercadolivre") return;
    await fetchAndApplyMlLiveQuote(listing, activeReferencePriceForCommission, {
      silentError: false,
      autoRecalculate: true,
    });
  };

  // Extrai o ForwardCalculatedResult ativo para exibir o detalhamento linha a linha
  let activeForward: ForwardCalculatedResult | null = null;
  let activeReverse: Extract<ReverseCalculationResult, { status: "ok" }> | null =
    null;

  if (simOutput) {
    if (simOutput.mode === "price_to_margin" && simOutput.result.status === "ok") {
      activeForward = simOutput.result as ForwardCalculatedResult;
    } else if (
      simOutput.mode === "margin_to_price" &&
      simOutput.result.status === "ok"
    ) {
      activeReverse = simOutput.result as Extract<
        ReverseCalculationResult,
        { status: "ok" }
      >;
      activeForward = activeReverse.realMarginAtSuggestedPrice;
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-slate-950/45"
      role="dialog"
      aria-modal="true"
      aria-label={`Simulador de Precificação — ${listing.title}`}
    >
      <div className="w-full max-w-4xl bg-[#F4F6F8] h-full flex flex-col shadow-2xl border-l border-slate-300">
        {/* Cabeçalho Fixo */}
        <div className="bg-slate-900 text-white px-5 py-3.5 flex items-start justify-between gap-4 shrink-0">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span
                className={`px-2 py-0.5 rounded text-[10px] font-black ${
                  listing.platform === "mercadolivre"
                    ? "bg-[#FFE600] text-slate-950"
                    : "bg-[#EE4D2D] text-white"
                }`}
              >
                {listing.platform === "mercadolivre" ? "MERCADO LIVRE" : "SHOPEE"} •{" "}
                {listing.listingTypeLabel}
              </span>
              <span className="text-xs font-semibold text-slate-300">
                {listing.storeName}
              </span>
              <span className="text-[11px] font-mono text-sky-300">
                {listing.externalItemId}
              </span>
              <span className="text-[10px] px-2 py-0.5 rounded bg-emerald-500/20 border border-emerald-400/30 text-emerald-200 font-semibold inline-flex items-center gap-1">
                <ShieldCheck className="w-3 h-3" />
                Somente simulação (nunca altera o anúncio no marketplace)
              </span>
            </div>
            <h2 className="text-sm font-bold text-white truncate">
              {listing.title}
            </h2>
            <div className="flex flex-wrap items-center gap-3 text-[11px] text-slate-400">
              <span>SKU Anúncio: {listing.sku || "—"}</span>
              <span>
                Produto ERP:{" "}
                {listing.internalProductSku
                  ? `${listing.internalProductSku} (${listing.internalProductName})`
                  : "Não vinculado (usando custo manual)"}
              </span>
              <span>Último sync: {formatDateTimePtBr(listing.lastSyncedAt)}</span>
            </div>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar simulador"
            className="p-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 hover:text-white transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Corpo com Scroll */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* Alertas de Feedback / Erro / Divergência Protheus */}
          {feedbackMsg && (
            <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-3 flex items-start gap-2 text-xs text-emerald-900">
              <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              <span className="font-semibold">{feedbackMsg}</span>
            </div>
          )}

          {simError && (
            <div className="bg-rose-50 border border-rose-200 rounded-xl p-3 flex items-start gap-2 text-xs text-rose-900">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
              <span className="font-semibold">{simError}</span>
            </div>
          )}

          {/* Meta de Margem & Alertas Automáticos (Baixo = Vermelho | Muito Alto = Campanha/Custo) */}
          <div
            className={`rounded-xl border p-3.5 shadow-2xs space-y-2.5 ${
              listing.targetMarginAlert?.status === "below_target"
                ? "bg-rose-50/70 border-rose-300"
                : listing.targetMarginAlert?.status === "above_target"
                ? "bg-amber-50/70 border-amber-300"
                : "bg-white border-slate-200"
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <Target
                  className={`w-4 h-4 shrink-0 ${
                    listing.targetMarginAlert?.status === "below_target"
                      ? "text-rose-600"
                      : listing.targetMarginAlert?.status === "above_target"
                      ? "text-amber-600"
                      : "text-sky-600"
                  }`}
                />
                <div>
                  <h3 className="text-xs font-extrabold text-slate-900">
                    Meta de Margem deste Anúncio (Alertas Automáticos)
                  </h3>
                  <p className="text-[11px] text-slate-600">
                    Avisa em <strong className="text-rose-700">vermelho</strong> se cair abaixo da meta e em{" "}
                    <strong className="text-amber-800">âmbar</strong> se subir muito acima (saída de campanha ou queda de custo).
                  </p>
                </div>
              </div>

              {listing.targetMarginAlert?.status === "below_target" && (
                <span className="px-2 py-0.5 rounded-full bg-rose-100 border border-rose-300 text-rose-800 text-[10px] font-extrabold">
                  Abaixo da meta ({formatPctPtBr(listing.targetMarginAlert.targetMarginPctPoints)})
                </span>
              )}
              {listing.targetMarginAlert?.status === "above_target" && (
                <span className="px-2 py-0.5 rounded-full bg-amber-100 border border-amber-300 text-amber-900 text-[10px] font-extrabold">
                  Muito acima da meta (+{listing.targetMarginAlert.diffPctPoints?.replace(".", ",")} p.p.)
                </span>
              )}
              {listing.targetMarginAlert?.status === "on_target" && (
                <span className="px-2 py-0.5 rounded-full bg-emerald-100 border border-emerald-300 text-emerald-800 text-[10px] font-extrabold">
                  Dentro da meta ({formatPctPtBr(listing.targetMarginAlert.targetMarginPctPoints)})
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-end gap-2.5">
              <div className="w-36">
                <label className="block text-[10px] font-bold uppercase tracking-wide text-slate-600 mb-1">
                  Meta de Margem (%)
                </label>
                <input
                  type="text"
                  value={alertTargetMarginInput}
                  onChange={(e) => setAlertTargetMarginInput(e.target.value)}
                  disabled={!permissions.canSaveSimulation || savingTargetMargin}
                  placeholder="Ex: 30"
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-mono font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-600 disabled:bg-slate-100"
                />
              </div>

              <div className="w-44">
                <label
                  className="block text-[10px] font-bold uppercase tracking-wide text-slate-600 mb-1"
                  title="Exemplo: Meta 30% com tolerância +5 p.p. dispara alerta de margem muito alta se atingir 35% ou mais."
                >
                  Alerta Alta acima de (+ p.p.)
                </label>
                <input
                  type="text"
                  value={alertHighDeltaInput}
                  onChange={(e) => setAlertHighDeltaInput(e.target.value)}
                  disabled={!permissions.canSaveSimulation || savingTargetMargin}
                  placeholder="5"
                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-mono font-bold text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500/30 focus:border-sky-600 disabled:bg-slate-100"
                />
              </div>

              {permissions.canSaveSimulation && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={savingTargetMargin}
                    onClick={() => void handleSaveTargetMarginRule(false)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-sky-700 text-white text-xs font-bold disabled:opacity-50 transition-colors"
                  >
                    {savingTargetMargin ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Save className="w-3.5 h-3.5" />
                    )}
                    <span>Salvar Meta</span>
                  </button>

                  {listing.targetMarginAlert?.targetMarginPctPoints !== null &&
                    listing.targetMarginAlert?.targetMarginPctPoints !== undefined && (
                      <button
                        type="button"
                        disabled={savingTargetMargin}
                        onClick={() => void handleSaveTargetMarginRule(true)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-rose-50 hover:text-rose-700 hover:border-rose-300 text-slate-700 text-xs font-semibold disabled:opacity-50 transition-colors"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Remover</span>
                      </button>
                    )}
                </div>
              )}
            </div>
          </div>

          {listing.hasProtheusDivergence && permissions.canDraft && (
            <div className="bg-amber-50 border border-amber-300 rounded-xl p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-amber-950">
              <div className="flex items-start gap-2">
                <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                <div>
                  <strong>Divergência de custo/IPI com o Protheus detectada:</strong>{" "}
                  seu valor manual foi preservado e não foi sobrescrito. Escolha qual valor
                  deseja manter no cadastro do SKU.
                </div>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  disabled={savingCost}
                  onClick={() => handleResolveProtheusDivergence("keep_manual")}
                  className="px-2.5 py-1.5 rounded-lg bg-white border border-amber-400 text-amber-900 font-bold text-[11px] hover:bg-amber-100"
                >
                  Manter Manual
                </button>
                <button
                  type="button"
                  disabled={savingCost}
                  onClick={() => handleResolveProtheusDivergence("accept_protheus")}
                  className="px-2.5 py-1.5 rounded-lg bg-amber-700 text-white font-bold text-[11px] hover:bg-amber-800"
                >
                  Aceitar Protheus
                </button>
              </div>
            </div>
          )}

          {/* Bloco 0: Produtos / Kit Vinculados a este Anúncio */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-2.5">
              <div className="flex items-center gap-2">
                <Package className="w-4 h-4 text-sky-700" />
                <span className="text-xs font-bold text-slate-900">
                  Produtos / Kit deste Anúncio
                </span>
                {linkedItemsDraft.length >= 2 && (
                  <span className="px-2 py-0.5 rounded-full bg-slate-900 text-white text-[10px] font-bold">
                    Kit ({linkedItemsDraft.length} produtos — salvo em Produtos)
                  </span>
                )}
              </div>
              <a
                href="/produtos"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 text-[11px] font-semibold text-sky-700 hover:text-sky-900"
              >
                <span>Cadastrar produto</span>
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>

            {loadingCatalog ? (
              <div className="text-xs text-slate-500 flex items-center gap-1.5 py-1">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Carregando produtos cadastrados...</span>
              </div>
            ) : (
              <>
                {permissions.canDraft && (
                  <div className="space-y-2">
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="text"
                        value={productSearchQuery}
                        onChange={(e) => setProductSearchQuery(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && selectedAddProductId) {
                            e.preventDefault();
                            handleAddProductToListingDraft(selectedAddProductId);
                          }
                        }}
                        placeholder="Digite Cód. Protheus, SKU ou nome..."
                        className="sm:w-64 rounded-lg border border-sky-300 bg-sky-50/40 px-2.5 py-1.5 text-xs font-medium text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500/30"
                      />
                      <select
                        value={selectedAddProductId}
                        onChange={(e) => setSelectedAddProductId(e.target.value)}
                        className="flex-1 min-w-0 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                      >
                        <option value="">
                          {filteredCatalogOptions.length === 0
                            ? "Nenhum produto encontrado para essa busca"
                            : `Selecione um produto (${filteredCatalogOptions.length} disponível)...`}
                        </option>
                        {filteredCatalogOptions.map((prod) => (
                          <option key={prod.id} value={prod.id}>
                            {prod.protheusCode ? `[${prod.protheusCode}] ` : `[${prod.sku}] `}
                            {prod.name} — {formatCurrencyPtBr(prod.unitCostRs)} (IPI{" "}
                            {formatPctPtBr(prod.ipiPctPoints)})
                            {prod.defaultProfileName ? ` • ${prod.defaultProfileName}` : ""}
                          </option>
                        ))}
                      </select>
                      <input
                        type="number"
                        min="1"
                        step="1"
                        value={selectedAddQty}
                        onChange={(e) => setSelectedAddQty(e.target.value)}
                        aria-label="Quantidade do produto no anúncio"
                        className="w-16 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-mono font-bold text-center text-slate-900"
                      />
                      <button
                        type="button"
                        disabled={!selectedAddProductId}
                        onClick={() => handleAddProductToListingDraft()}
                        className="inline-flex items-center justify-center gap-1 px-3 py-1.5 rounded-lg bg-slate-900 hover:bg-sky-700 text-white text-xs font-bold disabled:opacity-40 shrink-0"
                      >
                        <Plus className="w-3.5 h-3.5" />
                        <span>Incluir</span>
                      </button>
                    </div>

                    {/* Resultados instantâneos ao digitar código/nome para seleção em 1 clique */}
                    {productSearchQuery.trim() !== "" && (
                      <div className="border border-sky-200 rounded-lg bg-sky-50/40 divide-y divide-sky-100 max-h-44 overflow-y-auto">
                        {filteredCatalogOptions.length === 0 ? (
                          <div className="px-3 py-2 text-[11px] text-slate-600">
                            Nenhum produto encontrado com &ldquo;{productSearchQuery.trim()}&rdquo;.
                            Verifique o código ou cadastre em <strong>/produtos</strong>.
                          </div>
                        ) : (
                          filteredCatalogOptions.slice(0, 8).map((prod) => (
                            <div
                              key={prod.id}
                              className="px-3 py-1.5 flex items-center justify-between gap-2 text-xs hover:bg-sky-100/60"
                            >
                              <div className="min-w-0 flex-1">
                                <span className="font-mono font-bold text-sky-900 mr-1.5">
                                  {prod.protheusCode || prod.sku}
                                </span>
                                <span className="font-semibold text-slate-800 truncate">
                                  {prod.name}
                                </span>
                                <span className="text-[10px] text-slate-600 ml-2">
                                  {formatCurrencyPtBr(prod.unitCostRs)} • IPI{" "}
                                  {formatPctPtBr(prod.ipiPctPoints)}
                                  {prod.defaultProfileName ? ` • ${prod.defaultProfileName}` : ""}
                                </span>
                              </div>
                              <button
                                type="button"
                                onClick={() => handleAddProductToListingDraft(prod.id)}
                                className="px-2.5 py-1 rounded bg-sky-700 hover:bg-sky-800 text-white text-[10px] font-bold shrink-0"
                              >
                                + Incluir
                              </button>
                            </div>
                          ))
                        )}
                      </div>
                    )}
                  </div>
                )}

                {linkedItemsDraft.length > 0 ? (
                  <div className="space-y-2">
                    <div className="border border-slate-200 rounded-lg divide-y divide-slate-100 overflow-hidden">
                      {linkedItemsDraft.map((item, idx) => {
                        const prod = catalogById.get(item.productId);
                        const unitNum = Number(prod?.unitCostRs || 0);
                        return (
                          <div
                            key={item.productId}
                            className="px-3 py-2 flex items-center justify-between gap-2 bg-slate-50/70 text-xs"
                          >
                            <div className="min-w-0 flex-1">
                              <div className="font-semibold text-slate-900 truncate">
                                {prod?.name || item.productId}
                              </div>
                              <div className="text-[10px] text-slate-500 flex flex-wrap items-center gap-2">
                                {prod?.protheusCode && (
                                  <span className="font-mono font-bold text-sky-800">
                                    Protheus: {prod.protheusCode}
                                  </span>
                                )}
                                <span>Unit.: {formatCurrencyPtBr(prod?.unitCostRs)}</span>
                                <span>IPI: {formatPctPtBr(prod?.ipiPctPoints)}</span>
                                {prod?.defaultProfileName && (
                                  <span className="text-emerald-800 font-semibold">
                                    {prod.defaultProfileName}
                                  </span>
                                )}
                              </div>
                            </div>
                            <div className="flex items-center gap-2 shrink-0">
                              <input
                                type="number"
                                min="1"
                                step="1"
                                disabled={!permissions.canDraft}
                                value={item.quantity}
                                onChange={(e) => {
                                  const q = Math.max(1, Number(e.target.value) || 1);
                                  setLinkedItemsDraft((prev) =>
                                    prev.map((x, i) => (i === idx ? { ...x, quantity: q } : x))
                                  );
                                }}
                                className="w-14 px-1.5 py-1 rounded border border-slate-300 bg-white text-center font-mono text-xs font-bold"
                              />
                              <span className="font-mono font-bold text-emerald-800 w-20 text-right">
                                {formatCurrencyPtBr((unitNum * item.quantity).toFixed(2))}
                              </span>
                              {permissions.canDraft && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setLinkedItemsDraft((prev) =>
                                      prev.filter((_, i) => i !== idx)
                                    )
                                  }
                                  className="p-1 text-slate-400 hover:text-rose-600"
                                  title="Remover produto do anúncio"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>

                    {linkedItemsDraft.length >= 2 && permissions.canDraft && (
                      <div className="flex items-center gap-2">
                        <label className="text-[11px] font-bold text-slate-700 shrink-0">
                          Nome do Kit:
                        </label>
                        <input
                          type="text"
                          value={kitNameDraft}
                          onChange={(e) => setKitNameDraft(e.target.value)}
                          className="flex-1 rounded-lg border border-slate-300 px-2.5 py-1 text-xs text-slate-900"
                        />
                      </div>
                    )}

                    {permissions.canDraft && (
                      <div className="flex items-center justify-end gap-2">
                        <button
                          type="button"
                          disabled={savingLinkedProducts}
                          onClick={handleSaveLinkedProducts}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold disabled:opacity-50"
                        >
                          {savingLinkedProducts ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Save className="w-3.5 h-3.5" />
                          )}
                          <span>
                            {linkedItemsDraft.length >= 2
                              ? "Salvar Kit e Vincular ao Anúncio"
                              : "Vincular Produto ao Anúncio"}
                          </span>
                        </button>
                      </div>
                    )}
                  </div>
                ) : (
                  <p className="text-[11px] text-slate-500">
                    Nenhum produto vinculado a este anúncio ainda. Selecione 1 produto acima (ou inclua vários para montar um Kit) para preencher custo, IPI e perfil automaticamente.
                  </p>
                )}
              </>
            )}
          </div>

          {/* Bloco 1: Modo Bidirecional + Seleção de Perfil + Alternância Promo/Cheio */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs space-y-3.5">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 border-b border-slate-100 pb-3">
              <div className="inline-flex rounded-lg border border-slate-300 bg-slate-100 p-0.5">
                <button
                  type="button"
                  onClick={() => setMode("price_to_margin")}
                  className={`px-3 py-1.5 rounded-md text-xs font-bold flex items-center gap-1.5 transition ${
                    mode === "price_to_margin"
                      ? "bg-slate-900 text-white shadow-2xs"
                      : "text-slate-700 hover:text-slate-900"
                  }`}
                >
                  <Calculator className="w-3.5 h-3.5" />
                  <span>1. Preço → Margem</span>
                </button>
                <button
                  type="button"
                  onClick={() => setMode("margin_to_price")}
                  className={`px-3 py-1.5 rounded-md text-xs font-bold flex items-center gap-1.5 transition ${
                    mode === "margin_to_price"
                      ? "bg-sky-700 text-white shadow-2xs"
                      : "text-slate-700 hover:text-slate-900"
                  }`}
                >
                  <ArrowLeftRight className="w-3.5 h-3.5" />
                  <span>2. Margem → Preço</span>
                </button>
              </div>

              {listing.hasActivePromotion && (
                <div className="inline-flex items-center gap-1.5 text-[11px]">
                  <span className="font-semibold text-slate-600">Base do anúncio:</span>
                  <button
                    type="button"
                    onClick={() => handleSwitchPromoOrBase("active_promo")}
                    className={`px-2.5 py-1 rounded border font-bold ${
                      priceMode === "active_promo"
                        ? "bg-emerald-600 text-white border-emerald-700"
                        : "bg-white text-slate-700 border-slate-300"
                    }`}
                  >
                    Promo Ativa ({formatCurrencyPtBr(listing.promoPriceRs)})
                  </button>
                  <button
                    type="button"
                    onClick={() => handleSwitchPromoOrBase("base_full")}
                    className={`px-2.5 py-1 rounded border font-bold ${
                      priceMode === "base_full"
                        ? "bg-slate-800 text-white border-slate-900"
                        : "bg-white text-slate-700 border-slate-300"
                    }`}
                  >
                    Preço Cheio ({formatCurrencyPtBr(listing.baseFullPriceRs)})
                  </button>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
              <div>
                <label className="block text-[11px] font-bold text-slate-700 mb-1">
                  Perfil Fiscal / Categoria
                </label>
                <select
                  value={selectedProfileId}
                  onChange={(e) => setSelectedProfileId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-2 text-xs font-semibold text-slate-900"
                >
                  {profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} ({p.family === "ttd_478" ? "TTD 478" : p.family === "cs" ? "CS" : "Custom"} • v
                      {p.publishedDefinition?.versionNumber ?? 1})
                      {!p.isActive ? " [Inativo]" : ""}
                    </option>
                  ))}
                </select>
              </div>

              {mode === "price_to_margin" ? (
                <div className="md:col-span-2">
                  <label className="block text-[11px] font-bold text-slate-700 mb-1">
                    Preço de Venda Simulado (R$)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={priceInput}
                    onChange={(e) => {
                      const nextVal = e.target.value;
                      setPriceInput(nextVal);
                      setCommissionRsInput(
                        computeCommissionAmountFromPct(nextVal, commissionPctInput)
                      );
                    }}
                    placeholder="Ex: 164,90"
                    className="w-full rounded-lg border border-sky-400 bg-white px-3 py-2 text-sm font-bold font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500/30"
                  />
                </div>
              ) : (
                <>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Margem Desejada (% s/ Receita Líquida)
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={targetMarginInput}
                      onChange={(e) => setTargetMarginInput(e.target.value)}
                      placeholder="Ex: 20,00"
                      className="w-full rounded-lg border border-sky-400 bg-white px-3 py-2 text-sm font-bold font-mono text-slate-900 focus:outline-none focus:ring-2 focus:ring-sky-500/30"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Arredondamento Psicológico
                    </label>
                    <select
                      value={roundingMode}
                      onChange={(e) =>
                        setRoundingMode(e.target.value as PsychologicalRoundingMode)
                      }
                      className="w-full rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-2 text-xs font-semibold text-slate-900"
                    >
                      {(
                        Object.keys(
                          ROUNDING_MODE_LABELS_PT_BR
                        ) as PsychologicalRoundingMode[]
                      ).map((rk) => (
                        <option key={rk} value={rk}>
                          {ROUNDING_MODE_LABELS_PT_BR[rk]}
                        </option>
                      ))}
                    </select>
                  </div>
                </>
              )}
            </div>

            {/* Campos Editáveis: Custo, IPI, Comissão (% e R$), Taxa Fixa, Frete Vendedor e Retorno Manual */}
            <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-7 gap-2.5 pt-2 border-t border-slate-100">
              <div>
                <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                  Custo Produto (R$)
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={costInput}
                  onChange={(e) => {
                    setCostInput(e.target.value);
                    setCostOrigin("simulation_override");
                  }}
                  placeholder="0,00"
                  className="w-full rounded border border-slate-300 px-2 py-1.5 text-xs font-mono font-semibold text-slate-900"
                />
                <span className="block text-[9px] text-slate-500 mt-0.5 truncate">
                  {formatOriginLabelPtBr(costOrigin)}
                </span>
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                  IPI (%)
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={ipiInput}
                  onChange={(e) => {
                    setIpiInput(e.target.value);
                    setIpiOrigin("simulation_override");
                  }}
                  placeholder="0,00"
                  className="w-full rounded border border-slate-300 px-2 py-1.5 text-xs font-mono font-semibold text-slate-900"
                />
                <span className="block text-[9px] text-slate-500 mt-0.5 truncate">
                  {formatOriginLabelPtBr(ipiOrigin)}
                </span>
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                  Comissão (%)
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={commissionPctInput}
                  onChange={(e) => {
                    const nextPct = e.target.value;
                    setCommissionPctInput(nextPct);
                    setCommissionRsInput(
                      computeCommissionAmountFromPct(
                        activeReferencePriceForCommission,
                        nextPct
                      )
                    );
                    setCommissionOrigin("simulation_override");
                  }}
                  className="w-full rounded border border-slate-300 px-2 py-1.5 text-xs font-mono font-semibold text-slate-900"
                />
                <span className="block text-[9px] text-slate-500 mt-0.5 truncate">
                  {quotingMl ? "Consultando API ML..." : formatOriginLabelPtBr(commissionOrigin)}
                </span>
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                  Comissão (R$)
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={commissionRsInput}
                  onChange={(e) => {
                    const nextRs = e.target.value;
                    setCommissionRsInput(nextRs);
                    setCommissionPctInput(
                      computeCommissionPctFromAmount(
                        activeReferencePriceForCommission,
                        nextRs
                      )
                    );
                    setCommissionOrigin("simulation_override");
                  }}
                  className="w-full rounded border border-slate-300 px-2 py-1.5 text-xs font-mono font-semibold text-slate-900"
                />
                <span className="block text-[9px] text-slate-500 mt-0.5 truncate">
                  {quotingMl ? "Consultando API ML..." : formatOriginLabelPtBr(commissionOrigin)}
                </span>
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                  Taxa Fixa (R$)
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={fixedFeeInput}
                  onChange={(e) => {
                    setFixedFeeInput(e.target.value);
                    setFixedFeeOrigin("simulation_override");
                  }}
                  className="w-full rounded border border-slate-300 px-2 py-1.5 text-xs font-mono font-semibold text-slate-900"
                />
                <span className="block text-[9px] text-slate-500 mt-0.5 truncate">
                  {formatOriginLabelPtBr(fixedFeeOrigin)}
                </span>
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                  Frete Vendedor (R$)
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={shippingInput}
                  onChange={(e) => {
                    setShippingInput(e.target.value);
                    setShippingOrigin("simulation_override");
                  }}
                  className="w-full rounded border border-slate-300 px-2 py-1.5 text-xs font-mono font-semibold text-slate-900"
                />
                <span className="block text-[9px] text-slate-500 mt-0.5 truncate">
                  {quotingMl ? "Consultando API ML..." : formatOriginLabelPtBr(shippingOrigin)}
                </span>
              </div>

              <div>
                <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                  Retorno / Subsídio (R$)
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={rebateInput}
                  onChange={(e) => setRebateInput(e.target.value)}
                  className="w-full rounded border border-slate-300 px-2 py-1.5 text-xs font-mono font-semibold text-slate-900"
                />
                <span className="block text-[9px] text-slate-500 mt-0.5 truncate">
                  Retorno manual
                </span>
              </div>
            </div>

            {/* Referência Histórica Shopee Rotulada (nunca substitui a regra em silêncio) */}
            {listing.shopeeHistoricalReference && (
              <div className="bg-slate-50 border border-slate-200 rounded-lg p-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-[11px] text-slate-700">
                <div className="flex items-center gap-2">
                  <Info className="w-3.5 h-3.5 text-sky-600 shrink-0" />
                  <span>
                    <strong>Referência histórica de pedidos Shopee:</strong> comissão média{" "}
                    <strong>
                      {formatPctPtBr(listing.shopeeHistoricalReference.avgCommissionPctPoints)}
                    </strong>{" "}
                    e frete médio{" "}
                    <strong>
                      {formatCurrencyPtBr(listing.shopeeHistoricalReference.avgShippingRs)}
                    </strong>{" "}
                    ({listing.shopeeHistoricalReference.ordersCount} pedidos — apenas
                    referência, não altera a regra da loja automaticamente).
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    if (listing.shopeeHistoricalReference) {
                      const avgPct =
                        listing.shopeeHistoricalReference.avgCommissionPctPoints;
                      setCommissionPctInput(avgPct);
                      setCommissionRsInput(
                        computeCommissionAmountFromPct(
                          activeReferencePriceForCommission,
                          avgPct
                        )
                      );
                      setCommissionOrigin("shopee_orders_avg_reference");
                      setShippingInput(listing.shopeeHistoricalReference.avgShippingRs);
                      setShippingOrigin("shopee_orders_avg_reference");
                    }
                  }}
                  className="px-2.5 py-1 rounded border border-slate-300 bg-white hover:bg-slate-100 text-[10px] font-bold text-slate-800 shrink-0"
                >
                  Testar média nesta simulação
                </button>
              </div>
            )}

            {/* Banner de Cotação Oficial ML (GET Read-Only) */}
            {mlQuoteBanner && (
              <div className="bg-sky-50 border border-sky-200 rounded-lg p-2.5 text-[11px] text-sky-900 font-medium">
                {mlQuoteBanner}
              </div>
            )}

            {/* Botões de Ação: Simular (só nesta simulação), Salvar Custo no SKU e Cotar à API ML */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
              <div className="flex flex-wrap items-center gap-2">
                {listing.platform === "mercadolivre" && (
                  <button
                    type="button"
                    disabled={quotingMl}
                    onClick={handleQuoteMlReadOnly}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-amber-400 bg-amber-50 hover:bg-amber-100 text-amber-950 text-xs font-bold disabled:opacity-50"
                    title="Consulta GET somente leitura às tabelas de tarifas e frete do Mercado Livre"
                  >
                    {quotingMl ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <CloudDownload className="w-3.5 h-3.5" />
                    )}
                    <span>Cotar à API ML (GET)</span>
                  </button>
                )}

                {permissions.canDraft && (
                  <button
                    type="button"
                    disabled={savingCost || !costInput}
                    onClick={handleSaveCostToSkuOrListing}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold disabled:opacity-50"
                  >
                    {savingCost ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Save className="w-3.5 h-3.5" />
                    )}
                    <span>Salvar Custo/IPI neste Anúncio</span>
                  </button>
                )}
              </div>

              <button
                type="button"
                disabled={simulating}
                onClick={() => executeSimulation(false)}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-sky-700 hover:bg-sky-800 text-white text-xs font-bold shadow-xs disabled:opacity-50"
              >
                {simulating ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Calculator className="w-3.5 h-3.5" />
                )}
                <span>Recalcular (usar só nesta simulação)</span>
              </button>
            </div>
          </div>

          {/* Bloco 2: Resultado Principal da Simulação */}
          {simOutput && (
            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs space-y-3">
              {simOutput.result.status === "impossible" ? (
                <div className="bg-rose-50 border border-rose-300 rounded-lg p-3.5 flex items-start gap-2.5 text-xs text-rose-900">
                  <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                  <div>
                    <strong className="font-bold block mb-0.5">
                      Margem matematicamente impossível neste perfil/taxa
                    </strong>
                    <span>{simOutput.result.message}</span>
                  </div>
                </div>
              ) : simOutput.result.status === "pending" ? (
                <div className="bg-amber-50 border border-amber-300 rounded-lg p-3.5 flex items-start gap-2.5 text-xs text-amber-900">
                  <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                  <div>
                    <strong className="font-bold block mb-0.5">
                      Dados pendentes para concluir o cálculo
                    </strong>
                    <span>{simOutput.result.message}</span>
                  </div>
                </div>
              ) : (
                <>
                  {/* Se modo Margem -> Preço, destaca Preço Exato, Preço Sugerido Arredondado e Mudança de Faixa */}
                  {activeReverse && (
                    <div className="bg-sky-50/80 border border-sky-200 rounded-lg p-3 space-y-2">
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                        <div>
                          <span className="text-[10px] font-bold uppercase text-slate-500">
                            Preço Reverso Exato
                          </span>
                          <div className="text-sm font-bold font-mono text-slate-800">
                            {activeReverse.exactPriceFormatted}
                          </div>
                        </div>
                        <div>
                          <span className="text-[10px] font-bold uppercase text-sky-800">
                            Preço Sugerido Final
                          </span>
                          <div className="text-base font-black font-mono text-sky-950">
                            {activeReverse.suggestedPriceFormatted}
                          </div>
                        </div>
                        <div>
                          <span className="text-[10px] font-bold uppercase text-emerald-800">
                            Margem Real Pós-Arredondamento
                          </span>
                          <div className="text-sm font-bold font-mono text-emerald-900">
                            {activeReverse.realMarginAtSuggestedPrice.marginRsFormatted} (
                            {activeReverse.realMarginAtSuggestedPrice
                              .marginPctOnNetRevenueFormatted || "Prejuízo"}
                            )
                          </div>
                        </div>
                      </div>

                      {activeReverse.bandChange && (
                        <div className="bg-amber-50 border border-amber-300 rounded p-2 text-[11px] text-amber-950 flex items-start gap-2">
                          <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                          <span>
                            <strong>Mudança automática de faixa detectada e estabilizada:</strong>{" "}
                            {activeReverse.bandChange.message}
                          </span>
                        </div>
                      )}
                    </div>
                  )}

                  {/* KPIs Financeiros do Resultado Direto / Pós-Arredondamento */}
                  {activeForward && (
                    <>
                      {activeForward.isLoss && activeForward.lossAlertMessage && (
                        <div className="bg-rose-50 border border-rose-300 rounded-lg p-3 text-xs text-rose-900 font-semibold flex items-center gap-2">
                          <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
                          <span>{activeForward.lossAlertMessage}</span>
                        </div>
                      )}

                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                        <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                          <span className="text-[10px] font-bold uppercase text-slate-500">
                            Preço Base Calculado
                          </span>
                          <div className="text-sm font-black font-mono text-slate-900 mt-0.5">
                            {activeForward.priceFormatted}
                          </div>
                        </div>

                        <div className="p-3 rounded-lg bg-slate-50 border border-slate-200">
                          <span className="text-[10px] font-bold uppercase text-slate-500">
                            Receita Líquida
                          </span>
                          <div className="text-sm font-black font-mono text-slate-900 mt-0.5">
                            {activeForward.netRevenueFormatted}
                          </div>
                        </div>

                        <div
                          className={`p-3 rounded-lg border ${
                            activeForward.isLoss
                              ? "bg-rose-50 border-rose-200"
                              : "bg-emerald-50 border-emerald-200"
                          }`}
                        >
                          <span className="text-[10px] font-bold uppercase text-slate-600">
                            Margem Contribuição (R$)
                          </span>
                          <div
                            className={`text-sm font-black font-mono mt-0.5 ${
                              activeForward.isLoss ? "text-rose-800" : "text-emerald-900"
                            }`}
                          >
                            {activeForward.marginRsFormatted}
                          </div>
                        </div>

                        <div
                          className={`p-3 rounded-lg border ${
                            activeForward.isLoss
                              ? "bg-rose-50 border-rose-200"
                              : "bg-emerald-50 border-emerald-200"
                          }`}
                        >
                          <span className="text-[10px] font-bold uppercase text-slate-600">
                            MC % (s/ Receita Líquida)
                          </span>
                          <div
                            className={`text-sm font-black font-mono mt-0.5 ${
                              activeForward.isLoss ? "text-rose-800" : "text-emerald-900"
                            }`}
                          >
                            {activeForward.marginPctOnNetRevenueFormatted ??
                              "Prejuízo (sem %)"}
                          </div>
                          {activeForward.marginPctOnPriceFormatted && (
                            <div className="text-[10px] text-slate-600 font-mono">
                              s/ Preço: {activeForward.marginPctOnPriceFormatted}
                            </div>
                          )}
                        </div>
                      </div>

                      {/* Avisos rotulados do motor */}
                      {activeForward.warnings.length > 0 && (
                        <div className="space-y-1">
                          {activeForward.warnings.map((w, idx) => (
                            <div
                              key={`${w.code}-${idx}`}
                              className="text-[11px] px-2.5 py-1.5 rounded bg-slate-50 border border-slate-200 text-slate-700 flex items-center gap-2"
                            >
                              <Info className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                              <span>{w.message}</span>
                            </div>
                          ))}
                        </div>
                      )}

                      {/* Detalhamento Linha a Linha ("Para onde vai cada real do preço") */}
                      <div className="pt-2">
                        <h3 className="text-xs font-bold text-slate-900 mb-2">
                          Detalhamento Linha a Linha — Para onde vai cada real do preço
                        </h3>
                        <div className="border border-slate-200 rounded-lg overflow-hidden">
                          <table className="w-full text-xs border-collapse">
                            <thead>
                              <tr className="bg-slate-100 text-slate-700 text-[10px] font-bold uppercase">
                                <th className="px-3 py-2 text-left">Componente</th>
                                <th className="px-3 py-2 text-left">Origem</th>
                                <th className="px-3 py-2 text-right">Valor</th>
                                <th className="px-3 py-2 text-right">% do Preço</th>
                              </tr>
                            </thead>
                            <tbody>
                              {activeForward.breakdown.map((line) => {
                                const isHighlight =
                                  line.category === "net_revenue" ||
                                  line.category === "margin";
                                return (
                                  <tr
                                    key={line.key}
                                    className={`border-t border-slate-200/80 ${
                                      isHighlight
                                        ? "bg-slate-50 font-bold text-slate-950"
                                        : "text-slate-700"
                                    }`}
                                  >
                                    <td className="px-3 py-1.5">{line.label}</td>
                                    <td className="px-3 py-1.5 text-[10px] text-slate-500">
                                      {line.origin
                                        ? formatOriginLabelPtBr(line.origin)
                                        : "Fórmula do perfil"}
                                    </td>
                                    <td className="px-3 py-1.5 text-right font-mono">
                                      {line.formatted}
                                    </td>
                                    <td className="px-3 py-1.5 text-right font-mono text-[11px] text-slate-500">
                                      {line.shareOfPricePct
                                        ? formatPctPtBr(line.shareOfPricePct)
                                        : "—"}
                                    </td>
                                  </tr>
                                );
                              })}
                            </tbody>
                          </table>
                        </div>
                      </div>

                      {/* Salvar Simulação com Snapshot Completo */}
                      {permissions.canSaveSimulation ? (
                        <div className="pt-3 border-t border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                          <div className="flex flex-col sm:flex-row sm:items-center gap-2 flex-1">
                            <input
                              type="text"
                              value={notesInput}
                              onChange={(e) => setNotesInput(e.target.value)}
                              placeholder="Observação opcional desta simulação..."
                              className="flex-1 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900"
                            />
                            <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-700 shrink-0 cursor-pointer">
                              <input
                                type="checkbox"
                                checked={persistProfileOnSave}
                                onChange={(e) =>
                                  setPersistProfileOnSave(e.target.checked)
                                }
                                className="rounded border-slate-300 text-sky-600"
                              />
                              <span>Fixar perfil no anúncio</span>
                            </label>
                          </div>

                          <button
                            type="button"
                            disabled={simulating}
                            onClick={() => executeSimulation(true)}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold shadow-xs disabled:opacity-50 shrink-0"
                          >
                            <BookmarkCheck className="w-3.5 h-3.5" />
                            <span>Salvar Simulação (Snapshot)</span>
                          </button>
                        </div>
                      ) : (
                        <div className="pt-2 text-[11px] text-slate-500 italic">
                          Seu perfil é somente leitura: você pode simular livremente nos dois
                          sentidos, sem gravar snapshots no banco.
                        </div>
                      )}
                    </>
                  )}
                </>
              )}
            </div>
          )}

          {/* Bloco 3: Comparativo Lado a Lado do Mesmo SKU (ML Clássico × ML Premium × Shopee) */}
          {siblingListings.length > 1 && (
            <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs space-y-2.5">
              <h3 className="text-xs font-bold text-slate-900">
                Comparativo Lado a Lado deste SKU nos Canais ({siblingListings.length} opções)
              </h3>
              <div className="overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="bg-slate-100 text-slate-700 text-[10px] font-bold uppercase">
                      <th className="px-2.5 py-1.5 text-left">Canal / Loja</th>
                      <th className="px-2.5 py-1.5 text-right">Preço</th>
                      <th className="px-2.5 py-1.5 text-right">Taxa + Fixa</th>
                      <th className="px-2.5 py-1.5 text-right">Frete</th>
                      <th className="px-2.5 py-1.5 text-right">Rec. Líquida</th>
                      <th className="px-2.5 py-1.5 text-right">Margem (R$ / %)</th>
                    </tr>
                  </thead>
                  <tbody>
                    {siblingListings.map((sib) => {
                      const isCurrent =
                        sib.canonicalListingKey === listing.canonicalListingKey;
                      return (
                        <tr
                          key={sib.canonicalListingKey}
                          className={`border-t border-slate-200 ${
                            isCurrent ? "bg-sky-50/70 font-semibold" : ""
                          }`}
                        >
                          <td className="px-2.5 py-1.5">
                            <span className="font-bold">
                              {sib.platform === "mercadolivre" ? "ML" : "Shopee"}{" "}
                              {sib.listingTypeLabel}
                            </span>{" "}
                            <span className="text-slate-500">({sib.storeName})</span>
                          </td>
                          <td className="px-2.5 py-1.5 text-right font-mono">
                            {formatCurrencyPtBr(sib.selectedPriceRs)}
                          </td>
                          <td className="px-2.5 py-1.5 text-right font-mono">
                            {formatPctPtBr(
                              String(sib.marketplaceInputs.commissionPctPoints)
                            )}
                            {Number(sib.marketplaceInputs.fixedFeeRs || 0) > 0
                              ? ` + ${formatCurrencyPtBr(
                                  String(sib.marketplaceInputs.fixedFeeRs)
                                )}`
                              : ""}
                          </td>
                          <td className="px-2.5 py-1.5 text-right font-mono">
                            {formatCurrencyPtBr(
                              String(sib.marketplaceInputs.sellerShippingRs || "0")
                            )}
                          </td>
                          <td className="px-2.5 py-1.5 text-right font-mono">
                            {sib.calculation.status === "ok"
                              ? sib.calculation.netRevenueFormatted
                              : "—"}
                          </td>
                          <td className="px-2.5 py-1.5 text-right font-mono">
                            {sib.calculation.status === "ok"
                              ? `${sib.calculation.marginRsFormatted} (${
                                  sib.calculation.marginPctOnNetRevenueFormatted ||
                                  "Prejuízo"
                                })`
                              : "Pendente"}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Bloco 4: Histórico de Simulações Salvas (Imutáveis por Versão) */}
          <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold text-slate-900 flex items-center gap-1.5">
                <History className="w-3.5 h-3.5 text-slate-600" />
                <span>Histórico de Simulações Salvas neste Anúncio</span>
              </h3>
              <span className="text-[10px] text-slate-500">
                Snapshots imutáveis por versão de perfil/fórmula
              </span>
            </div>

            {loadingHistory ? (
              <div className="text-xs text-slate-500 py-3 flex items-center gap-1.5">
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                <span>Carregando histórico...</span>
              </div>
            ) : savedHistory.length === 0 ? (
              <p className="text-xs text-slate-500 py-2">
                Nenhuma simulação salva ainda para este anúncio.
              </p>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs border-collapse">
                  <thead>
                    <tr className="bg-slate-100 text-slate-700 text-[10px] font-bold uppercase">
                      <th className="px-2.5 py-1.5 text-left">Data</th>
                      <th className="px-2.5 py-1.5 text-left">Perfil (Snapshot)</th>
                      <th className="px-2.5 py-1.5 text-right">Preço</th>
                      <th className="px-2.5 py-1.5 text-right">Rec. Líquida</th>
                      <th className="px-2.5 py-1.5 text-right">Margem</th>
                      <th className="px-2.5 py-1.5 text-left">Notas</th>
                    </tr>
                  </thead>
                  <tbody>
                    {savedHistory.map((h) => (
                      <tr key={h.id} className="border-t border-slate-200">
                        <td className="px-2.5 py-1.5 whitespace-nowrap text-[11px] text-slate-600">
                          {formatDateTimePtBr(h.created_at)}
                        </td>
                        <td className="px-2.5 py-1.5">
                          <span className="font-semibold text-slate-800">
                            {h.profile_version_snapshot?.name || "Perfil"}
                          </span>{" "}
                          <span className="text-[10px] font-mono text-slate-500">
                            v{h.profile_version_snapshot?.versionNumber ?? 1}
                          </span>
                        </td>
                        <td className="px-2.5 py-1.5 text-right font-mono">
                          {formatCurrencyPtBr(String(h.simulated_price_rs))}
                        </td>
                        <td className="px-2.5 py-1.5 text-right font-mono">
                          {formatCurrencyPtBr(String(h.net_revenue_rs))}
                        </td>
                        <td className="px-2.5 py-1.5 text-right font-mono font-bold">
                          {formatCurrencyPtBr(String(h.margin_rs))}{" "}
                          {h.margin_pct_on_net_revenue !== null
                            ? `(${formatPctPtBr(String(h.margin_pct_on_net_revenue))})`
                            : "(Prejuízo)"}
                        </td>
                        <td className="px-2.5 py-1.5 text-[11px] text-slate-600 max-w-[180px] truncate">
                          {h.notes || "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
