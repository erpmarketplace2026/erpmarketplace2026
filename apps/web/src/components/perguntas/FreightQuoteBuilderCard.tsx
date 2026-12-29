"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  CheckCircle2,
  Copy,
  FileSpreadsheet,
  Loader2,
  MapPin,
  Save,
  Sparkles,
  Truck,
} from "lucide-react";
import {
  buildFreightAnswerText,
  calculateTwoStepFreightQuote,
  CARRIER_PRESETS,
  extractDefaultQuoteProductLabel,
  formatCep,
  formatCurrencyValuePtBr,
  formatFreightProductPhrase,
  formatModuleQuantityParts,
  formatStateUfFull,
  normalizeModuleQuantity,
  parsePtBrMoney,
  type CepAddressInfo,
} from "@/lib/perguntas/cep-and-freight";
import {
  apiLookupCep,
  apiSaveFreightQuote,
} from "@/lib/perguntas/perguntas-client";

export interface FreightQuoteDraftSnapshot {
  quantity: number;
  productLabel: string;
  cep: string;
  uf: string | null;
  city: string | null;
  freightPriceRs: number;
  deliveryBusinessDays: string;
  quoteCode: string | null;
}

interface FreightQuoteBuilderCardProps {
  channel?: "mercadolivre" | "shopee" | "manual";
  initialCep?: string | null;
  initialQuantity?: number | null;
  buyerName?: string | null;
  buyerFirstName?: string | null;
  defaultProductLabel?: string;
  listingPriceRs?: number | null;
  listingItemId?: string | null;
  questionId?: number | null;
  erpWeightGrams?: number | null;
  erpDimensionsLabel?: string | null;
  onApplyAnswerText: (generatedText: string) => void;
  onDraftChange?: (draft: FreightQuoteDraftSnapshot) => void;
  onQuoteSaved?: () => void;
}

