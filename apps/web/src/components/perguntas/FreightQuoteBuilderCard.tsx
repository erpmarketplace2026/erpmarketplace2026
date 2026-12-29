"use client";

import React, { useEffect, useState } from "react";
import {
  CheckCircle2,
  Loader2,
  MapPin,
  Sparkles,
  Truck,
} from "lucide-react";
import {
  buildFreightAnswerText,
  formatCep,
  type CepAddressInfo,
} from "@/lib/perguntas/cep-and-freight";
import { apiLookupCep } from "@/lib/perguntas/perguntas-client";

interface FreightQuoteBuilderCardProps {
  initialCep?: string | null;
  buyerFirstName?: string | null;
  defaultProductLabel?: string;
  erpWeightGrams?: number | null;
  erpDimensionsLabel?: string | null;
  onApplyAnswerText: (generatedText: string) => void;
}

export function FreightQuoteBuilderCard({
  initialCep,
  buyerFirstName,
  defaultProductLabel = "",
  erpWeightGrams,
  erpDimensionsLabel,
  onApplyAnswerText,
}: FreightQuoteBuilderCardProps) {
  const [cepInput, setCepInput] = useState<string>(initialCep ? formatCep(initialCep) : "");
  const [address, setAddress] = useState<CepAddressInfo | null>(null);
  const [lookingUpCep, setLookingUpCep] = useState<boolean>(false);
  const [cepError, setCepError] = useState<string | null>(null);

  const [productLabel, setProductLabel] = useState<string>(defaultProductLabel);
  const [freightPrice, setFreightPrice] = useState<string>("");
  const [deliveryDays, setDeliveryDays] = useState<string>("07");
  const [quoteCode, setQuoteCode] = useState<string>("");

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
    setProductLabel(defaultProductLabel);
    setFreightPrice("");
    setQuoteCode("");
    setAddress(null);
    setCepError(null);

    if (initialCep && initialCep.replace(/\D/g, "").length === 8) {
      void lookupCep(initialCep);
    }
  }, [initialCep, defaultProductLabel]);

  const handleGenerate = () => {
    const text = buildFreightAnswerText({
      buyerFirstName,
      productLabel: productLabel || defaultProductLabel || "este produto",
      cep: cepInput,
      uf: address?.uf ?? null,
      city: address?.city ?? null,
      freightPriceRs: freightPrice || "0,00",
      deliveryBusinessDays: deliveryDays || "07",
      quoteCode: quoteCode || null,
    });
    onApplyAnswerText(text);
  };

  return (
    <div className="rounded-xl border border-sky-200 bg-sky-50/50 p-3.5 space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <Truck className="w-4 h-4 text-sky-700" />
          <span className="text-xs font-bold text-slate-900">
            Cotação de Frete / Transportadora
          </span>
          {address && (
            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-100 border border-emerald-200 text-emerald-900 text-[10px] font-bold">
              <MapPin className="w-3 h-3" />
              {address.uf} - {address.city}
            </span>
          )}
        </div>

        <button
          type="button"
          disabled
          title="Arquitetura CarrierQuoteProvider pronta: na próxima fase conectaremos a API da sua transportadora (Rodonaves, Braspress, Jadlog, Frenet, etc.)"
          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-300 bg-white/80 text-slate-500 text-[10px] font-bold cursor-not-allowed"
        >
          <Sparkles className="w-3 h-3 text-amber-500" />
          <span>Cotar Automático na Transportadora (Em breve)</span>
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

      <div className="grid grid-cols-2 sm:grid-cols-5 gap-2.5">
        <div>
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
              placeholder="78600-086"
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

        <div className="col-span-2 sm:col-span-2">
          <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
            Produto / Qtd na Resposta
          </label>
          <input
            type="text"
            value={productLabel}
            onChange={(e) => setProductLabel(e.target.value)}
            placeholder="Ex: 04 módulos 600W"
            className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900"
          />
        </div>

        <div>
          <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
            Valor Frete (R$)
          </label>
          <input
            type="text"
            inputMode="decimal"
            value={freightPrice}
            onChange={(e) => setFreightPrice(e.target.value)}
            placeholder="401,00"
            className="w-full rounded-lg border border-emerald-300 bg-white px-2.5 py-1.5 text-xs font-mono font-bold text-slate-900"
          />
        </div>

        <div className="grid grid-cols-2 gap-1.5">
          <div>
            <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
              Prazo (d.ú.)
            </label>
            <input
              type="text"
              inputMode="numeric"
              value={deliveryDays}
              onChange={(e) => setDeliveryDays(e.target.value)}
              placeholder="07"
              className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-mono font-bold text-center text-slate-900"
            />
          </div>
          <div>
            <label className="block text-[10px] font-bold text-slate-600 mb-0.5">
              Cód. Cotação
            </label>
            <input
              type="text"
              value={quoteCode}
              onChange={(e) => setQuoteCode(e.target.value)}
              placeholder="B11A70..."
              className="w-full rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-mono uppercase text-slate-900"
            />
          </div>
        </div>
      </div>

      <div className="flex items-center justify-end">
        <button
          type="button"
          onClick={handleGenerate}
          className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-sky-700 hover:bg-sky-800 text-white text-xs font-bold shadow-2xs"
        >
          <CheckCircle2 className="w-3.5 h-3.5" />
          <span>Montar Resposta de Frete</span>
        </button>
      </div>
    </div>
  );
}
