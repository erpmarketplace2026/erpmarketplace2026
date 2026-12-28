"use client";

import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  Box,
  Calculator,
  ImagePlus,
  Layers,
  Loader2,
  Package,
  Plus,
  Save,
  Star,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import type {
  ErpCostCategory,
  ErpDimensionUnit,
  ErpPpfRoll,
  ErpPricingProfileSummary,
  ErpProductPhoto,
  ErpProductStatus,
  ErpProductType,
  ErpProductWithSummary,
  ErpSupplier,
} from "@/types/erp-products";
import { round2 } from "@/lib/erp/ppf-calculator";
import { SupplierFormModal } from "./SupplierFormModal";

interface ProductFormModalProps {
  open: boolean;
  product?: ErpProductWithSummary | null;
  defaultType?: ErpProductType;
  rolls?: ErpPpfRoll[];
  suppliers?: ErpSupplier[];
  pricingProfiles?: ErpPricingProfileSummary[];
  allProducts: ErpProductWithSummary[];
  onClose: () => void;
  onSaved: () => void;
  onSupplierCreated?: (supplier: ErpSupplier) => void;
}

type ModalTab = "geral" | "fotos" | "dimensoes" | "kit" | "estoque_preco";

function formatBRL(v: number) {
  return v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

function toDateInputValue(iso: string | null | undefined): string {
  if (!iso) return new Date().toISOString().slice(0, 10);
  const match = String(iso).match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : new Date().toISOString().slice(0, 10);
}

const DEFAULT_CATEGORY_SUGGESTIONS = [
  "Automação",
  "Segurança Eletrônica",
  "Controle de Acesso",
  "Energia Solar",
  "Centrais de Comando",
  "Sensores & Botões",
  "Acessórios",
  "Geral",
];

export function ProductFormModal({
  open,
  product,
  defaultType = "simple",
  suppliers = [],
  pricingProfiles = [],
  allProducts,
  onClose,
  onSaved,
  onSupplierCreated,
}: ProductFormModalProps) {
  const [activeTab, setActiveTab] = useState<ModalTab>("geral");
  const [productType, setProductType] = useState<ErpProductType>(
    defaultType === "kit" ? "kit" : "simple"
  );
  const [protheusCode, setProtheusCode] = useState("");
  const [code, setCode] = useState("");
  const [sku, setSku] = useState("");
  const [ean, setEan] = useState("");
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [category, setCategory] = useState("");
  const [brand, setBrand] = useState("");
  const [supplier, setSupplier] = useState("");
  const [supplierId, setSupplierId] = useState("");
  const [quickSupplierOpen, setQuickSupplierOpen] = useState(false);
  const [ncm, setNcm] = useState("");
  const [unit, setUnit] = useState("UN");
  const [status, setStatus] = useState<ErpProductStatus>("active");
  const [costCategory, setCostCategory] = useState<ErpCostCategory>("material");

  const [ipiPct, setIpiPct] = useState("0");
  const [defaultProfileId, setDefaultProfileId] = useState("");
  const [costVerifiedAt, setCostVerifiedAt] = useState(() =>
    new Date().toISOString().slice(0, 10)
  );

  const [photos, setPhotos] = useState<ErpProductPhoto[]>([]);
  const [photoUrlInput, setPhotoUrlInput] = useState("");
  const [uploadingPhoto, setUploadingPhoto] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [dimensionUnit, setDimensionUnit] = useState<ErpDimensionUnit>("cm");
  const [width, setWidth] = useState("");
  const [height, setHeight] = useState("");
  const [depth, setDepth] = useState("");
  const [weightGrams, setWeightGrams] = useState("0");

  const [manualCost, setManualCost] = useState("0");
  const [extraCost, setExtraCost] = useState("0");
  const [suggestedPrice, setSuggestedPrice] = useState("0");
  const [minPrice, setMinPrice] = useState("0");
  const [stockQuantity, setStockQuantity] = useState("0");
  const [minStockQuantity, setMinStockQuantity] = useState("0");
  const [storageLocation, setStorageLocation] = useState("");
  const [notes, setNotes] = useState("");

  const [kitItems, setKitItems] = useState<
    Array<{ component_product_id: string; quantity: number; notes?: string }>
  >([]);
  const [selectedComponentToAdd, setSelectedComponentToAdd] = useState("");

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const categorySuggestions = useMemo(() => {
    const set = new Set<string>(DEFAULT_CATEGORY_SUGGESTIONS);
    for (const p of allProducts) {
      if (p.category && p.category.trim()) {
        set.add(p.category.trim());
      }
    }
    return Array.from(set).sort((a, b) => a.localeCompare(b, "pt-BR"));
  }, [allProducts]);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setActiveTab("geral");
    setPhotoUrlInput("");
    setSelectedComponentToAdd("");

    if (product) {
      setProductType(product.product_type === "kit" ? "kit" : "simple");
      setProtheusCode(product.protheus_code || "");
      setCode(product.code);
      setSku(product.sku);
      setEan(product.ean || "");
      setName(product.name);
      setDescription(product.description || "");
      setCategory(product.category || "");
      setBrand(product.brand || "");
      setSupplier(product.supplier || "");
      setSupplierId(product.supplier_id || "");
      setNcm(product.ncm || "");
      setUnit(product.unit || "UN");
      setStatus(product.status);
      setCostCategory(product.cost_category || "material");
      setIpiPct(
        product.pricing_ipi_pct !== null && product.pricing_ipi_pct !== undefined
          ? String(product.pricing_ipi_pct)
          : "0"
      );
      setDefaultProfileId(product.pricing_profile_id || "");
      setCostVerifiedAt(toDateInputValue(product.pricing_cost_verified_at));
      setPhotos(
        product.photos && product.photos.length > 0
          ? product.photos
          : product.thumbnail_url
          ? [{ url: product.thumbnail_url, is_primary: true }]
          : []
      );
      setDimensionUnit(product.dimension_unit || "cm");
      setWidth(product.width !== null && product.width !== undefined ? String(product.width) : "");
      setHeight(product.height !== null && product.height !== undefined ? String(product.height) : "");
      setDepth(product.depth !== null && product.depth !== undefined ? String(product.depth) : "");
      setWeightGrams(String(product.weight_grams ?? 0));
      setManualCost(String(product.manual_cost ?? product.computed_total_cost ?? 0));
      setExtraCost(String(product.extra_cost ?? 0));
      setSuggestedPrice(String(product.suggested_price ?? 0));
      setMinPrice(String(product.min_price ?? 0));
      setStockQuantity(String(product.stock_quantity ?? 0));
      setMinStockQuantity(String(product.min_stock_quantity ?? 0));
      setStorageLocation(product.storage_location || "");
      setNotes(product.notes || "");
      setKitItems(
        (product.kit_items ?? []).map((ki) => ({
          component_product_id: ki.component_product_id,
          quantity: ki.quantity,
          notes: ki.notes || "",
        }))
      );
    } else {
      const rand = Math.floor(1000 + Math.random() * 9000);
      const isKit = defaultType === "kit";
      setProductType(isKit ? "kit" : "simple");
      setProtheusCode("");
      setCode(isKit ? `KIT-${rand}` : "");
      setSku(isKit ? `KIT-${rand}` : "");
      setEan("");
      setName("");
      setDescription("");
      setCategory("");
      setBrand("");
      setSupplier("");
      setSupplierId("");
      setNcm("");
      setUnit(isKit ? "KIT" : "UN");
      setStatus("active");
      setCostCategory("material");
      setIpiPct("0");
      setDefaultProfileId("");
      setCostVerifiedAt(new Date().toISOString().slice(0, 10));
      setPhotos([]);
      setDimensionUnit("cm");
      setWidth("");
      setHeight("");
      setDepth("");
      setWeightGrams("0");
      setManualCost("0");
      setExtraCost("0");
      setSuggestedPrice("0");
      setMinPrice("0");
      setStockQuantity("0");
      setMinStockQuantity("0");
      setStorageLocation("");
      setNotes("");
      setKitItems([]);
    }
  }, [open, product, defaultType]);

  const availableComponents = useMemo(
    () =>
      allProducts.filter(
        (p) =>
          p.id !== product?.id &&
          p.product_type !== "kit" &&
          !kitItems.some((k) => k.component_product_id === p.id)
      ),
    [allProducts, product?.id, kitItems]
  );

  const componentById = useMemo(
    () => new Map(allProducts.map((p) => [p.id, p])),
    [allProducts]
  );

  const liveKitSummary = useMemo(() => {
    let cost = 0;
    let weight = 0;
    for (const item of kitItems) {
      const comp = componentById.get(item.component_product_id);
      if (!comp) continue;
      cost += comp.computed_total_cost * item.quantity;
      weight += comp.computed_total_weight_grams * item.quantity;
    }
    return {
      cost: round2(cost + (Number(extraCost) || 0)),
      componentsCost: round2(cost),
      weight: round2(weight),
    };
  }, [kitItems, componentById, extraCost]);

  const computedTotalCost = useMemo(() => {
    if (productType === "kit") return liveKitSummary.cost;
    return round2(
      (Number(String(manualCost).replace(",", ".")) || 0) +
        (Number(String(extraCost).replace(",", ".")) || 0)
    );
  }, [productType, liveKitSummary.cost, manualCost, extraCost]);

  if (!open) return null;

  async function handleFileUpload(files: FileList | null) {
    if (!files || files.length === 0) return;
    setUploadingPhoto(true);
    setError(null);
    try {
      const uploaded: ErpProductPhoto[] = [];
      for (const file of Array.from(files)) {
        const fd = new FormData();
        fd.append("file", file);
        const res = await fetch("/api/erp/products/upload-photo", {
          method: "POST",
          body: fd,
        });
        const data = await res.json();
        if (!res.ok || !data.success) {
          throw new Error(data.error || "Erro ao enviar foto.");
        }
        uploaded.push({
          url: data.photo.url,
          path: data.photo.path,
          alt: data.photo.alt,
          is_primary: photos.length === 0 && uploaded.length === 0,
        });
      }
      setPhotos((prev) => [...prev, ...uploaded]);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao enviar imagem.");
    } finally {
      setUploadingPhoto(false);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  }

  function handleAddPhotoUrl() {
    const clean = photoUrlInput.trim();
    if (!clean) return;
    setPhotos((prev) => [
      ...prev,
      { url: clean, is_primary: prev.length === 0 },
    ]);
    setPhotoUrlInput("");
  }

  function handleSetPrimaryPhoto(index: number) {
    setPhotos((prev) => prev.map((p, i) => ({ ...p, is_primary: i === index })));
  }

  function handleRemovePhoto(index: number) {
    setPhotos((prev) => {
      const next = prev.filter((_, i) => i !== index);
      if (next.length > 0 && !next.some((p) => p.is_primary)) {
        next[0] = { ...next[0], is_primary: true };
      }
      return next;
    });
  }

  function handleAddKitComponent() {
    if (!selectedComponentToAdd) return;
    setKitItems((prev) => [
      ...prev,
      { component_product_id: selectedComponentToAdd, quantity: 1 },
    ]);
    setSelectedComponentToAdd("");
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setError(null);

    try {
      const effectiveCode = (code.trim() || protheusCode.trim()).toUpperCase();
      const effectiveSku = (sku.trim() || protheusCode.trim() || effectiveCode).toUpperCase();

      const res = await fetch("/api/erp/products", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          id: product?.id,
          product_type: productType,
          code: effectiveCode,
          sku: effectiveSku,
          ean: ean || null,
          name,
          description: description || null,
          category: category || null,
          brand: brand || null,
          supplier: supplier || null,
          supplier_id: supplierId || null,
          ncm: ncm || null,
          unit,
          status,
          cost_category: costCategory,
          photos,
          thumbnail_url: photos.find((p) => p.is_primary)?.url || photos[0]?.url || null,
          dimension_unit: dimensionUnit,
          width: width !== "" ? Number(width) : null,
          height: height !== "" ? Number(height) : null,
          depth: depth !== "" ? Number(depth) : null,
          weight_grams: Number(weightGrams) || 0,
          uses_ppf_roll: false,
          ppf_roll_id: null,
          manual_cost: Number(String(manualCost).replace(",", ".")) || 0,
          extra_cost: Number(String(extraCost).replace(",", ".")) || 0,
          suggested_price: Number(String(suggestedPrice).replace(",", ".")) || 0,
          min_price: Number(String(minPrice).replace(",", ".")) || 0,
          stock_quantity: Number(stockQuantity) || 0,
          min_stock_quantity: Number(minStockQuantity) || 0,
          storage_location: storageLocation || null,
          notes: notes || null,
          kit_items: productType === "kit" ? kitItems : undefined,
          protheus_code: protheusCode.trim() || null,
          ipi_pct_points: Number(String(ipiPct).replace(",", ".")) || 0,
          default_profile_id: defaultProfileId || null,
          cost_verified_at: costVerifiedAt || null,
        }),
      });

      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Erro ao salvar produto.");
      }
      onSaved();
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao salvar produto.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-xs p-3 sm:p-5">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-4xl max-h-[94vh] flex flex-col overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50/80">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-sky-600 text-white flex items-center justify-center shadow-sm">
              {productType === "kit" ? (
                <Package className="w-5 h-5" />
              ) : (
                <Box className="w-5 h-5" />
              )}
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">
                {product ? `Editar: ${product.name}` : "Novo Cadastro de Produto / Kit ERP"}
              </h2>
              <p className="text-xs text-slate-500">
                Cadastro mestre ERP • Custo consolidado atual:{" "}
                <strong className="text-emerald-700">{formatBRL(computedTotalCost)}</strong>
                {Number(String(ipiPct).replace(",", ".")) > 0 && (
                  <>
                    {" "}• IPI:{" "}
                    <strong className="text-slate-700">
                      {Number(String(ipiPct).replace(",", ".")).toFixed(2).replace(".", ",")}%
                    </strong>
                  </>
                )}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200/70"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Sub-tabs */}
        <div className="px-6 pt-3 border-b border-slate-200 flex items-center gap-1 overflow-x-auto bg-white shrink-0">
          {(
            [
              { id: "geral", label: "1. Dados Gerais & Precificação" },
              { id: "fotos", label: `2. Fotos (${photos.length})` },
              ...(productType !== "kit"
                ? [{ id: "dimensoes", label: "3. Dimensões & Peso" }]
                : [{ id: "kit", label: `3. Composição do Kit (${kitItems.length})` }]),
              { id: "estoque_preco", label: "4. Estoque & Preço" },
            ] as Array<{ id: ModalTab; label: string }>
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setActiveTab(t.id)}
              className={`px-3.5 py-2 text-xs font-semibold border-b-2 transition-colors whitespace-nowrap ${
                activeTab === t.id
                  ? "border-sky-600 text-sky-700"
                  : "border-transparent text-slate-500 hover:text-slate-800"
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <form onSubmit={handleSubmit} className="flex-1 overflow-y-auto p-6 space-y-5">
          {error && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-700 text-xs font-medium">
              {error}
            </div>
          )}

          {/* TAB 1: DADOS GERAIS */}
          {activeTab === "geral" && (
            <div className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1.5">
                  Tipo de Cadastro
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
                  {(
                    [
                      {
                        id: "simple",
                        title: "Produto",
                        desc: "Produto individual com Código Protheus, categoria editável, custo, IPI e perfil de precificação",
                      },
                      {
                        id: "kit",
                        title: "Kit / Composto (BOM)",
                        desc: "Combina 2 ou mais produtos cadastrados somando custo e IPI automaticamente",
                      },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => {
                        setProductType(opt.id);
                        if (opt.id === "kit") {
                          setUnit("KIT");
                        } else if (unit === "KIT") {
                          setUnit("UN");
                        }
                      }}
                      className={`p-3 rounded-xl border text-left transition-all ${
                        productType === opt.id
                          ? "border-sky-500 bg-sky-50/70 ring-1 ring-sky-400"
                          : "border-slate-200 hover:bg-slate-50"
                      }`}
                    >
                      <span className="text-xs font-bold text-slate-900 block">{opt.title}</span>
                      <span className="text-[11px] text-slate-500 leading-tight block mt-0.5">
                        {opt.desc}
                      </span>
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3.5">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Código Protheus
                  </label>
                  <input
                    type="text"
                    value={protheusCode}
                    onChange={(e) => {
                      const val = e.target.value;
                      setProtheusCode(val);
                      if (!product) {
                        if (!code || code === protheusCode) setCode(val);
                        if (!sku || sku === protheusCode) setSku(val);
                      }
                    }}
                    placeholder="Ex: 000138000000810"
                    className="w-full px-3 py-2 text-sm border border-sky-300 bg-sky-50/30 rounded-lg font-mono uppercase focus:outline-none focus:ring-2 focus:ring-sky-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Código Interno *
                  </label>
                  <input
                    type="text"
                    required
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    placeholder="Ex: 000138000000810"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono uppercase focus:outline-none focus:ring-2 focus:ring-sky-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">SKU *</label>
                  <input
                    type="text"
                    required
                    value={sku}
                    onChange={(e) => setSku(e.target.value)}
                    placeholder="Ex: 17520"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono uppercase focus:outline-none focus:ring-2 focus:ring-sky-500"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    EAN / GTIN
                  </label>
                  <input
                    type="text"
                    value={ean}
                    onChange={(e) => setEan(e.target.value)}
                    placeholder="7891234567890"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono focus:outline-none focus:ring-2 focus:ring-sky-500"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Nome do Produto / Kit *
                </label>
                <input
                  type="text"
                  required
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder="Ex: CENTRAL DE COMANDO WKX90 433MHZ - REED SWITCH - 17520"
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500"
                />
              </div>

              {/* Bloco de Custos, IPI, Família de Precificação e Data Conferida (espelho da planilha Protheus) */}
              <div className="p-4 rounded-xl bg-emerald-50/60 border border-emerald-200 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-emerald-950">
                    Custo, IPI, Perfil de Precificação e Data Conferida
                  </span>
                  <span className="text-[10px] font-semibold text-emerald-800">
                    Sincronizado automaticamente com a aba Precificação &amp; Margem
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Custo Unitário (R$)
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      disabled={productType === "kit"}
                      value={productType === "kit" ? liveKitSummary.cost.toFixed(2) : manualCost}
                      onChange={(e) => setManualCost(e.target.value)}
                      placeholder="Ex: 131,58"
                      className="w-full px-3 py-2 text-sm font-mono font-bold border border-emerald-300 bg-white rounded-lg disabled:bg-slate-100"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      IPI (%)
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={ipiPct}
                      onChange={(e) => setIpiPct(e.target.value)}
                      placeholder="Ex: 0,00"
                      className="w-full px-3 py-2 text-sm font-mono font-bold border border-emerald-300 bg-white rounded-lg"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Categoria / Perfil de Precificação
                    </label>
                    <select
                      value={defaultProfileId}
                      onChange={(e) => setDefaultProfileId(e.target.value)}
                      className="w-full px-2.5 py-2 text-xs font-semibold border border-emerald-300 bg-white rounded-lg"
                    >
                      <option value="">Selecionar perfil fiscal...</option>
                      {pricingProfiles
                        .filter((pr) => pr.is_active || pr.id === defaultProfileId)
                        .map((pr) => (
                          <option key={pr.id} value={pr.id}>
                            {pr.name}
                          </option>
                        ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-[11px] font-bold text-slate-700 mb-1">
                      Data Conferida
                    </label>
                    <input
                      type="date"
                      value={costVerifiedAt}
                      onChange={(e) => setCostVerifiedAt(e.target.value)}
                      className="w-full px-2.5 py-2 text-xs font-mono font-semibold border border-emerald-300 bg-white rounded-lg"
                    />
                  </div>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">
                  Descrição Completa
                </label>
                <textarea
                  rows={2}
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Detalhes técnicos, aplicação, especificações ou o que acompanha..."
                  className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500"
                />
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Categoria / Tipo (Editável)
                  </label>
                  <input
                    type="text"
                    list="erp-custom-categories-list"
                    value={category}
                    onChange={(e) => setCategory(e.target.value)}
                    placeholder="Digite ou escolha..."
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                  <datalist id="erp-custom-categories-list">
                    {categorySuggestions.map((cat) => (
                      <option key={cat} value={cat} />
                    ))}
                  </datalist>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Marca</label>
                  <input
                    type="text"
                    value={brand}
                    onChange={(e) => setBrand(e.target.value)}
                    placeholder="Marca"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">NCM</label>
                  <input
                    type="text"
                    value={ncm}
                    onChange={(e) => setNcm(e.target.value)}
                    placeholder="Ex: 8537.10.90"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Unidade</label>
                  <select
                    value={unit}
                    onChange={(e) => setUnit(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                  >
                    <option value="UN">UN (Unidade)</option>
                    <option value="KIT">KIT (Kit)</option>
                    <option value="PAR">PAR (Par)</option>
                    <option value="PC">PC (Peça)</option>
                    <option value="M">M (Metro)</option>
                    <option value="CX">CX (Caixa)</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Grupo de Custo (Relatórios)
                  </label>
                  <select
                    value={costCategory}
                    onChange={(e) => setCostCategory(e.target.value as ErpCostCategory)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                  >
                    <option value="material">Mercadoria / Produto Principal</option>
                    <option value="accessories">Acessórios / Componentes</option>
                    <option value="packaging">Embalagem / Caixa</option>
                    <option value="printing">Impressão / Manual / Etiqueta</option>
                    <option value="logistics">Logística / Despacho</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Fornecedor / Fabricante
                  </label>
                  <div className="flex gap-1.5">
                    <select
                      value={supplierId}
                      onChange={(e) => {
                        const nextId = e.target.value;
                        setSupplierId(nextId);
                        const found = suppliers.find((s) => s.id === nextId);
                        setSupplier(found ? found.trade_name : "");
                      }}
                      className="flex-1 min-w-0 px-2.5 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                    >
                      <option value="">Sem fornecedor vinculado</option>
                      {suppliers.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.trade_name} {s.legal_name ? `— ${s.legal_name}` : ""}
                        </option>
                      ))}
                    </select>
                    <button
                      type="button"
                      onClick={() => setQuickSupplierOpen(true)}
                      className="px-2.5 py-2 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 border border-amber-200 text-xs font-bold shrink-0"
                      title="Cadastrar novo fornecedor"
                    >
                      + Novo
                    </button>
                  </div>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Status</label>
                  <select
                    value={status}
                    onChange={(e) => setStatus(e.target.value as ErpProductStatus)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white"
                  >
                    <option value="active">Ativo</option>
                    <option value="draft">Rascunho</option>
                    <option value="inactive">Inativo</option>
                  </select>
                </div>
              </div>
            </div>
          )}

          {/* TAB 2: FOTOS */}
          {activeTab === "fotos" && (
            <div className="space-y-4">
              <div
                onClick={() => fileInputRef.current?.click()}
                className="border-2 border-dashed border-slate-300 hover:border-sky-500 rounded-2xl p-6 text-center cursor-pointer bg-slate-50/60 hover:bg-sky-50/40 transition-colors"
              >
                <input
                  ref={fileInputRef}
                  type="file"
                  accept="image/jpeg,image/png,image/webp,image/gif"
                  multiple
                  onChange={(e) => handleFileUpload(e.target.files)}
                  className="hidden"
                />
                {uploadingPhoto ? (
                  <div className="flex flex-col items-center gap-2 text-sky-600">
                    <Loader2 className="w-7 h-7 animate-spin" />
                    <span className="text-xs font-semibold">Enviando imagem para o Supabase Storage...</span>
                  </div>
                ) : (
                  <div className="flex flex-col items-center gap-1.5">
                    <Upload className="w-7 h-7 text-sky-600" />
                    <p className="text-sm font-bold text-slate-800">
                      Clique para enviar fotos do computador
                    </p>
                    <p className="text-xs text-slate-500">
                      JPG, PNG, WEBP ou GIF até 5MB por foto (múltiplas fotos suportadas)
                    </p>
                  </div>
                )}
              </div>

              <div className="flex gap-2">
                <input
                  type="url"
                  value={photoUrlInput}
                  onChange={(e) => setPhotoUrlInput(e.target.value)}
                  placeholder="Ou cole a URL direta de uma imagem (https://...)"
                  className="flex-1 px-3 py-2 text-xs border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-sky-500"
                />
                <button
                  type="button"
                  onClick={handleAddPhotoUrl}
                  className="inline-flex items-center gap-1 px-3.5 py-2 text-xs font-semibold bg-slate-800 text-white rounded-lg hover:bg-slate-900"
                >
                  <ImagePlus className="w-3.5 h-3.5" />
                  Adicionar URL
                </button>
              </div>

              {photos.length > 0 ? (
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                  {photos.map((photo, idx) => (
                    <div
                      key={`${photo.url}-${idx}`}
                      className={`relative rounded-xl border overflow-hidden group ${
                        photo.is_primary
                          ? "border-sky-500 ring-2 ring-sky-200"
                          : "border-slate-200"
                      }`}
                    >
                      <div className="aspect-square bg-slate-100 flex items-center justify-center overflow-hidden">
                        <img
                          src={photo.url}
                          alt={photo.alt || name}
                          className="w-full h-full object-cover"
                        />
                      </div>
                      <div className="p-1.5 bg-white flex items-center justify-between border-t border-slate-100">
                        <button
                          type="button"
                          onClick={() => handleSetPrimaryPhoto(idx)}
                          className={`inline-flex items-center gap-1 text-[10px] font-bold px-1.5 py-0.5 rounded ${
                            photo.is_primary
                              ? "bg-sky-100 text-sky-700"
                              : "text-slate-500 hover:bg-slate-100"
                          }`}
                        >
                          <Star className="w-3 h-3" />
                          {photo.is_primary ? "Principal" : "Definir"}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleRemovePhoto(idx)}
                          className="p-1 text-slate-400 hover:text-rose-600 rounded"
                          title="Remover foto"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <p className="text-center text-xs text-slate-400 py-4">
                  Nenhuma foto adicionada ainda.
                </p>
              )}
            </div>
          )}

          {/* TAB 3A: DIMENSÕES E PESO */}
          {activeTab === "dimensoes" && productType !== "kit" && (
            <div className="space-y-5">
              <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Unidade Medida
                  </label>
                  <select
                    value={dimensionUnit}
                    onChange={(e) => setDimensionUnit(e.target.value as ErpDimensionUnit)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg bg-white font-semibold"
                  >
                    <option value="cm">cm (Centímetros)</option>
                    <option value="mm">mm (Milímetros)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Largura ({dimensionUnit})
                  </label>
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    value={width}
                    onChange={(e) => setWidth(e.target.value)}
                    placeholder="Ex: 15"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Altura ({dimensionUnit})
                  </label>
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    value={height}
                    onChange={(e) => setHeight(e.target.value)}
                    placeholder="Ex: 10"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Comprimento ({dimensionUnit})
                  </label>
                  <input
                    type="number"
                    step="0.1"
                    min="0"
                    value={depth}
                    onChange={(e) => setDepth(e.target.value)}
                    placeholder="Opcional"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Peso (gramas)
                  </label>
                  <input
                    type="number"
                    step="1"
                    min="0"
                    value={weightGrams}
                    onChange={(e) => setWeightGrams(e.target.value)}
                    placeholder="Ex: 250"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
              </div>
            </div>
          )}

          {/* TAB 3B: COMPOSIÇÃO DO KIT (BOM) */}
          {activeTab === "kit" && productType === "kit" && (
            <div className="space-y-4">
              <div className="grid grid-cols-3 gap-3 p-3.5 rounded-xl bg-sky-50/70 border border-sky-200">
                <div>
                  <span className="text-[10px] font-bold uppercase text-sky-800">
                    Custo Total do Kit
                  </span>
                  <p className="text-base font-extrabold text-emerald-700">
                    {formatBRL(liveKitSummary.cost)}
                  </p>
                </div>
                <div>
                  <span className="text-[10px] font-bold uppercase text-sky-800">
                    Componentes no Kit
                  </span>
                  <p className="text-base font-extrabold text-slate-900">
                    {kitItems.length} item(ns)
                  </p>
                </div>
                <div>
                  <span className="text-[10px] font-bold uppercase text-sky-800">
                    Peso Total Estimado
                  </span>
                  <p className="text-base font-extrabold text-slate-900">
                    {liveKitSummary.weight} g
                  </p>
                </div>
              </div>

              <div className="flex gap-2">
                <select
                  value={selectedComponentToAdd}
                  onChange={(e) => setSelectedComponentToAdd(e.target.value)}
                  className="flex-1 px-3 py-2 text-xs border border-slate-200 rounded-lg bg-white"
                >
                  <option value="">Selecione um produto cadastrado para adicionar ao kit...</option>
                  {availableComponents.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.protheus_code ? `[${p.protheus_code}] ` : `[${p.sku}] `}
                      {p.name} ({formatBRL(p.computed_total_cost)})
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  onClick={handleAddKitComponent}
                  disabled={!selectedComponentToAdd}
                  className="inline-flex items-center gap-1 px-3.5 py-2 text-xs font-semibold bg-slate-900 text-white rounded-lg hover:bg-sky-700 disabled:opacity-40"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Adicionar Item
                </button>
              </div>

              {kitItems.length > 0 ? (
                <div className="border border-slate-200 rounded-xl divide-y divide-slate-100 overflow-hidden">
                  {kitItems.map((item, idx) => {
                    const comp = componentById.get(item.component_product_id);
                    if (!comp) return null;
                    return (
                      <div
                        key={item.component_product_id}
                        className="px-4 py-2.5 flex items-center justify-between gap-3 bg-white text-xs"
                      >
                        <div className="min-w-0 flex-1">
                          <p className="font-semibold text-slate-800 truncate">{comp.name}</p>
                          <p className="text-[11px] text-slate-500">
                            {comp.protheus_code ? (
                              <>
                                Protheus: <span className="font-mono">{comp.protheus_code}</span> •{" "}
                              </>
                            ) : (
                              <>
                                SKU: <span className="font-mono">{comp.sku}</span> •{" "}
                              </>
                            )}
                            Unitário: {formatBRL(comp.computed_total_cost)}
                          </p>
                        </div>
                        <div className="flex items-center gap-3 shrink-0">
                          <div className="flex items-center gap-1.5">
                            <span className="text-[11px] text-slate-500">Qtd:</span>
                            <input
                              type="number"
                              step="1"
                              min="1"
                              value={item.quantity}
                              onChange={(e) => {
                                const q = Math.max(1, Number(e.target.value) || 1);
                                setKitItems((prev) =>
                                  prev.map((x, i) => (i === idx ? { ...x, quantity: q } : x))
                                );
                              }}
                              className="w-16 px-2 py-1 text-xs border border-slate-200 rounded text-center font-semibold"
                            />
                          </div>
                          <span className="font-bold text-emerald-700 w-20 text-right">
                            {formatBRL(comp.computed_total_cost * item.quantity)}
                          </span>
                          <button
                            type="button"
                            onClick={() =>
                              setKitItems((prev) => prev.filter((_, i) => i !== idx))
                            }
                            className="p-1 text-slate-400 hover:text-rose-600"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="text-center py-8 border border-dashed border-slate-200 rounded-xl text-xs text-slate-400">
                  Adicione 2 ou mais produtos cadastrados para montar a composição deste kit.
                </div>
              )}
            </div>
          )}

          {/* TAB 4: ESTOQUE E PREÇO */}
          {activeTab === "estoque_preco" && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                {productType !== "kit" && (
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Custo Unitário (R$)
                    </label>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={manualCost}
                      onChange={(e) => setManualCost(e.target.value)}
                      className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-semibold font-mono"
                    />
                  </div>
                )}

                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Custo Adicional / Embalagem (R$)
                  </label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={extraCost}
                    onChange={(e) => setExtraCost(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg font-mono"
                  />
                </div>

                <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200">
                  <span className="text-[10px] font-bold uppercase text-emerald-700">
                    Custo Final Consolidado
                  </span>
                  <p className="text-lg font-extrabold text-emerald-800">
                    {formatBRL(computedTotalCost)}
                  </p>
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Preço Sugerido (R$)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={suggestedPrice}
                    onChange={(e) => setSuggestedPrice(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Preço Mínimo (R$)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={minPrice}
                    onChange={(e) => setMinPrice(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Estoque Atual ({unit})
                  </label>
                  <input
                    type="number"
                    step="1"
                    value={stockQuantity}
                    onChange={(e) => setStockQuantity(e.target.value)}
                    disabled={productType === "kit"}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg disabled:bg-slate-100"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Estoque Mínimo
                  </label>
                  <input
                    type="number"
                    step="1"
                    min="0"
                    value={minStockQuantity}
                    onChange={(e) => setMinStockQuantity(e.target.value)}
                    disabled={productType === "kit"}
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg disabled:bg-slate-100"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Localização no Estoque
                  </label>
                  <input
                    type="text"
                    value={storageLocation}
                    onChange={(e) => setStorageLocation(e.target.value)}
                    placeholder="Ex: Prateleira A2, Galpão 1"
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Observações Internas
                  </label>
                  <input
                    type="text"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Notas internas, fabricante, observações de embalagem..."
                    className="w-full px-3 py-2 text-sm border border-slate-200 rounded-lg"
                  />
                </div>
              </div>
            </div>
          )}

          {/* Footer actions */}
          <div className="flex items-center justify-between pt-4 border-t border-slate-100">
            <span className="text-[11px] text-slate-500">
              * Campos obrigatórios: Código, SKU e Nome
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-xs font-semibold text-slate-600 bg-slate-100 hover:bg-slate-200 rounded-lg"
              >
                Cancelar
              </button>
              <button
                type="submit"
                disabled={saving}
                className="inline-flex items-center gap-1.5 px-5 py-2 text-xs font-semibold text-white bg-sky-600 hover:bg-sky-700 rounded-lg disabled:opacity-50 shadow-xs"
              >
                {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                {product ? "Salvar Alterações" : "Cadastrar Produto / Kit"}
              </button>
            </div>
          </div>
        </form>
      </div>

      <SupplierFormModal
        open={quickSupplierOpen}
        onClose={() => setQuickSupplierOpen(false)}
        onSaved={(created) => {
          setSupplierId(created.id);
          setSupplier(created.trade_name);
          onSupplierCreated?.(created);
        }}
      />
    </div>
  );
}
