"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  Box,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  FileSpreadsheet,
  Loader2,
  MapPin,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Sparkles,
  Star,
  Truck,
} from "lucide-react";
import {
  buildFreightAnswerText,
  calculateTranslovatoVolumeMetrics,
  calculateTwoStepFreightQuote,
  CARRIER_PRESETS,
  convertDimensionToMeters,
  DEFAULT_TRANSLOVATO_COMPANY,
  extractDefaultQuoteProductLabel,
  formatCep,
  formatCurrencyValuePtBr,
  formatFreightProductPhrase,
  formatMetersPtBr,
  formatModuleQuantityParts,
  formatStateUfFull,
  normalizeModuleQuantity,
  parsePtBrMoney,
  resolveInitialFreightQuoteValues,
  type CepAddressInfo,
  type DimensionUnitInput,
} from "@/lib/perguntas/cep-and-freight";
import {
  apiFetchErpFreightProducts,
  apiLookupCep,
  apiQuoteTranslovato,
  apiSaveFreightQuote,
  type ErpFreightProductOptionDto,
} from "@/lib/perguntas/perguntas-client";

const DEFAULT_ERP_PRODUCT_STORAGE_KEY = "erp_perguntas_default_erp_product_id_v1";
const PRODUCT_CLASS_STORAGE_KEY = "erp_perguntas_translovato_product_class_v1";
const DELIVERY_BUFFER_DAYS_STORAGE_KEY = "erp_perguntas_delivery_buffer_days_v1";

export interface FreightQuoteDraftSnapshot {
  carrierName: string;
  quantity: number;
  productLabel: string;
  kitLabel: string;
  cep: string;
  uf: string | null;
  city: string | null;
  productInvoiceValue: number;
  freightQuote1Amount: number;
  quote1Code: string | null;
  freightQuote2Amount: number;
  quote2Code: string | null;
  freightPriceRs: number;
  carrierDeliveryBusinessDays: number | null;
  deliveryBusinessDays: string;
  quoteCode: string | null;
  savedSignature: string | null;
  currentSignature: string;
}

interface FreightQuoteBuilderCardProps {
  channel?: "mercadolivre" | "shopee" | "manual";
  initialCep?: string | null;
  initialQuantity?: number | null;
  initialQuantityUnit?: "module" | "kit" | null;
  buyerName?: string | null;
  buyerFirstName?: string | null;
  defaultProductLabel?: string;
  listingPriceRs?: number | null;
  listingItemId?: string | null;
  questionId?: number | null;
  erpProductId?: string | null;
  erpWeightGrams?: number | null;
  erpWidth?: number | null;
  erpHeight?: number | null;
  erpDepth?: number | null;
  erpDimensionUnit?: DimensionUnitInput | null;
  erpDimensionsLabel?: string | null;
  onApplyAnswerText: (generatedText: string) => void;
  onDraftChange?: (draft: FreightQuoteDraftSnapshot) => void;
  onQuoteSaved?: () => void;
}

