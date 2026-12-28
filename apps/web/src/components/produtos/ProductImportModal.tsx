"use client";

import React, { useRef, useState } from "react";
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Loader2,
  Upload,
  X,
} from "lucide-react";

interface ProductImportModalProps {
  open: boolean;
  onClose: () => void;
  onImported: () => void;
}

interface ImportPreviewItem {
  rowNumber: number;
  protheusCode: string;
  name: string;
  costRs: number | null;
  ipiPct: number;
  profileInput: string;
  matchedProfileName: string | null;
  verifiedDateIso: string | null;
  category: string | null;
  action: "create" | "update" | "invalid";
  message: string;
}

function formatBRL(v: number | null) {
  if (v === null) return "—";
  return v.toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
}

export function ProductImportModal({
  open,
  onClose,
  onImported,
}: ProductImportModalProps) {
  const fileRef = useRef<HTMLInputElement | null>(null);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [preview, setPreview] = useState<{
    summary: {
      totalRows: number;
      createCount: number;
      updateCount: number;
      invalidCount: number;
    };
    items: ImportPreviewItem[];
  } | null>(null);

  if (!open) return null;

  const handleDownloadTemplate = () => {
    const csv = [
      "codigo_protheus;nome_produto;custo;ipi;perfil_precificacao;data_conferida;categoria",
      "000138000000810;CENTRAL DE COMANDO WKX90 433MHZ - REED SWITCH - 17520;131,58;0,00%;NACIONAL REVENDA;28/09/2026;Automação",
    ].join("\n");
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = "modelo-produtos-protheus.csv";
    a.click();
    URL.revokeObjectURL(url);
  };

  const runImport = async (file: File, mode: "preview" | "commit") => {
    setLoading(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append("file", file);
      fd.append("mode", mode);
      const res = await fetch("/api/erp/products/import", {
        method: "POST",
        body: fd,
      });
      const data = await res.json();
      if (!res.ok || !data.success) {
        throw new Error(data.error || "Erro ao processar planilha.");
      }

      if (mode === "preview") {
        setPreview({ summary: data.summary, items: data.items ?? [] });
      } else {
        onImported();
        setSelectedFile(null);
        setPreview(null);
        onClose();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Falha na importação.");
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-4xl max-h-[90vh] flex flex-col overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-100 flex items-center justify-between bg-slate-50">
          <div className="flex items-center gap-2.5">
            <FileSpreadsheet className="w-5 h-5 text-emerald-700" />
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                Importar Produtos &amp; Custos (Planilha Protheus / Excel / CSV)
              </h2>
              <p className="text-[11px] text-slate-500">
                Colunas aceitas: Código Protheus, Nome, Custo, IPI %, Perfil de Precificação, Data Conferida e Categoria
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-slate-400 hover:text-slate-700 hover:bg-slate-200"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {error && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-xs flex items-center gap-2">
              <AlertCircle className="w-4 h-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 p-4 rounded-xl bg-slate-50 border border-slate-200">
            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={fileRef}
                type="file"
                accept=".csv,.xlsx,.xls"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0] ?? null;
                  setSelectedFile(f);
                  setPreview(null);
                  if (f) {
                    void runImport(f, "preview");
                  }
                }}
              />
              <button
                type="button"
                disabled={loading}
                onClick={() => fileRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-xs font-bold disabled:opacity-50"
              >
                {loading ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Upload className="w-3.5 h-3.5" />
                )}
                <span>{selectedFile ? selectedFile.name : "Selecionar Planilha (.xlsx / .csv)"}</span>
              </button>
            </div>

            <button
              type="button"
              onClick={handleDownloadTemplate}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-xs font-semibold text-slate-700"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Baixar Modelo CSV</span>
            </button>
          </div>

          {preview && (
            <div className="space-y-3">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                <div className="p-3 rounded-xl bg-slate-50 border border-slate-200">
                  <span className="text-[10px] font-bold uppercase text-slate-500">Total Linhas</span>
                  <strong className="block text-base font-black text-slate-900">
                    {preview.summary.totalRows}
                  </strong>
                </div>
                <div className="p-3 rounded-xl bg-emerald-50 border border-emerald-200">
                  <span className="text-[10px] font-bold uppercase text-emerald-700">Novos Produtos</span>
                  <strong className="block text-base font-black text-emerald-800">
                    {preview.summary.createCount}
                  </strong>
                </div>
                <div className="p-3 rounded-xl bg-sky-50 border border-sky-200">
                  <span className="text-[10px] font-bold uppercase text-sky-700">Atualizações</span>
                  <strong className="block text-base font-black text-sky-800">
                    {preview.summary.updateCount}
                  </strong>
                </div>
                <div className="p-3 rounded-xl bg-rose-50 border border-rose-200">
                  <span className="text-[10px] font-bold uppercase text-rose-700">Inválidas</span>
                  <strong className="block text-base font-black text-rose-800">
                    {preview.summary.invalidCount}
                  </strong>
                </div>
              </div>

              <div className="border border-slate-200 rounded-xl overflow-hidden">
                <div className="overflow-x-auto max-h-[340px]">
                  <table className="w-full text-xs text-left border-collapse">
                    <thead className="bg-slate-100 text-[10px] font-bold uppercase text-slate-600 sticky top-0">
                      <tr>
                        <th className="px-3 py-2">Linha</th>
                        <th className="px-3 py-2">Cód. Protheus</th>
                        <th className="px-3 py-2">Produto</th>
                        <th className="px-3 py-2 text-right">Custo</th>
                        <th className="px-3 py-2 text-right">IPI</th>
                        <th className="px-3 py-2">Perfil Precificação</th>
                        <th className="px-3 py-2">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {preview.items.map((it) => (
                        <tr key={it.rowNumber} className="bg-white">
                          <td className="px-3 py-2 font-mono text-slate-500">{it.rowNumber}</td>
                          <td className="px-3 py-2 font-mono font-bold text-slate-800">
                            {it.protheusCode || "—"}
                          </td>
                          <td className="px-3 py-2 max-w-[240px] truncate">{it.name || "—"}</td>
                          <td className="px-3 py-2 text-right font-mono">{formatBRL(it.costRs)}</td>
                          <td className="px-3 py-2 text-right font-mono">
                            {it.ipiPct.toFixed(2).replace(".", ",")}%
                          </td>
                          <td className="px-3 py-2">
                            {it.matchedProfileName ? (
                              <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 font-semibold">
                                {it.matchedProfileName}
                              </span>
                            ) : it.profileInput ? (
                              <span className="text-amber-700">{it.profileInput} (não encontrado)</span>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                          <td className="px-3 py-2">
                            <span
                              className={`px-2 py-0.5 rounded text-[10px] font-bold ${
                                it.action === "create"
                                  ? "bg-emerald-100 text-emerald-800"
                                  : it.action === "update"
                                  ? "bg-sky-100 text-sky-800"
                                  : "bg-rose-100 text-rose-800"
                              }`}
                            >
                              {it.action === "create"
                                ? "Novo"
                                : it.action === "update"
                                ? "Atualizar"
                                : it.message}
                            </span>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}
        </div>

        <div className="px-6 py-3.5 border-t border-slate-100 flex items-center justify-between bg-slate-50">
          <span className="text-[11px] text-slate-500">
            Preparado para futura sincronização automática via API REST do Protheus.
          </span>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="px-3.5 py-2 rounded-lg bg-white border border-slate-300 text-xs font-semibold text-slate-700 hover:bg-slate-100"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={
                loading ||
                !selectedFile ||
                !preview ||
                preview.summary.createCount + preview.summary.updateCount === 0
              }
              onClick={() => selectedFile && void runImport(selectedFile, "commit")}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-xs font-bold disabled:opacity-40"
            >
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>
                Confirmar Importação (
                {(preview?.summary.createCount ?? 0) + (preview?.summary.updateCount ?? 0)})
              </span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