export function FreightQuoteBuilderCard({
  channel = "mercadolivre",
  initialCep,
  initialQuantity,
  buyerName,
  buyerFirstName,
  defaultProductLabel = "",
  listingPriceRs,
  listingItemId,
  questionId,
  erpWeightGrams,
  erpDimensionsLabel,
  onApplyAnswerText,
  onDraftChange,
  onQuoteSaved,
}: FreightQuoteBuilderCardProps) {
  const [carrierName, setCarrierName] = useState<string>(CARRIER_PRESETS[0]);
  const [cepInput, setCepInput] = useState<string>(initialCep ? formatCep(initialCep) : "");
  const [address, setAddress] = useState<CepAddressInfo | null>(null);
  const [lookingUpCep, setLookingUpCep] = useState<boolean>(false);
  const [cepError, setCepError] = useState<string | null>(null);

  const [quantityInput, setQuantityInput] = useState<string>(
    String(normalizeModuleQuantity(initialQuantity))
  );
  const [productLabel, setProductLabel] = useState<string>(
    extractDefaultQuoteProductLabel(defaultProductLabel)
  );
  const [productInvoiceInput, setProductInvoiceInput] = useState<string>(
    listingPriceRs != null && listingPriceRs > 0
      ? formatCurrencyValuePtBr(listingPriceRs)
      : ""
  );

  // Etapa 1 — Somente produtos (cot. 1)
  const [freightQuote1Input, setFreightQuote1Input] = useState<string>("");
  const [deliveryDays, setDeliveryDays] = useState<string>("07");
  const [quote1Code, setQuote1Code] = useState<string>("");

  // Etapa 2 — NF cheia (cot. 2)
  const [freightQuote2Input, setFreightQuote2Input] = useState<string>("");
  const [quote2Code, setQuote2Code] = useState<string>("");

  // Frete informado ao cliente (override opcional; se vazio usa cálculo automático +5% arredondado)
  const [informedOverride, setInformedOverride] = useState<string>("");

  const [savingQuote, setSavingQuote] = useState<boolean>(false);
  const [saveMessage, setSaveMessage] = useState<{
    type: "success" | "error";
    text: string;
  } | null>(null);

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

  useEffect(() => {
    const formatted = initialCep ? formatCep(initialCep) : "";
    setCepInput(formatted);
    setQuantityInput(String(normalizeModuleQuantity(initialQuantity)));
    setProductLabel(extractDefaultQuoteProductLabel(defaultProductLabel));
    setProductInvoiceInput(
      listingPriceRs != null && listingPriceRs > 0
        ? formatCurrencyValuePtBr(listingPriceRs)
        : ""
    );
    setFreightQuote1Input("");
    setQuote1Code("");
    setFreightQuote2Input("");
    setQuote2Code("");
    setInformedOverride("");
    setSaveMessage(null);
    setAddress(null);
    setCepError(null);

    if (initialCep && initialCep.replace(/\D/g, "").length === 8) {
      void lookupCep(initialCep);
    }
  }, [initialCep, initialQuantity, defaultProductLabel, listingPriceRs, questionId]);

  const calc = useMemo(
    () =>
      calculateTwoStepFreightQuote({
        productInvoiceValue: parsePtBrMoney(productInvoiceInput),
        freightQuote1Amount: parsePtBrMoney(freightQuote1Input),
        freightQuote2Amount: parsePtBrMoney(freightQuote2Input),
        marginPct: 5,
      }),
    [productInvoiceInput, freightQuote1Input, freightQuote2Input]
  );

  const effectiveInformedAmount = useMemo(() => {
    const manual = parsePtBrMoney(informedOverride);
    return informedOverride.trim() !== "" && manual > 0
      ? manual
      : calc.suggestedInformedAmount;
  }, [informedOverride, calc.suggestedInformedAmount]);

  const activeQuoteCode = (quote2Code.trim() || quote1Code.trim() || "").toUpperCase();
  const quantityParts = useMemo(
    () => formatModuleQuantityParts(quantityInput),
    [quantityInput]
  );

  useEffect(() => {
    onDraftChange?.({
      quantity: quantityParts.quantity,
      productLabel: productLabel.trim() || extractDefaultQuoteProductLabel(defaultProductLabel),
      cep: cepInput,
      uf: address?.uf ?? null,
      city: address?.city ?? null,
      freightPriceRs: effectiveInformedAmount,
      deliveryBusinessDays: deliveryDays || "07",
      quoteCode: activeQuoteCode || null,
    });
  }, [
    onDraftChange,
    quantityParts.quantity,
    productLabel,
    defaultProductLabel,
    cepInput,
    address?.uf,
    address?.city,
    effectiveInformedAmount,
    deliveryDays,
    activeQuoteCode,
  ]);

  const buildAnswer = () => {
    return buildFreightAnswerText({
      buyerFirstName,
      quantity: quantityParts.quantity,
      productLabel: productLabel || extractDefaultQuoteProductLabel(defaultProductLabel) || "este produto",
      cep: cepInput,
      uf: address?.uf ?? null,
      city: address?.city ?? null,
      freightPriceRs: effectiveInformedAmount,
      deliveryBusinessDays: deliveryDays || "07",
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
      const daysNum = Number(String(deliveryDays || "").replace(/\D/g, ""));
      const res = await apiSaveFreightQuote({
        channel,
        carrierName: carrierName || "Translovato",
        customerName: buyerName || buyerFirstName || null,
        kitLabel: formatFreightProductPhrase(
          quantityParts.quantity,
          productLabel.trim() || extractDefaultQuoteProductLabel(defaultProductLabel) || "Produto"
        ),
        cep: cleanCep,
        city: address?.city ?? null,
        stateUf: address?.uf ? formatStateUfFull(address.uf) : null,
        listingItemId: listingItemId ?? null,
        questionId: questionId ?? null,
        productInvoiceValue: calc.productInvoiceValue,
        freightQuote1Amount: calc.freightQuote1Amount,
        deliveryBusinessDays: Number.isFinite(daysNum) && daysNum > 0 ? daysNum : null,
        quote1Code: quote1Code.trim() || null,
        freightQuote2Amount: calc.freightQuote2Amount,
        quote2Code: quote2Code.trim() || null,
        marginPct: 5,
        freightInformedAmount: effectiveInformedAmount,
      });
      setSaveMessage({ type: "success", text: res.message });
      onQuoteSaved?.();
      return true;
    } catch (err) {
      setSaveMessage({
        type: "error",
        text: err instanceof Error ? err.message : "Erro ao salvar cotação na planilha.",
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

  const handleCopyFullInvoice = async () => {
    if (calc.fullInvoiceValue <= 0) return;
    try {
      await navigator.clipboard.writeText(formatCurrencyValuePtBr(calc.fullInvoiceValue));
    } catch {
      // silencioso
    }
  };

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
        </div>

        <button
          type="button"
          disabled
          title="Arquitetura CarrierQuoteProvider pronta para plugar a API da Translovato assim que as credenciais forem liberadas"
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-300 bg-white/80 text-slate-500 text-[10px] font-bold cursor-not-allowed"
        >
          <Sparkles className="w-3 h-3 text-amber-500" />
          <span>Cotar Automático na Translovato (Em breve)</span>
        </button>
      </div>

      {(erpWeightGrams || erpDimensionsLabel) && (
        <div className="text-[11px] text-slate-600 flex flex-wrap items-center gap-3 bg-white/80 border border-sky-100 rounded-lg px-2.5 py-1.5">
          <span>
            <strong>Dados ERP p/ Transportadora:</strong>
          </span>
          {erpDimensionsLabel && <span>Medidas: {erpDimensionsLabel}</span>}
          {erpWeightGrams != null && erpWeightGrams > 0 && (
            <span>Peso: {(erpWeightGrams / 1000).toFixed(2).replace(".", ",")} kg</span>
          )}
        </div>
      )}

      {/* Linha 1: Transportadora, CEP, Qtd, Kit/Produto, Valor do Anúncio */}
      <div className="grid grid-cols-2 sm:grid-cols-12 gap-2.5">
        <div className="col-span-2 sm:col-span-3">
          <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
            Transportadora
          </label>
          <select
            value={carrierName}
            onChange={(e) => setCarrierName(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-900"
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
              placeholder="48289-000"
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
            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono font-bold text-center text-slate-900"
          />
        </div>

        <div className="col-span-2 sm:col-span-3">
          <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
            Produto / Potência na Resposta
          </label>
          <input
            type="text"
            value={productLabel}
            onChange={(e) => setProductLabel(e.target.value)}
            placeholder="Ex: 600W"
            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
          />
        </div>

        <div className="col-span-2 sm:col-span-2">
          <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
            Valor Anúncio (R$)
          </label>
          <input
            type="text"
            inputMode="decimal"
            value={productInvoiceInput}
            onChange={(e) => setProductInvoiceInput(e.target.value)}
            placeholder="856,99"
            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-mono font-bold text-slate-900"
          />
        </div>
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
          <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
            Prazo (d.ú.)
          </label>
          <input
            type="text"
            inputMode="numeric"
            value={deliveryDays}
            onChange={(e) => setDeliveryDays(e.target.value)}
            placeholder="13"
            className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-mono font-bold text-center text-slate-900"
          />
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
              NF Cheia (Auto)
            </span>
            {calc.fullInvoiceValue > 0 && (
              <button
                type="button"
                onClick={handleCopyFullInvoice}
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

      {/* Feedback de salvamento + Ações */}
      {saveMessage && (
        <div
          className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold border ${
            saveMessage.type === "success"
              ? "bg-emerald-50 border-emerald-200 text-emerald-900"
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