export function FreightQuoteBuilderCard({
  channel = "mercadolivre",
  initialCep,
  initialQuantity,
  initialQuantityUnit,
  buyerName,
  buyerFirstName,
  defaultProductLabel = "",
  listingPriceRs,
  listingItemId,
  questionId,
  erpProductId,
  erpWeightGrams,
  erpWidth,
  erpHeight,
  erpDepth,
  erpDimensionUnit,
  onApplyAnswerText,
  onDraftChange,
  onQuoteSaved,
}: FreightQuoteBuilderCardProps) {
  const [carrierName, setCarrierName] = useState<string>(CARRIER_PRESETS[0]);
  const [cepInput, setCepInput] = useState<string>(initialCep ? formatCep(initialCep) : "");
  const [address, setAddress] = useState<CepAddressInfo | null>(null);
  const [lookingUpCep, setLookingUpCep] = useState<boolean>(false);
  const [cepError, setCepError] = useState<string | null>(null);

  // Produtos do cadastro ERP para puxar dimensões (em metros) e peso pelo Código/SKU
  const [erpProducts, setErpProducts] = useState<ErpFreightProductOptionDto[]>([]);
  const [defaultErpProductId, setDefaultErpProductId] = useState<string>("");
  const [selectedErpProductId, setSelectedErpProductId] = useState<string>(erpProductId ?? "");
  const [erpSearchCode, setErpSearchCode] = useState<string>("");

  // Classificação do campo PRODUTO* na Etapa 4 da Translovato + CNPJ/CPF Etapas 1 e 2
  const [productClassification, setProductClassification] = useState<string>(
    DEFAULT_TRANSLOVATO_COMPANY.defaultProductClassification
  );
  const [senderCnpjInput, setSenderCnpjInput] = useState<string>(
    DEFAULT_TRANSLOVATO_COMPANY.senderCnpjFormatted
  );
  const [recipientDocInput, setRecipientDocInput] = useState<string>(
    DEFAULT_TRANSLOVATO_COMPANY.defaultRecipientDocumentFormatted
  );

  // Quantidade, Produto na resposta e Preço Unitário / Override de NF
  const initialResolvedQuote = resolveInitialFreightQuoteValues({
    questionQuantity: initialQuantity,
    questionQuantityUnit: initialQuantityUnit,
    listingTitle: defaultProductLabel,
    listingPriceRs,
  });
  const [quantityInput, setQuantityInput] = useState<string>(
    String(normalizeModuleQuantity(initialResolvedQuote.quantity))
  );
  const [productLabel, setProductLabel] = useState<string>(
    extractDefaultQuoteProductLabel(defaultProductLabel)
  );
  const [unitPriceInput, setUnitPriceInput] = useState<string>(
    initialResolvedQuote.unitPriceRs != null && initialResolvedQuote.unitPriceRs > 0
      ? formatCurrencyValuePtBr(initialResolvedQuote.unitPriceRs)
      : ""
  );
  // Se preenchido manualmente, sobrescreve (Unitário × Qtd) — útil quando o anúncio já é Kit
  const [invoiceOverrideInput, setInvoiceOverrideInput] = useState<string>("");

  // Overrides opcionais em metros e kg unitário (pré-preenchidos pelo cadastro do produto ERP)
  const [unitWeightKgInput, setUnitWeightKgInput] = useState<string>("");
  const [heightMInput, setHeightMInput] = useState<string>("");
  const [widthMInput, setWidthMInput] = useState<string>("");
  const [depthMInput, setDepthMInput] = useState<string>("");

  // Etapa 1 — Somente produtos (cot. 1)
  const [freightQuote1Input, setFreightQuote1Input] = useState<string>("");
  const [deliveryDays, setDeliveryDays] = useState<string>("07");
  const [deliveryBufferDays, setDeliveryBufferDays] = useState<number>(1);
  const [quote1Code, setQuote1Code] = useState<string>("");

  // Etapa 2 — NF cheia (cot. 2)
  const [freightQuote2Input, setFreightQuote2Input] = useState<string>("");
  const [quote2Code, setQuote2Code] = useState<string>("");

  // Frete informado ao cliente (override opcional; se vazio usa cálculo automático +5% arredondado)
  const [informedOverride, setInformedOverride] = useState<string>("");

  const [quotingApi, setQuotingApi] = useState<boolean>(false);
  const [dimensionsOpen, setDimensionsOpen] = useState<boolean>(false);
  const [copiedField, setCopiedField] = useState<string | null>(null);
  const [savingQuote, setSavingQuote] = useState<boolean>(false);
  const [savedSignature, setSavedSignature] = useState<string | null>(null);
  const [saveMessage, setSaveMessage] = useState<{
    type: "success" | "error" | "info";
    text: string;
  } | null>(null);

  // Carrega lista leve de produtos ERP + preferências locais
  useEffect(() => {
    let savedDefaultId = "";
    try {
      savedDefaultId =
        window.localStorage.getItem(DEFAULT_ERP_PRODUCT_STORAGE_KEY) || "";
      setDefaultErpProductId(savedDefaultId);
      const savedClass = window.localStorage.getItem(PRODUCT_CLASS_STORAGE_KEY);
      if (savedClass && savedClass.trim()) {
        setProductClassification(savedClass);
      }
      const savedBuffer = window.localStorage.getItem(DELIVERY_BUFFER_DAYS_STORAGE_KEY);
      if (savedBuffer !== null) {
        const parsedBuffer = Number(savedBuffer);
        if (Number.isInteger(parsedBuffer) && parsedBuffer >= 0 && parsedBuffer <= 15) {
          setDeliveryBufferDays(parsedBuffer);
        }
      }
    } catch {
      // Ignora erro de storage
    }

    apiFetchErpFreightProducts()
      .then((res) => {
        setErpProducts(res.products);
        setSelectedErpProductId((prev) => {
          if (prev) return prev;
          if (savedDefaultId && res.products.some((p) => p.id === savedDefaultId)) {
            return savedDefaultId;
          }
          // Se houver apenas 1 produto ativo no ERP, seleciona automaticamente
          if (res.products.length === 1) {
            return res.products[0].id;
          }
          return "";
        });
      })
      .catch(() => {
        // Silencioso caso o módulo de produtos não esteja populado
      });
  }, []);

  const selectedErpProduct = useMemo(
    () => erpProducts.find((p) => p.id === selectedErpProductId) ?? null,
    [erpProducts, selectedErpProductId]
  );

  // Quando um produto ERP é selecionado (ou muda), popula medidas em metros e peso unitário (kg)
  const applyErpProductDimensions = (prod: ErpFreightProductOptionDto | null) => {
    if (!prod) return;
    const hM = convertDimensionToMeters(prod.height, prod.dimensionUnit);
    const wM = convertDimensionToMeters(prod.width, prod.dimensionUnit);
    const dM = convertDimensionToMeters(prod.depth, prod.dimensionUnit);
    const weightKg = prod.weightGrams > 0 ? prod.weightGrams / 1000 : 0;

    setHeightMInput(hM > 0 ? formatMetersPtBr(hM, 4) : "");
    setWidthMInput(wM > 0 ? formatMetersPtBr(wM, 4) : "");
    setDepthMInput(dM > 0 ? formatMetersPtBr(dM, 4) : "");
    setUnitWeightKgInput(
      weightKg > 0
        ? weightKg.toLocaleString("pt-BR", {
            minimumFractionDigits: 2,
            maximumFractionDigits: 3,
          })
        : ""
    );

    // Se não havia preço de anúncio (ex: Shopee), sugere o preço do ERP
    setUnitPriceInput((curr) =>
      curr.trim() === "" && prod.suggestedPrice > 0
        ? formatCurrencyValuePtBr(prod.suggestedPrice)
        : curr
    );
    // Se o rótulo do produto estava vazio, extrai potência/nome do produto ERP
    setProductLabel((curr) =>
      curr.trim() === "" ? extractDefaultQuoteProductLabel(prod.name) : curr
    );
  };

  const lookupCep = async (rawCep: string) => {
    const digits = rawCep.replace(/\D/g, "");
    if (digits.length !== 8) {
      setAddress(null);
      return;
    }
    setLookingUpCep(true);
    setCepError(null);
    try {
      const res = await apiLookupCep(digits);
      setAddress(res.address);
    } catch (err) {
      setAddress(null);
      setCepError(err instanceof Error ? err.message : "CEP não encontrado.");
    } finally {
      setLookingUpCep(false);
    }
  };

  // Reset ao trocar de pergunta
  useEffect(() => {
    const formatted = initialCep ? formatCep(initialCep) : "";
    const resolved = resolveInitialFreightQuoteValues({
      questionQuantity: initialQuantity,
      questionQuantityUnit: initialQuantityUnit,
      listingTitle: defaultProductLabel,
      listingPriceRs,
    });
    setCepInput(formatted);
    setQuantityInput(String(normalizeModuleQuantity(resolved.quantity)));
    setProductLabel(extractDefaultQuoteProductLabel(defaultProductLabel));
    setUnitPriceInput(
      resolved.unitPriceRs != null && resolved.unitPriceRs > 0
        ? formatCurrencyValuePtBr(resolved.unitPriceRs)
        : ""
    );
    setInvoiceOverrideInput("");
    setFreightQuote1Input("");
    setQuote1Code("");
    setFreightQuote2Input("");
    setQuote2Code("");
    setInformedOverride("");
    setRecipientDocInput(senderCnpjInput);
    setSavedSignature(null);
    setSaveMessage(null);
    setAddress(null);
    setCepError(null);

    // Prioriza vínculo do anúncio; senão usa o produto ERP padrão salvo
    if (erpProductId) {
      setSelectedErpProductId(erpProductId);
    } else if (defaultErpProductId) {
      setSelectedErpProductId(defaultErpProductId);
    }

    // Se o anúncio trouxe medidas diretas, pré-popula
    if (erpHeight || erpWidth || erpDepth || erpWeightGrams) {
      const unit = erpDimensionUnit || "cm";
      const hM = convertDimensionToMeters(erpHeight, unit);
      const wM = convertDimensionToMeters(erpWidth, unit);
      const dM = convertDimensionToMeters(erpDepth, unit);
      const wKg = erpWeightGrams && erpWeightGrams > 0 ? erpWeightGrams / 1000 : 0;
      if (hM > 0) setHeightMInput(formatMetersPtBr(hM, 4));
      if (wM > 0) setWidthMInput(formatMetersPtBr(wM, 4));
      if (dM > 0) setDepthMInput(formatMetersPtBr(dM, 4));
      if (wKg > 0) {
        setUnitWeightKgInput(
          wKg.toLocaleString("pt-BR", {
            minimumFractionDigits: 2,
            maximumFractionDigits: 3,
          })
        );
      }
    }

    if (initialCep && initialCep.replace(/\D/g, "").length === 8) {
      void lookupCep(initialCep);
    }
  }, [
    initialCep,
    initialQuantity,
    initialQuantityUnit,
    defaultProductLabel,
    listingPriceRs,
    questionId,
    erpProductId,
    erpHeight,
    erpWidth,
    erpDepth,
    erpDimensionUnit,
    erpWeightGrams,
    defaultErpProductId,
  ]);

  useEffect(() => {
    if (selectedErpProduct) {
      applyErpProductDimensions(selectedErpProduct);
    }
  }, [selectedErpProduct]);

  const handleSearchCodeCommit = (rawCode: string) => {
    setErpSearchCode(rawCode);
    const needle = rawCode.trim().toUpperCase();
    if (!needle) return;
    const exact = erpProducts.find(
      (p) =>
        p.code.toUpperCase() === needle ||
        p.sku.toUpperCase() === needle
    );
    if (exact) {
      setSelectedErpProductId(exact.id);
      applyErpProductDimensions(exact);
    }
  };

  const handleToggleDefaultProduct = () => {
    if (!selectedErpProductId) return;
    const nextId =
      defaultErpProductId === selectedErpProductId ? "" : selectedErpProductId;
    setDefaultErpProductId(nextId);
    try {
      if (nextId) {
        window.localStorage.setItem(DEFAULT_ERP_PRODUCT_STORAGE_KEY, nextId);
      } else {
        window.localStorage.removeItem(DEFAULT_ERP_PRODUCT_STORAGE_KEY);
      }
    } catch {
      // Ignora
    }
  };

  const quantityParts = useMemo(
    () => formatModuleQuantityParts(quantityInput),
    [quantityInput]
  );

  // Motor Etapa 4 Translovato: multiplica Valor NF, Peso Total (kg) e Qtd. Volumes pela Quantidade!
  const volumeMetrics = useMemo(
    () =>
      calculateTranslovatoVolumeMetrics({
        quantity: quantityParts.quantity,
        unitPriceRs: unitPriceInput,
        invoiceOverrideRs: invoiceOverrideInput,
        unitWeightGrams: selectedErpProduct?.weightGrams ?? erpWeightGrams ?? null,
        unitWeightKgOverride: unitWeightKgInput,
        unitHeight: selectedErpProduct?.height ?? erpHeight ?? null,
        unitWidth: selectedErpProduct?.width ?? erpWidth ?? null,
        unitDepth: selectedErpProduct?.depth ?? erpDepth ?? null,
        dimensionUnit:
          selectedErpProduct?.dimensionUnit ?? erpDimensionUnit ?? "cm",
        heightMetersOverride: heightMInput,
        widthMetersOverride: widthMInput,
        depthMetersOverride: depthMInput,
      }),
    [
      quantityParts.quantity,
      unitPriceInput,
      invoiceOverrideInput,
      selectedErpProduct,
      erpWeightGrams,
      unitWeightKgInput,
      erpHeight,
      erpWidth,
      erpDepth,
      erpDimensionUnit,
      heightMInput,
      widthMInput,
      depthMInput,
    ]
  );

  const calc = useMemo(
    () =>
      calculateTwoStepFreightQuote({
        productInvoiceValue: volumeMetrics.effectiveInvoiceValueRs,
        freightQuote1Amount: parsePtBrMoney(freightQuote1Input),
        freightQuote2Amount: parsePtBrMoney(freightQuote2Input),
        marginPct: 5,
      }),
    [volumeMetrics.effectiveInvoiceValueRs, freightQuote1Input, freightQuote2Input]
  );

  const effectiveInformedAmount = useMemo(() => {
    const manual = parsePtBrMoney(informedOverride);
    return informedOverride.trim() !== "" && manual > 0
      ? manual
      : calc.suggestedInformedAmount;
  }, [informedOverride, calc.suggestedInformedAmount]);

  const activeQuoteCode = (quote2Code.trim() || quote1Code.trim() || "").toUpperCase();
  const baseDeliveryDaysNum =
    Number(String(deliveryDays || "").replace(/\D/g, "")) || 0;
  const effectiveDeliveryDaysNum =
    baseDeliveryDaysNum > 0 ? baseDeliveryDaysNum + deliveryBufferDays : 0;
  const effectiveDeliveryDaysPadded =
    effectiveDeliveryDaysNum > 0
      ? String(effectiveDeliveryDaysNum).padStart(2, "0")
      : "07";
  const effectiveKitLabel = formatFreightProductPhrase(
    quantityParts.quantity,
    productLabel.trim() ||
      extractDefaultQuoteProductLabel(defaultProductLabel) ||
      "Produto"
  );
  const currentSignature = useMemo(
    () =>
      JSON.stringify({
        q: questionId ?? null,
        c: carrierName || "Translovato",
        cep: cepInput.replace(/\D/g, ""),
        kit: effectiveKitLabel,
        inv: calc.productInvoiceValue,
        q1: calc.freightQuote1Amount,
        q1c: quote1Code.trim().toUpperCase(),
        q2: calc.freightQuote2Amount,
        q2c: quote2Code.trim().toUpperCase(),
        inf: effectiveInformedAmount,
        cdays: baseDeliveryDaysNum,
        days: effectiveDeliveryDaysPadded,
      }),
    [
      questionId,
      carrierName,
      cepInput,
      effectiveKitLabel,
      calc.productInvoiceValue,
      calc.freightQuote1Amount,
      quote1Code,
      calc.freightQuote2Amount,
      quote2Code,
      effectiveInformedAmount,
      baseDeliveryDaysNum,
      effectiveDeliveryDaysPadded,
    ]
  );

  useEffect(() => {
    onDraftChange?.({
      carrierName: carrierName || "Translovato",
      quantity: quantityParts.quantity,
      productLabel:
        productLabel.trim() || extractDefaultQuoteProductLabel(defaultProductLabel),
      kitLabel: effectiveKitLabel,
      cep: cepInput,
      uf: address?.uf ?? null,
      city: address?.city ?? null,
      productInvoiceValue: calc.productInvoiceValue,
      freightQuote1Amount: calc.freightQuote1Amount,
      quote1Code: quote1Code.trim() ? quote1Code.trim().toUpperCase() : null,
      freightQuote2Amount: calc.freightQuote2Amount,
      quote2Code: quote2Code.trim() ? quote2Code.trim().toUpperCase() : null,
      freightPriceRs: effectiveInformedAmount,
      carrierDeliveryBusinessDays:
        baseDeliveryDaysNum > 0 ? baseDeliveryDaysNum : null,
      deliveryBusinessDays: effectiveDeliveryDaysPadded,
      quoteCode: activeQuoteCode || null,
      savedSignature,
      currentSignature,
    });
  }, [
    onDraftChange,
    carrierName,
    quantityParts.quantity,
    productLabel,
    defaultProductLabel,
    effectiveKitLabel,
    cepInput,
    address?.uf,
    address?.city,
    calc.productInvoiceValue,
    calc.freightQuote1Amount,
    quote1Code,
    calc.freightQuote2Amount,
    quote2Code,
    effectiveInformedAmount,
    baseDeliveryDaysNum,
    effectiveDeliveryDaysPadded,
    activeQuoteCode,
    savedSignature,
    currentSignature,
  ]);

  const copyQuickField = async (label: string, value: string) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      setCopiedField(label);
      setTimeout(() => {
        setCopiedField((curr) => (curr === label ? null : curr));
      }, 1500);
    } catch {
      // Silencioso
    }
  };

  const handleAutoQuoteTranslovato = async () => {
    const cleanCep = cepInput.replace(/\D/g, "");
    if (cleanCep.length !== 8) {
      setSaveMessage({
        type: "error",
        text: "Informe um CEP destino válido (8 dígitos) para cotar na Translovato.",
      });
      return;
    }
    if (
      volumeMetrics.effectiveInvoiceValueRs <= 0 ||
      volumeMetrics.totalWeightKg <= 0 ||
      volumeMetrics.heightM <= 0 ||
      volumeMetrics.widthM <= 0 ||
      volumeMetrics.depthM <= 0
    ) {
      setSaveMessage({
        type: "error",
        text: "Selecione um Produto ERP (com peso e medidas cadastradas) ou preencha Valor NF, Peso (kg) e Altura/Largura/Profundidade (m).",
      });
      return;
    }

    setQuotingApi(true);
    setSaveMessage(null);
    try {
      const res = await apiQuoteTranslovato({
        senderCnpj: senderCnpjInput.replace(/\D/g, "") || null,
        recipientDocument: recipientDocInput.replace(/\D/g, "") || null,
        destinationCep: cleanCep,
        destinationUf: address?.uf ?? null,
        destinationCity: address?.city ?? null,
        invoiceValueRs: volumeMetrics.effectiveInvoiceValueRs,
        totalWeightKg: volumeMetrics.totalWeightKg,
        volumesQty: volumeMetrics.volumesQty,
        heightM: volumeMetrics.heightM,
        widthM: volumeMetrics.widthM,
        depthM: volumeMetrics.depthM,
        productClassification,
        erpProductCode: selectedErpProduct?.code ?? null,
        erpProductSku: selectedErpProduct?.sku ?? null,
      });

      if (!res.configured) {
        setSaveMessage({
          type: "info",
          text: res.message,
        });
        return;
      }

      if (res.quote1) {
        setFreightQuote1Input(formatCurrencyValuePtBr(res.quote1.priceRs));
        setDeliveryDays(String(res.quote1.deliveryBusinessDays).padStart(2, "0"));
        if (res.quote1.quoteCode) setQuote1Code(res.quote1.quoteCode);
      }
      if (res.quote2) {
        setFreightQuote2Input(formatCurrencyValuePtBr(res.quote2.priceRs));
        if (res.quote2.quoteCode) setQuote2Code(res.quote2.quoteCode);
      }
      setInformedOverride("");
      setSaveMessage({ type: "success", text: res.message });
    } catch (err) {
      setSaveMessage({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : "Falha ao consultar API da Translovato.",
      });
    } finally {
      setQuotingApi(false);
    }
  };

  const buildAnswer = () => {
    return buildFreightAnswerText({
      buyerFirstName,
      quantity: quantityParts.quantity,
      productLabel:
        productLabel ||
        extractDefaultQuoteProductLabel(defaultProductLabel) ||
        "este produto",
      cep: cepInput,
      uf: address?.uf ?? null,
      city: address?.city ?? null,
      freightPriceRs: effectiveInformedAmount,
      deliveryBusinessDays: effectiveDeliveryDaysPadded,
      quoteCode: activeQuoteCode || null,
    });
  };

  const handleSaveToSheet = async (): Promise<boolean> => {
    const cleanCep = cepInput.replace(/\D/g, "");
    if (cleanCep.length !== 8) {
      setSaveMessage({
        type: "error",
        text: "Informe um CEP válido (8 dígitos) antes de salvar na planilha.",
      });
      return false;
    }

    setSavingQuote(true);
    setSaveMessage(null);
    try {
      const res = await apiSaveFreightQuote({
        channel,
        carrierName: carrierName || "Translovato",
        customerName: buyerName || buyerFirstName || null,
        kitLabel: formatFreightProductPhrase(
          quantityParts.quantity,
          productLabel.trim() ||
            extractDefaultQuoteProductLabel(defaultProductLabel) ||
            "Produto"
        ),
        cep: cleanCep,
        city: address?.city ?? null,
        stateUf: address?.uf ? formatStateUfFull(address.uf) : null,
        listingItemId: listingItemId ?? null,
        questionId: questionId ?? null,
        productInvoiceValue: calc.productInvoiceValue,
        freightQuote1Amount: calc.freightQuote1Amount,
        deliveryBusinessDays:
          baseDeliveryDaysNum > 0 ? baseDeliveryDaysNum : null,
        informedDeliveryBusinessDays:
          effectiveDeliveryDaysNum > 0 ? effectiveDeliveryDaysNum : null,
        quote1Code: quote1Code.trim() || null,
        freightQuote2Amount: calc.freightQuote2Amount,
        quote2Code: quote2Code.trim() || null,
        marginPct: 5,
        freightInformedAmount: effectiveInformedAmount,
      });
      setSavedSignature(currentSignature);
      setSaveMessage({ type: "success", text: res.message });
      onQuoteSaved?.();
      return true;
    } catch (err) {
      setSaveMessage({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : "Erro ao salvar cotação na planilha.",
      });
      return false;
    } finally {
      setSavingQuote(false);
    }
  };

  const handleGenerateAndSave = async () => {
    const text = buildAnswer();
    onApplyAnswerText(text);
    await handleSaveToSheet();
  };

  const cleanDestinationCep = cepInput.replace(/\D/g, "");

  return (
    <div className="rounded-xl border border-sky-200 bg-sky-50/50 p-3.5 space-y-3">
      {/* Cabeçalho */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <Truck className="w-4 h-4 text-sky-700" />
          <span className="text-xs font-bold text-slate-900">
            Cotação de Frete / Transportadora (2 Etapas + 5%)
          </span>
          {address && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 border border-emerald-200 text-emerald-900 text-[10px] font-bold">
              <MapPin className="w-3 h-3" />
              {formatStateUfFull(address.uf)} • {address.city}
            </span>
          )}
          {copiedField && (
            <span className="px-2 py-0.5 rounded-full bg-slate-900 text-white text-[10px] font-bold">
              Copiado: {copiedField}
            </span>
          )}
          {savedSignature && savedSignature === currentSignature && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 border border-emerald-300 text-emerald-900 text-[10px] font-bold">
              <CheckCircle2 className="w-3 h-3" />
              Salva na planilha
            </span>
          )}
        </div>

        <button
          type="button"
          disabled={quotingApi}
          onClick={() => void handleAutoQuoteTranslovato()}
          title="Executa a Cotação 1 + Cotação 2 (NF Cheia) automaticamente via API Translovato (ou valida o payload pronto)"
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-sky-300 bg-white hover:bg-sky-100 text-sky-900 text-[10px] font-bold transition-colors disabled:opacity-50"
        >
          {quotingApi ? (
            <Loader2 className="w-3 h-3 animate-spin text-sky-700" />
          ) : (
            <Sparkles className="w-3 h-3 text-amber-500" />
          )}
          <span>Cotar Automático API Translovato</span>
        </button>
      </div>

      {/* Linha 1: Transportadora, CEP, Qtd, Produto na Resposta, Unitário e VALOR DA NF (Unit. × Qtd) */}
      <div className="grid grid-cols-2 sm:grid-cols-12 gap-2.5 items-end">
        <div className="col-span-2 sm:col-span-2">
          <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
            Transportadora
          </label>
          <select
            value={carrierName}
            onChange={(e) => setCarrierName(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-semibold text-slate-900"
          >
            {CARRIER_PRESETS.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </div>

        <div className="col-span-1 sm:col-span-2">
          <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
            CEP Destino
          </label>
          <div className="relative">
            <input
              type="text"
              value={cepInput}
              onChange={(e) => {
                const digits = e.target.value.replace(/\D/g, "").slice(0, 8);
                setCepInput(digits.length === 8 ? formatCep(digits) : e.target.value);
                if (digits.length === 8) {
                  void lookupCep(digits);
                } else {
                  setAddress(null);
                  setCepError(null);
                }
              }}
              placeholder="75115-660"
              className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono font-bold text-slate-900"
            />
            {lookingUpCep && (
              <Loader2 className="w-3.5 h-3.5 animate-spin text-sky-600 absolute right-2 top-2" />
            )}
          </div>
          {cepError && (
            <span className="block text-[9px] text-rose-600 mt-0.5">{cepError}</span>
          )}
        </div>

        <div className="col-span-1 sm:col-span-2">
          <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
            Qtd ({quantityParts.unitLabel})
          </label>
          <input
            type="number"
            min={1}
            max={999}
            value={quantityInput}
            onChange={(e) => setQuantityInput(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-mono font-bold text-center text-slate-900"
          />
        </div>

        <div className="col-span-2 sm:col-span-2">
          <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
            Produto / Potência
          </label>
          <input
            type="text"
            value={productLabel}
            onChange={(e) => setProductLabel(e.target.value)}
            placeholder="Ex: 600W"
            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
          />
        </div>

        <div className="col-span-1 sm:col-span-2">
          <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
            Preço Unit. (R$)
          </label>
          <input
            type="text"
            inputMode="decimal"
            value={unitPriceInput}
            onChange={(e) => setUnitPriceInput(e.target.value)}
            placeholder="856,99"
            className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-mono text-slate-900"
          />
        </div>

        <div className="col-span-1 sm:col-span-2">
          <div className="flex items-center justify-between mb-0.5">
            <label
              className="text-[10px] font-bold text-sky-900 whitespace-nowrap"
              title="Valor da NF na Cotação 1 (Unitário × Qtd). Digite aqui se quiser sobrescrever manualmente para Kits."
            >
              VALOR DA NF* (Cot.1)
            </label>
            <div className="flex items-center gap-1">
              {volumeMetrics.isInvoiceOverridden && (
                <button
                  type="button"
                  onClick={() => setInvoiceOverrideInput("")}
                  title="Voltar para cálculo automático (Preço Unit. × Qtd)"
                  className="text-amber-700 hover:text-amber-950"
                >
                  <RotateCcw className="w-2.5 h-2.5" />
                </button>
              )}
              {volumeMetrics.effectiveInvoiceValueRs > 0 && (
                <button
                  type="button"
                  onClick={() =>
                    void copyQuickField(
                      "Valor da NF (Cot. 1)",
                      formatCurrencyValuePtBr(volumeMetrics.effectiveInvoiceValueRs)
                    )
                  }
                  title="Copiar Valor da NF (Cot. 1) para Etapa 4 da Translovato"
                  className="text-sky-700 hover:text-sky-950"
                >
                  <Copy className="w-2.5 h-2.5" />
                </button>
              )}
            </div>
          </div>
          <input
            type="text"
            inputMode="decimal"
            value={
              invoiceOverrideInput !== ""
                ? invoiceOverrideInput
                : volumeMetrics.calculatedInvoiceValueRs > 0
                ? formatCurrencyValuePtBr(volumeMetrics.calculatedInvoiceValueRs)
                : ""
            }
            onChange={(e) => setInvoiceOverrideInput(e.target.value)}
            placeholder="856,99"
            className="w-full rounded-lg border border-sky-400 bg-white px-2 py-1.5 text-xs font-mono font-extrabold text-sky-950"
          />
        </div>
      </div>

      {/* Bloco 2: Faixa Resumo Translovato (1 clique p/ copiar) + Gaveta Retrátil de Produto ERP / Medidas */}
      <div className="bg-white/95 border border-sky-200/80 rounded-lg p-2.5 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
            <span className="inline-flex items-center gap-1 font-bold text-slate-800 mr-0.5">
              <Box className="w-3.5 h-3.5 text-sky-700" />
              <span>Translovato:</span>
            </span>

            {selectedErpProduct ? (
              <span
                className="px-2 py-0.5 rounded-md bg-slate-100 border border-slate-200 text-slate-800 text-[10px] font-bold max-w-[200px] truncate"
                title={`[${selectedErpProduct.code || selectedErpProduct.sku}] ${selectedErpProduct.name}`}
              >
                {selectedErpProduct.name}
              </span>
            ) : (
              <span className="px-2 py-0.5 rounded-md bg-amber-50 border border-amber-200 text-amber-900 text-[10px] font-semibold">
                Sem produto ERP selecionado
              </span>
            )}

            <button
              type="button"
              onClick={() =>
                void copyQuickField(
                  "CNPJ Remetente",
                  senderCnpjInput.replace(/\D/g, "") ||
                    DEFAULT_TRANSLOVATO_COMPANY.senderCnpjDigits
                )
              }
              title={`Copiar CNPJ Remetente (${senderCnpjInput})`}
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-50 hover:bg-sky-100 border border-slate-200 text-slate-700 font-mono text-[10px] font-bold transition-colors"
            >
              <span>
                {recipientDocInput.replace(/\D/g, "") ===
                senderCnpjInput.replace(/\D/g, "")
                  ? "CNPJ"
                  : "CNPJ Remet."}
              </span>
              <Copy className="w-2.5 h-2.5 text-sky-700" />
            </button>

            {recipientDocInput.replace(/\D/g, "") !==
              senderCnpjInput.replace(/\D/g, "") &&
              recipientDocInput.replace(/\D/g, "").length >= 11 && (
                <button
                  type="button"
                  onClick={() =>
                    void copyQuickField(
                      "CPF/CNPJ Destinatário",
                      recipientDocInput.replace(/\D/g, "")
                    )
                  }
                  title={`Copiar CPF/CNPJ Destinatário (${recipientDocInput})`}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-50 hover:bg-amber-100 border border-amber-300 text-amber-950 font-mono text-[10px] font-bold transition-colors"
                >
                  <span>Dest: {recipientDocInput}</span>
                  <Copy className="w-2.5 h-2.5 text-amber-800" />
                </button>
              )}

            {cleanDestinationCep.length === 8 && (
              <button
                type="button"
                onClick={() =>
                  void copyQuickField("CEP Entrega", cleanDestinationCep)
                }
                title="Copiar CEP de Entrega sem traço"
                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-sky-50 hover:bg-sky-100 border border-sky-200 text-sky-900 font-mono text-[10px] font-bold transition-colors"
              >
                <span>CEP {cleanDestinationCep}</span>
                <Copy className="w-2.5 h-2.5" />
              </button>
            )}

            <button
              type="button"
              disabled={volumeMetrics.totalWeightKg <= 0}
              onClick={() =>
                void copyQuickField(
                  "Peso Total (kg)",
                  formatCurrencyValuePtBr(volumeMetrics.totalWeightKg)
                )
              }
              title="Copiar Peso Total (kg) para Etapa 4 da Translovato"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-sky-50 hover:bg-sky-100 border border-sky-200 text-sky-950 font-mono text-[10px] font-bold transition-colors disabled:opacity-50"
            >
              <span>{formatCurrencyValuePtBr(volumeMetrics.totalWeightKg)} kg</span>
              <Copy className="w-2.5 h-2.5" />
            </button>

            <button
              type="button"
              onClick={() =>
                void copyQuickField(
                  "Qtd. Volumes",
                  String(volumeMetrics.volumesQty)
                )
              }
              title="Copiar Qtd. Volumes para Etapa 4 da Translovato"
              className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-sky-50 hover:bg-sky-100 border border-sky-200 text-sky-950 font-mono text-[10px] font-bold transition-colors"
            >
              <span>{volumeMetrics.volumesQty} vol.</span>
              <Copy className="w-2.5 h-2.5" />
            </button>

            {(volumeMetrics.heightM > 0 ||
              volumeMetrics.widthM > 0 ||
              volumeMetrics.depthM > 0) && (
              <div className="inline-flex items-center rounded-md border border-slate-200 bg-slate-50 overflow-hidden font-mono text-[10px]">
                <button
                  type="button"
                  onClick={() =>
                    void copyQuickField(
                      "Altura (m)",
                      formatMetersPtBr(volumeMetrics.heightM, 4)
                    )
                  }
                  title="Copiar Altura (m)"
                  className="px-1.5 py-0.5 hover:bg-sky-100 text-slate-800 font-bold"
                >
                  A:{formatMetersPtBr(volumeMetrics.heightM, 3)}
                </button>
                <span className="text-slate-300">×</span>
                <button
                  type="button"
                  onClick={() =>
                    void copyQuickField(
                      "Largura (m)",
                      formatMetersPtBr(volumeMetrics.widthM, 4)
                    )
                  }
                  title="Copiar Largura (m)"
                  className="px-1.5 py-0.5 hover:bg-sky-100 text-slate-800 font-bold"
                >
                  L:{formatMetersPtBr(volumeMetrics.widthM, 3)}
                </button>
                <span className="text-slate-300">×</span>
                <button
                  type="button"
                  onClick={() =>
                    void copyQuickField(
                      "Profundidade (m)",
                      formatMetersPtBr(volumeMetrics.depthM, 4)
                    )
                  }
                  title="Copiar Profundidade (m)"
                  className="px-1.5 py-0.5 hover:bg-sky-100 text-slate-800 font-bold"
                >
                  P:{formatMetersPtBr(volumeMetrics.depthM, 3)}m
                </button>
              </div>
            )}
          </div>

          <button
            type="button"
            onClick={() => setDimensionsOpen((v) => !v)}
            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 text-[10px] font-bold shrink-0 transition-colors"
          >
            <SlidersHorizontal className="w-3 h-3 text-sky-700" />
            <span>{dimensionsOpen ? "Ocultar Medidas" : "Editar Produto / Medidas"}</span>
            {dimensionsOpen ? (
              <ChevronUp className="w-3 h-3" />
            ) : (
              <ChevronDown className="w-3 h-3" />
            )}
          </button>
        </div>

        {/* Gaveta expandida sob demanda para trocar modelo ERP ou ajustar medidas em metros */}
        {dimensionsOpen && (
          <div className="pt-2.5 border-t border-slate-100 space-y-2.5">
            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end">
              <div className="sm:col-span-3">
                <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                  Código / SKU Produto ERP
                </label>
                <input
                  type="text"
                  value={erpSearchCode}
                  onChange={(e) => handleSearchCodeCommit(e.target.value)}
                  placeholder={
                    selectedErpProduct
                      ? `${selectedErpProduct.code || selectedErpProduct.sku}`
                      : "Digite cód/SKU (ex: 600W)"
                  }
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono uppercase text-slate-900"
                />
              </div>

              <div className="sm:col-span-6">
                <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                  Modelo no Cadastro de Produtos (puxa Peso e Medidas p/ Translovato)
                </label>
                <div className="flex items-center gap-1.5">
                  <select
                    value={selectedErpProductId}
                    onChange={(e) => {
                      const id = e.target.value;
                      setSelectedErpProductId(id);
                      const found = erpProducts.find((p) => p.id === id) ?? null;
                      if (found) {
                        setErpSearchCode(found.code || found.sku);
                        applyErpProductDimensions(found);
                      }
                    }}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-900"
                  >
                    <option value="">
                      {erpProducts.length === 0
                        ? "Nenhum produto cadastrado em Produtos ERP (preencha medidas abaixo)"
                        : "Selecione a placa / produto do ERP..."}
                    </option>
                    {erpProducts.map((p) => (
                      <option key={p.id} value={p.id}>
                        [{p.code || p.sku}] {p.name}{" "}
                        {p.weightGrams > 0
                          ? `• ${(p.weightGrams / 1000).toFixed(1)}kg`
                          : ""}
                      </option>
                    ))}
                  </select>

                  {selectedErpProductId && (
                    <button
                      type="button"
                      onClick={handleToggleDefaultProduct}
                      title={
                        defaultErpProductId === selectedErpProductId
                          ? "Produto padrão ativo para novas cotações"
                          : "Definir este modelo como padrão automático nas próximas cotações"
                      }
                      className={`inline-flex items-center gap-1 px-2 py-1.5 rounded-lg border text-[10px] font-bold shrink-0 ${
                        defaultErpProductId === selectedErpProductId
                          ? "bg-amber-100 border-amber-300 text-amber-950"
                          : "bg-white border-slate-300 text-slate-600 hover:bg-slate-50"
                      }`}
                    >
                      <Star
                        className={`w-3 h-3 ${
                          defaultErpProductId === selectedErpProductId
                            ? "fill-amber-500 text-amber-600"
                            : ""
                        }`}
                      />
                      <span>Padrão</span>
                    </button>
                  )}
                </div>
              </div>

              <div className="sm:col-span-3">
                <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
                  Etapa 4 — Campo PRODUTO*
                </label>
                <input
                  type="text"
                  value={productClassification}
                  onChange={(e) => {
                    setProductClassification(e.target.value);
                    try {
                      window.localStorage.setItem(
                        PRODUCT_CLASS_STORAGE_KEY,
                        e.target.value
                      );
                    } catch {
                      // Ignora
                    }
                  }}
                  placeholder="PAINEL SOLAR / DIVERSOS"
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-12 gap-2 items-end pt-1 border-t border-slate-100">
              <div className="sm:col-span-4">
                <div className="flex items-center justify-between mb-0.5">
                  <label className="text-[10px] font-bold text-slate-600">
                    Etapa 1 — CNPJ Remetente*
                  </label>
                  <button
                    type="button"
                    onClick={() =>
                      void copyQuickField(
                        "CNPJ Remetente",
                        senderCnpjInput.replace(/\D/g, "")
                      )
                    }
                    title="Copiar CNPJ do Remetente (somente números)"
                    className="text-sky-700 hover:text-sky-950"
                  >
                    <Copy className="w-2.5 h-2.5" />
                  </button>
                </div>
                <input
                  type="text"
                  value={senderCnpjInput}
                  onChange={(e) => setSenderCnpjInput(e.target.value)}
                  placeholder="78.323.094/0004-70"
                  className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono text-slate-900"
                />
              </div>

              <div className="sm:col-span-4">
                <div className="flex items-center justify-between mb-0.5">
                  <label className="text-[10px] font-bold text-sky-900">
                    Etapa 2 — CPF/CNPJ Destinatário (Comprador)
                  </label>
                  <div className="flex items-center gap-1.5">
                    {recipientDocInput.replace(/\D/g, "") !==
                      senderCnpjInput.replace(/\D/g, "") && (
                      <button
                        type="button"
                        onClick={() => setRecipientDocInput(senderCnpjInput)}
                        title="Usar o mesmo CNPJ da empresa (padrão)"
                        className="text-amber-700 hover:text-amber-950"
                      >
                        <RotateCcw className="w-2.5 h-2.5" />
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        void copyQuickField(
                          "CPF/CNPJ Destinatário",
                          recipientDocInput.replace(/\D/g, "")
                        )
                      }
                      title="Copiar CPF/CNPJ do Destinatário (somente números)"
                      className="text-sky-700 hover:text-sky-950"
                    >
                      <Copy className="w-2.5 h-2.5" />
                    </button>
                  </div>
                </div>
                <input
                  type="text"
                  value={recipientDocInput}
                  onChange={(e) => setRecipientDocInput(e.target.value)}
                  placeholder="78.323.094/0004-70 (ou CPF/CNPJ do comprador)"
                  className="w-full rounded-lg border border-sky-300 bg-white px-2.5 py-1.5 text-xs font-mono font-semibold text-slate-900"
                />
              </div>

              <div className="sm:col-span-4 flex flex-col justify-end text-[10px] text-slate-500 pb-1">
                <span>
                  Coleta:{" "}
                  <strong className="font-mono text-slate-700">
                    {DEFAULT_TRANSLOVATO_COMPANY.collectCepDigits}
                  </strong>{" "}
                  (Florianópolis/SC) • Redespacho: <strong>NÃO</strong>
                </span>
                {volumeMetrics.totalCubageM3 > 0 && (
                  <span className="font-mono">
                    Cubagem ref.: {formatMetersPtBr(volumeMetrics.totalCubageM3, 4)} m³
                  </span>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-6 gap-2">
              <div>
                <label className="block text-[9px] font-bold text-slate-500 mb-0.5">
                  Peso Unit. (kg)
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={unitWeightKgInput}
                  onChange={(e) => setUnitWeightKgInput(e.target.value)}
                  placeholder="31,50"
                  className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs font-mono text-slate-900"
                />
              </div>

              <div className="bg-sky-50/80 border border-sky-200 rounded px-2 py-1 flex flex-col justify-between">
                <span className="text-[9px] font-bold text-sky-900 uppercase">
                  PESO TOTAL (KG)*
                </span>
                <span className="text-xs font-mono font-extrabold text-sky-950">
                  {formatCurrencyValuePtBr(volumeMetrics.totalWeightKg)} kg
                </span>
              </div>

              <div className="bg-sky-50/80 border border-sky-200 rounded px-2 py-1 flex flex-col justify-between">
                <span className="text-[9px] font-bold text-sky-900 uppercase">
                  QTD. VOLUMES*
                </span>
                <span className="text-xs font-mono font-extrabold text-sky-950">
                  {volumeMetrics.volumesQty} vol.
                </span>
              </div>

              <div>
                <label className="block text-[9px] font-bold text-slate-600 uppercase mb-0.5">
                  ALTURA (M)*
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={heightMInput}
                  onChange={(e) => setHeightMInput(e.target.value)}
                  placeholder="2,28"
                  className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs font-mono font-bold text-slate-900"
                />
              </div>

              <div>
                <label className="block text-[9px] font-bold text-slate-600 uppercase mb-0.5">
                  LARGURA (M)*
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={widthMInput}
                  onChange={(e) => setWidthMInput(e.target.value)}
                  placeholder="1,13"
                  className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs font-mono font-bold text-slate-900"
                />
              </div>

              <div>
                <label className="block text-[9px] font-bold text-slate-600 uppercase mb-0.5">
                  PROFUNDIDADE (M)*
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={depthMInput}
                  onChange={(e) => setDepthMInput(e.target.value)}
                  placeholder="0,04"
                  className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs font-mono font-bold text-slate-900"
                />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* Linha 2: Cotação 1 -> NF Cheia -> Cotação 2 -> +5% -> Informado ao Cliente */}
      <div className="grid grid-cols-2 sm:grid-cols-7 gap-2 bg-white/90 border border-sky-100 rounded-lg p-2.5">
        <div>
          <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
            Frete Cot. 1 (R$)
          </label>
          <input
            type="text"
            inputMode="decimal"
            value={freightQuote1Input}
            onChange={(e) => setFreightQuote1Input(e.target.value)}
            placeholder="199,06"
            className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-mono font-bold text-slate-900"
          />
        </div>

        <div>
          <label
            className="block text-[10px] font-bold text-slate-600 mb-0.5"
            title="Informe o prazo da transportadora e escolha a folga de segurança (+1 d.ú. padrão) para informar ao cliente"
          >
            Prazo Transp. (d.ú.)
          </label>
          <div className="flex items-center gap-1">
            <input
              type="text"
              inputMode="numeric"
              value={deliveryDays}
              onChange={(e) => setDeliveryDays(e.target.value)}
              placeholder="04"
              className="w-full min-w-0 rounded-lg border border-slate-300 bg-white px-1.5 py-1.5 text-xs font-mono font-bold text-center text-slate-900"
            />
            <select
              value={deliveryBufferDays}
              onChange={(e) => {
                const next = Number(e.target.value) || 0;
                setDeliveryBufferDays(next);
                try {
                  window.localStorage.setItem(
                    DELIVERY_BUFFER_DAYS_STORAGE_KEY,
                    String(next)
                  );
                } catch {
                  // Ignora
                }
              }}
              title="Folga de segurança somada ao prazo da transportadora (salva como padrão)"
              className="rounded-lg border border-sky-300 bg-sky-50 px-1 py-1.5 text-[11px] font-mono font-bold text-sky-900 shrink-0"
            >
              <option value={0}>+0</option>
              <option value={1}>+1</option>
              <option value={2}>+2</option>
              <option value={3}>+3</option>
            </select>
          </div>
          {effectiveDeliveryDaysNum > 0 && (
            <span className="block text-[9px] text-sky-700 font-semibold mt-0.5">
              Informar: {effectiveDeliveryDaysPadded} d.ú.
            </span>
          )}
        </div>

        <div>
          <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
            Nº Cot. 1
          </label>
          <input
            type="text"
            value={quote1Code}
            onChange={(e) => setQuote1Code(e.target.value)}
            placeholder="Opcional"
            className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-mono uppercase text-slate-900"
          />
        </div>

        <div className="bg-emerald-50/80 border border-emerald-200 rounded-lg px-2 py-1 flex flex-col justify-between">
          <div className="flex items-center justify-between gap-1">
            <span className="text-[9px] font-bold text-emerald-800 uppercase">
              NF Cheia (Cot.2)
            </span>
            {calc.fullInvoiceValue > 0 && (
              <button
                type="button"
                onClick={() =>
                  void copyQuickField(
                    "NF Cheia (Cot. 2)",
                    formatCurrencyValuePtBr(calc.fullInvoiceValue)
                  )
                }
                title="Copiar valor da NF Cheia para fazer a Cotação 2 na Translovato"
                className="text-emerald-700 hover:text-emerald-950"
              >
                <Copy className="w-3 h-3" />
              </button>
            )}
          </div>
          <span className="text-xs font-mono font-extrabold text-emerald-950">
            R$ {formatCurrencyValuePtBr(calc.fullInvoiceValue)}
          </span>
        </div>

        <div>
          <label className="block text-[10px] font-bold text-emerald-800 mb-0.5">
            Frete Cot. 2 (R$)
          </label>
          <input
            type="text"
            inputMode="decimal"
            value={freightQuote2Input}
            onChange={(e) => setFreightQuote2Input(e.target.value)}
            placeholder="199,00"
            className="w-full rounded-lg border border-emerald-400 bg-emerald-50/40 px-2 py-1.5 text-xs font-mono font-bold text-slate-900"
          />
        </div>

        <div>
          <label className="block text-[10px] font-bold text-emerald-800 mb-0.5">
            Nº Cot. 2
          </label>
          <input
            type="text"
            value={quote2Code}
            onChange={(e) => setQuote2Code(e.target.value)}
            placeholder="15BEAFB7E5"
            className="w-full rounded-lg border border-emerald-400 bg-emerald-50/40 px-2 py-1.5 text-xs font-mono uppercase text-slate-900"
          />
        </div>

        <div>
          <label
            className="block text-[10px] font-bold text-sky-900 mb-0.5"
            title={`Ref. +5%: R$ ${formatCurrencyValuePtBr(calc.freightWithMarginAmount)}`}
          >
            Informar Cliente (R$)
          </label>
          <input
            type="text"
            inputMode="decimal"
            value={
              informedOverride !== ""
                ? informedOverride
                : calc.suggestedInformedAmount > 0
                ? formatCurrencyValuePtBr(calc.suggestedInformedAmount)
                : ""
            }
            onChange={(e) => setInformedOverride(e.target.value)}
            placeholder="209,00"
            className="w-full rounded-lg border-2 border-sky-500 bg-white px-2 py-1.5 text-xs font-mono font-extrabold text-sky-950"
          />
          {calc.freightWithMarginAmount > 0 && (
            <span className="block text-[9px] text-sky-700 font-semibold mt-0.5">
              +5%: R$ {formatCurrencyValuePtBr(calc.freightWithMarginAmount)}
            </span>
          )}
        </div>
      </div>

      {/* Feedback de salvamento / API + Ações */}
      {saveMessage && (
        <div
          className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold border ${
            saveMessage.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-900"
              : saveMessage.type === "info"
              ? "bg-sky-50 border-sky-200 text-sky-950"
              : "bg-rose-50 border-rose-200 text-rose-900"
          }`}
        >
          {saveMessage.text}
        </div>
      )}

      <div className="flex flex-wrap items-center justify-end gap-2">
        <button
          type="button"
          onClick={() => onApplyAnswerText(buildAnswer())}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-sky-300 bg-white hover:bg-sky-50 text-sky-900 text-xs font-bold"
        >
          <CheckCircle2 className="w-3.5 h-3.5" />
          <span>Só Montar Resposta</span>
        </button>

        <button
          type="button"
          disabled={savingQuote}
          onClick={handleSaveToSheet}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-emerald-300 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 text-xs font-bold disabled:opacity-50"
        >
          {savingQuote ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Save className="w-3.5 h-3.5" />
          )}
          <span>Salvar na Planilha</span>
        </button>

        <button
          type="button"
          disabled={savingQuote}
          onClick={handleGenerateAndSave}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-sky-700 hover:bg-sky-800 text-white text-xs font-bold shadow-2xs disabled:opacity-50"
        >
          {savingQuote ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <FileSpreadsheet className="w-3.5 h-3.5" />
          )}
          <span>Montar Resposta + Salvar na Planilha</span>
        </button>
      </div>
    </div>
  );
}
