"use client";

import React, { useRef, useState } from "react";
import { CheckCircle2, FileSpreadsheet, Loader2, Upload, X, AlertCircle } from "lucide-react";

export interface ShopeeStoreOption {
  id: string;
  seller_id: string;
  account_name: string;
}

interface ShopeeImportModalProps {
  open: boolean;
  onClose: () => void;
  shopeeAccounts: ShopeeStoreOption[];
  defaultSellerId?: string | null;
  defaultReportType?: "orders" | "listings" | "auto";
  onImported?: () => void;
}

export function ShopeeImportModal({
  open,
  onClose,
  shopeeAccounts,
  defaultSellerId,
  defaultReportType = "auto",
  onImported,
}: ShopeeImportModalProps) {
  const [selectedSellerId, setSelectedSellerId] = useState<string>(
    defaultSellerId || shopeeAccounts[0]?.seller_id || ""
  );
  const [reportType, setReportType] = useState<"orders" | "listings" | "auto">(defaultReportType);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState<boolean>(false);
  const [resultMsg, setResultMsg] = useState<{ type: "success" | "error"; text: string } | null>(
    null
  );
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  React.useEffect(() => {
    if (open) {
      setSelectedSellerId(defaultSellerId || shopeeAccounts[0]?.seller_id || "");
      setReportType(defaultReportType);
      setSelectedFile(null);
      setResultMsg(null);
    }
  }, [open, defaultSellerId, defaultReportType, shopeeAccounts]);

  if (!open) return null;

  async function handleUpload(e: React.FormEvent) {
    e.preventDefault();
    if (!selectedFile) {
      setResultMsg({ type: "error", text: "Selecione o arquivo .xlsx ou .csv exportado da Shopee." });
      return;
    }
    if (!selectedSellerId) {
      setResultMsg({ type: "error", text: "Escolha para qual loja Shopee os dados pertencem." });
      return;
    }

    setUploading(true);
    setResultMsg(null);
    try {
      const fd = new FormData();
      fd.append("file", selectedFile);
      fd.append("sellerId", selectedSellerId);
      fd.append("reportType", reportType);

      const res = await fetch("/api/shopee/import", {
        method: "POST",
        body: fd,
      });
      const json = await res.json();
      if (!res.ok || !json.success) {
        throw new Error(json.error || "Falha ao processar planilha da Shopee.");
      }

      setResultMsg({ type: "success", text: json.message });
      onImported?.();
    } catch (err) {
      setResultMsg({
        type: "error",
        text: err instanceof Error ? err.message : "Erro ao importar planilha Shopee.",
      });
    } finally {
      setUploading(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/55 backdrop-blur-[1px] flex items-center justify-center p-4">
      <div className="bg-white border border-slate-200 rounded-xl shadow-xl w-full max-w-lg overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-100 flex items-center justify-between bg-gradient-to-r from-orange-50 to-white">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[#EE4D2D] text-white flex items-center justify-center font-black text-xs shadow-xs">
              S
            </div>
            <div>
              <h3 className="text-sm font-bold text-slate-900">
                Importar Relatório Oficial da Shopee (.XLSX / .CSV)
              </h3>
              <p className="text-[11px] text-slate-500">
                Os dados ficam 100% isolados na loja Shopee selecionada abaixo
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleUpload} className="p-5 space-y-4 text-xs">
          <div>
            <label className="block text-[11px] font-bold text-slate-700 mb-1">
              1. Loja Shopee de Destino (Isolamento de Dados)
            </label>
            <select
              value={selectedSellerId}
              onChange={(e) => setSelectedSellerId(e.target.value)}
              className="w-full bg-slate-50 border border-slate-300 rounded-lg px-3 py-2 text-xs font-semibold text-slate-900 focus:outline-none focus:border-orange-500"
            >
              {shopeeAccounts.length === 0 ? (
                <option value="">Nenhuma loja Shopee cadastrada</option>
              ) : (
                shopeeAccounts.map((acc) => (
                  <option key={acc.id} value={acc.seller_id}>
                    {acc.account_name} (Shop ID: {acc.seller_id})
                  </option>
                ))
              )}
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-bold text-slate-700 mb-1">
              2. Tipo de Relatório da Central do Vendedor Shopee
            </label>
            <select
              value={reportType}
              onChange={(e) => setReportType(e.target.value as "orders" | "listings" | "auto")}
              className="w-full bg-slate-50 border border-slate-300 rounded-lg px-3 py-2 text-xs font-medium text-slate-800 focus:outline-none focus:border-orange-500"
            >
              <option value="auto">Detectar automaticamente pelo cabeçalho</option>
              <option value="orders">Relatório de Vendas / Meus Pedidos (com taxas, frete e devoluções)</option>
              <option value="listings">Relatório de Anúncios / Meus Produtos (preço, SKU e estoque)</option>
            </select>
          </div>

          <div>
            <label className="block text-[11px] font-bold text-slate-700 mb-1">
              3. Arquivo Exportado (.xlsx ou .csv)
            </label>
            <input
              ref={fileInputRef}
              type="file"
              accept=".xlsx,.csv,.tsv,.txt"
              onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="w-full border-2 border-dashed border-slate-300 hover:border-orange-400 bg-slate-50/70 hover:bg-orange-50/30 rounded-xl p-4 flex flex-col items-center justify-center gap-1.5 transition"
            >
              <FileSpreadsheet className="w-6 h-6 text-orange-600" />
              <span className="font-bold text-slate-800">
                {selectedFile ? selectedFile.name : "Clique para selecionar a planilha da Shopee"}
              </span>
              <span className="text-[11px] text-slate-500">
                Central do Vendedor Shopee → Meus Pedidos ou Meus Produtos → Exportar (.xlsx / .csv)
              </span>
            </button>
          </div>

          {resultMsg && (
            <div
              className={`p-3 rounded-lg border flex items-start gap-2 ${
                resultMsg.type === "success"
                  ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                  : "bg-red-50 border-red-200 text-red-800"
              }`}
            >
              {resultMsg.type === "success" ? (
                <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-4 h-4 text-red-600 shrink-0 mt-0.5" />
              )}
              <span>{resultMsg.text}</span>
            </div>
          )}

          <div className="pt-2 border-t border-slate-100 flex items-center justify-end gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-lg border border-slate-200 text-slate-700 font-semibold hover:bg-slate-50"
            >
              Fechar
            </button>
            <button
              type="submit"
              disabled={uploading || shopeeAccounts.length === 0}
              className="px-4 py-2 rounded-lg bg-[#EE4D2D] hover:bg-[#D73211] text-white font-bold flex items-center gap-1.5 disabled:opacity-50"
            >
              {uploading ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Upload className="w-3.5 h-3.5" />
              )}
              <span>{uploading ? "Importando..." : "Importar na Loja"}</span>
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
