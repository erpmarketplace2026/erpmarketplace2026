"use client";

import React, { useCallback, useEffect, useState } from "react";
import {
  AlertCircle,
  Download,
  FileSpreadsheet,
  Loader2,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import {
  buildFreightQuotesCsv,
  CARRIER_PRESETS,
  formatCurrencyValuePtBr,
  formatStateUfFull,
} from "@/lib/perguntas/cep-and-freight";
import {
  apiDeleteFreightQuote,
  apiFetchFreightQuotes,
  type FreightQuoteLogDto,
} from "@/lib/perguntas/perguntas-client";

interface FreightQuotesSheetTabProps {
  refreshSignal?: number;
}

function formatDateBr(isoDate: string): string {
  const m = String(isoDate || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return isoDate || "—";
  return `${m[3]}/${m[2]}/${m[1]}`;
}

export function FreightQuotesSheetTab({ refreshSignal = 0 }: FreightQuotesSheetTabProps) {
  const [quotes, setQuotes] = useState<FreightQuoteLogDto[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [migrationPending, setMigrationPending] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState<string>("");
  const [carrierFilter, setCarrierFilter] = useState<string>("all");
  const [dateFrom, setDateFrom] = useState<string>("");
  const [dateTo, setDateTo] = useState<string>("");
  const [deletingId, setDeletingId] = useState<string | null>(null);

  const loadQuotes = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetchFreightQuotes({
        search: search.trim() || undefined,
        carrier: carrierFilter,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
      });
      setQuotes(res.quotes ?? []);
      setMigrationPending(Boolean(res.migrationPending));
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Erro ao carregar planilha de cotações."
      );
    } finally {
      setLoading(false);
    }
  }, [search, carrierFilter, dateFrom, dateTo]);

  useEffect(() => {
    void loadQuotes();
  }, [loadQuotes, refreshSignal]);

  const handleDelete = async (id: string) => {
    setDeletingId(id);
    try {
      await apiDeleteFreightQuote(id);
      setQuotes((prev) => prev.filter((q) => q.id !== id));
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao excluir cotação.");
    } finally {
      setDeletingId(null);
    }
  };

  const handleExportCsv = () => {
    if (quotes.length === 0) return;
    const csv = buildFreightQuotesCsv(quotes);
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    const today = new Intl.DateTimeFormat("en-CA", {
      timeZone: "America/Sao_Paulo",
    }).format(new Date());
    a.href = url;
    a.download = `cotacoes-frete-${today}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

  return (
    <div className="space-y-4">
      {/* Barra de filtros + Exportar Excel */}
      <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-2xs flex flex-wrap items-center justify-between gap-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-2" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar cliente, CEP, cidade, nº cotação..."
              className="pl-8 pr-3 py-1.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-800 w-64"
            />
          </div>

          <select
            value={carrierFilter}
            onChange={(e) => setCarrierFilter(e.target.value)}
            className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs font-semibold text-slate-800"
          >
            <option value="all">Todas as Transportadoras</option>
            {CARRIER_PRESETS.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>

          <input
            type="date"
            value={dateFrom}
            onChange={(e) => setDateFrom(e.target.value)}
            className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-800"
            title="Data inicial"
          />
          <span className="text-xs text-slate-400">até</span>
          <input
            type="date"
            value={dateTo}
            onChange={(e) => setDateTo(e.target.value)}
            className="px-2.5 py-1.5 rounded-lg border border-slate-300 bg-white text-xs text-slate-800"
            title="Data final"
          />
        </div>

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => void loadQuotes()}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-800"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? "animate-spin" : ""}`} />
            <span>Atualizar</span>
          </button>

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={quotes.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 disabled:opacity-50 text-white text-xs font-bold"
          >
            <Download className="w-3.5 h-3.5" />
            <span>Exportar Excel (.csv)</span>
          </button>
        </div>
      </div>

      {migrationPending && (
        <div className="bg-amber-50 border border-amber-200 rounded-xl p-4 text-xs text-amber-950 flex items-start gap-2.5">
          <AlertCircle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <p className="font-bold">Tabela de histórico ainda não aplicada no Supabase</p>
            <p className="mt-0.5 text-amber-900">
              Para começar a salvar cotações automaticamente nesta planilha, execute o arquivo SQL{" "}
              <code className="px-1 py-0.5 rounded bg-amber-100 font-mono">
                supabase/migrations/20261229110000_create_freight_quotes_log.sql
              </code>{" "}
              no SQL Editor do Supabase.
            </p>
          </div>
        </div>
      )}

      {error && (
        <div className="bg-rose-50 border border-rose-200 rounded-xl p-3.5 text-xs text-rose-900 font-semibold">
          {error}
        </div>
      )}

      {/* Tabela estilo Planilha (16 colunas exatas) */}
      <div className="bg-white border border-slate-200 rounded-xl shadow-2xs overflow-hidden">
        {loading ? (
          <div className="p-10 text-center text-xs text-slate-500 flex flex-col items-center gap-2">
            <Loader2 className="w-5 h-5 animate-spin text-emerald-600" />
            <span>Carregando planilha de cotações...</span>
          </div>
        ) : quotes.length === 0 ? (
          <div className="p-10 text-center text-xs text-slate-500 flex flex-col items-center gap-2">
            <FileSpreadsheet className="w-8 h-8 text-slate-300" />
            <p className="font-bold text-slate-700">Nenhuma cotação registrada ainda</p>
            <p>
              Ao responder uma pergunta no Mercado Livre ou Shopee, clique em{" "}
              <strong>“Montar Resposta + Salvar na Planilha”</strong> que o registro aparecerá aqui automaticamente.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="min-w-full text-[11px] border-collapse">
              <thead>
                <tr className="bg-slate-100 border-b border-slate-200 text-slate-700 font-bold text-left">
                  <th className="px-2.5 py-2 whitespace-nowrap">Data</th>
                  <th className="px-2.5 py-2 whitespace-nowrap">Transportadora</th>
                  <th className="px-2.5 py-2 whitespace-nowrap">Cliente</th>
                  <th className="px-2.5 py-2 whitespace-nowrap">KIT</th>
                  <th className="px-2.5 py-2 whitespace-nowrap">CEP</th>
                  <th className="px-2.5 py-2 whitespace-nowrap">Cidade</th>
                  <th className="px-2.5 py-2 whitespace-nowrap">Estado</th>
                  <th className="px-2.5 py-2 text-right whitespace-nowrap">
                    Nota - Produtos
                  </th>
                  <th className="px-2.5 py-2 text-right whitespace-nowrap bg-emerald-50 text-emerald-900">
                    Frete Cot. 1
                  </th>
                  <th className="px-2.5 py-2 text-center whitespace-nowrap bg-emerald-50 text-emerald-900">
                    Prazo Transp. (d.ú.)
                  </th>
                  <th className="px-2.5 py-2 whitespace-nowrap bg-emerald-50 text-emerald-900">
                    Nº Cot. 1
                  </th>
                  <th className="px-2.5 py-2 text-right whitespace-nowrap bg-emerald-50 text-emerald-900">
                    Nota + Frete
                  </th>
                  <th className="px-2.5 py-2 text-right whitespace-nowrap bg-emerald-100/70 text-emerald-950">
                    Frete NF Cheia (Cot. 2)
                  </th>
                  <th className="px-2.5 py-2 whitespace-nowrap bg-emerald-100/70 text-emerald-950">
                    Nº Cot. 2
                  </th>
                  <th className="px-2.5 py-2 text-right whitespace-nowrap bg-sky-50 text-sky-900">
                    Frete + 5%
                  </th>
                  <th className="px-2.5 py-2 text-right whitespace-nowrap bg-emerald-600 text-white">
                    Informado Cliente
                  </th>
                  <th className="px-2.5 py-2 text-center whitespace-nowrap bg-emerald-700 text-white">
                    Dias Úteis Inf. Cliente
                  </th>
                  <th className="px-2 py-2 text-center"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200">
                {quotes.map((q) => (
                  <tr key={q.id} className="hover:bg-slate-50/80">
                    <td className="px-2.5 py-2 font-mono whitespace-nowrap text-slate-700">
                      {formatDateBr(q.quoteDate)}
                    </td>
                    <td className="px-2.5 py-2 font-bold text-sky-800 whitespace-nowrap">
                      {q.carrierName}
                    </td>
                    <td className="px-2.5 py-2 text-slate-800 max-w-[160px] truncate" title={q.customerName || ""}>
                      {q.customerName || "—"}
                    </td>
                    <td className="px-2.5 py-2 font-semibold text-slate-900 max-w-[160px] truncate" title={q.kitLabel}>
                      {q.kitLabel}
                    </td>
                    <td className="px-2.5 py-2 font-mono whitespace-nowrap text-slate-800">
                      {q.cep}
                    </td>
                    <td className="px-2.5 py-2 text-slate-700 whitespace-nowrap">
                      {q.city || "—"}
                    </td>
                    <td className="px-2.5 py-2 text-slate-700 whitespace-nowrap">
                      {q.stateUf ? formatStateUfFull(q.stateUf) : "—"}
                    </td>
                    <td className="px-2.5 py-2 text-right font-mono whitespace-nowrap">
                      R$ {formatCurrencyValuePtBr(q.productInvoiceValue)}
                    </td>
                    <td className="px-2.5 py-2 text-right font-mono whitespace-nowrap bg-emerald-50/50">
                      R$ {formatCurrencyValuePtBr(q.freightQuote1Amount)}
                    </td>
                    <td className="px-2.5 py-2 text-center font-mono font-bold bg-emerald-50/50">
                      {q.deliveryBusinessDays ?? "—"}
                    </td>
                    <td className="px-2.5 py-2 font-mono text-[10px] whitespace-nowrap bg-emerald-50/50">
                      {q.quote1Code || "—"}
                    </td>
                    <td className="px-2.5 py-2 text-right font-mono font-semibold whitespace-nowrap bg-emerald-50/50">
                      R$ {formatCurrencyValuePtBr(q.fullInvoiceValue)}
                    </td>
                    <td className="px-2.5 py-2 text-right font-mono font-semibold whitespace-nowrap bg-emerald-100/40">
                      R$ {formatCurrencyValuePtBr(q.freightQuote2Amount)}
                    </td>
                    <td className="px-2.5 py-2 font-mono font-bold text-[10px] whitespace-nowrap bg-emerald-100/40 text-slate-900">
                      {q.quote2Code || "—"}
                    </td>
                    <td className="px-2.5 py-2 text-right font-mono font-bold whitespace-nowrap bg-sky-50/60 text-sky-800">
                      R$ {formatCurrencyValuePtBr(q.freightWithMarginAmount)}
                    </td>
                    <td className="px-2.5 py-2 text-right font-mono font-extrabold whitespace-nowrap bg-emerald-50 text-emerald-950">
                      R$ {formatCurrencyValuePtBr(q.freightInformedAmount)}
                    </td>
                    <td className="px-2.5 py-2 text-center font-mono font-extrabold whitespace-nowrap bg-emerald-100/70 text-emerald-950">
                      {q.informedDeliveryBusinessDays ?? q.deliveryBusinessDays ?? "—"}
                    </td>
                    <td className="px-2 py-2 text-center">
                      <button
                        type="button"
                        disabled={deletingId === q.id}
                        onClick={() => void handleDelete(q.id)}
                        title="Remover linha"
                        className="p-1 text-slate-400 hover:text-rose-600 disabled:opacity-40"
                      >
                        {deletingId === q.id ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Trash2 className="w-3.5 h-3.5" />
                        )}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
