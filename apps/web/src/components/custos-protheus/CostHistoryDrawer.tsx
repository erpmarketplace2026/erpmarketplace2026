"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  Calendar,
  FileText,
  LineChart as LineChartIcon,
  Loader2,
  TrendingDown,
  TrendingUp,
  X,
} from "lucide-react";
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

export interface ProtheusHistoryEntryDto {
  id: string;
  codigoMaterial: string;
  numeroNf: string;
  fornecedor: string | null;
  dataEntrada: string;
  quantidade: number;
  custoUnitario: number;
  ipi: number;
  custoFinal: number;
  variacaoPct: number | null;
}

interface CostHistoryDrawerProps {
  triageItem: {
    id: string;
    codigoMaterial: string;
    descricao: string;
    unidade: string;
  } | null;
  onClose: () => void;
}

type PeriodFilter = "3M" | "6M" | "1A" | "2A" | "TUDO";

function fmtBrl(val: number | null | undefined, maxDecimals = 4): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  return val.toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
    minimumFractionDigits: 2,
    maximumFractionDigits: maxDecimals,
  });
}

function fmtPct(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "0,00%";
  return `${val.toLocaleString("pt-BR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}%`;
}

function formatIsoDateBr(iso: string): string {
  const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return iso || "—";
  return `${m[3]}/${m[2]}/${m[1]}`;
}

function formatShortChartDate(iso: string): string {
  const m = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return iso;
  return `${m[3]}/${m[2]}/${m[1].slice(2)}`;
}

export function CostHistoryDrawer({
  triageItem,
  onClose,
}: CostHistoryDrawerProps) {
  const [period, setPeriod] = useState<PeriodFilter>("TUDO");
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [entries, setEntries] = useState<ProtheusHistoryEntryDto[]>([]);

  useEffect(() => {
    if (!triageItem) {
      setEntries([]);
      return;
    }

    let cancelled = false;
    setLoading(true);
    setError(null);

    fetch(
      `/api/protheus-custos/${encodeURIComponent(triageItem.id)}/historico`,
      { cache: "no-store" }
    )
      .then(async (r) => {
        const json = await r.json().catch(() => null);
        if (!r.ok || !json?.success) {
          throw new Error(json?.error || "Erro ao carregar histórico.");
        }
        if (!cancelled) {
          setEntries(json.entries ?? []);
        }
      })
      .catch((err) => {
        if (!cancelled) {
          setError(
            err instanceof Error
              ? err.message
              : "Falha ao carregar histórico do item."
          );
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [triageItem]);

  const filteredEntries = useMemo(() => {
    if (period === "TUDO" || entries.length === 0) return entries;

    const monthsMap: Record<Exclude<PeriodFilter, "TUDO">, number> = {
      "3M": 3,
      "6M": 6,
      "1A": 12,
      "2A": 24,
    };
    const months = monthsMap[period];
    const cutoff = new Date();
    cutoff.setMonth(cutoff.getMonth() - months);
    const cutoffIso = cutoff.toISOString().slice(0, 10);

    return entries.filter((e) => e.dataEntrada >= cutoffIso);
  }, [entries, period]);

  const stats = useMemo(() => {
    if (filteredEntries.length === 0) {
      return {
        minCost: null as number | null,
        maxCost: null as number | null,
        avgCost: null as number | null,
        accumulatedVarPct: null as number | null,
      };
    }

    const costs = filteredEntries.map((e) => e.custoUnitario);
    const minCost = Math.min(...costs);
    const maxCost = Math.max(...costs);
    const avgCost = costs.reduce((a, b) => a + b, 0) / costs.length;

    const first = filteredEntries[0].custoUnitario;
    const last = filteredEntries[filteredEntries.length - 1].custoUnitario;
    const accumulatedVarPct =
      filteredEntries.length >= 2 && first > 0
        ? ((last - first) / first) * 100
        : 0;

    return {
      minCost,
      maxCost,
      avgCost,
      accumulatedVarPct,
    };
  }, [filteredEntries]);

  const chartData = useMemo(
    () =>
      filteredEntries.map((e) => ({
        ...e,
        label: `${formatShortChartDate(e.dataEntrada)} (NF ${e.numeroNf})`,
        shortDate: formatShortChartDate(e.dataEntrada),
      })),
    [filteredEntries]
  );

  const tableEntriesDesc = useMemo(
    () => [...filteredEntries].reverse(),
    [filteredEntries]
  );

  if (!triageItem) return null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/40 backdrop-blur-[1px]">
      <div className="w-full max-w-4xl bg-[#F4F6F8] h-full shadow-2xl border-l border-slate-200 flex flex-col overflow-hidden">
        {/* Cabeçalho do Drawer */}
        <div className="bg-white border-b border-slate-200 px-5 py-4 flex items-start justify-between gap-4 shrink-0">
          <div className="space-y-1 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-slate-900 text-white font-mono text-xs font-bold">
                {triageItem.codigoMaterial}
              </span>
              <span className="px-2 py-0.5 rounded bg-sky-50 border border-sky-200 text-sky-900 text-[11px] font-bold">
                Unid.: {triageItem.unidade}
              </span>
            </div>
            <h2 className="text-sm sm:text-base font-extrabold text-slate-900 truncate">
              {triageItem.descricao}
            </h2>
            <p className="text-xs text-slate-500">
              Evolução histórica de custos de entrada (Notas Fiscais Protheus)
            </p>
          </div>

          <button
            type="button"
            onClick={onClose}
            aria-label="Fechar histórico"
            className="p-2 rounded-lg border border-slate-200 bg-white hover:bg-slate-100 text-slate-600 hover:text-slate-900 transition-colors shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Corpo com scroll */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {/* Barra de Período */}
          <div className="flex flex-wrap items-center justify-between gap-2 bg-white border border-slate-200 rounded-xl px-3.5 py-2.5 shadow-2xs">
            <div className="flex items-center gap-1.5 text-xs font-bold text-slate-700">
              <Calendar className="w-3.5 h-3.5 text-sky-700" />
              <span>Período de Análise:</span>
            </div>

            <div className="inline-flex rounded-lg border border-slate-200 bg-slate-100 p-0.5">
              {(["3M", "6M", "1A", "2A", "TUDO"] as PeriodFilter[]).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPeriod(p)}
                  className={`px-3 py-1 rounded-md text-xs font-bold transition ${
                    period === p
                      ? "bg-slate-900 text-white shadow-2xs"
                      : "text-slate-600 hover:text-slate-900"
                  }`}
                >
                  {p === "TUDO" ? "Tudo" : p}
                </button>
              ))}
            </div>
          </div>

          {error && (
            <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 flex items-center gap-2 text-xs text-rose-800">
              <AlertCircle className="w-4 h-4 text-rose-600 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {loading ? (
            <div className="bg-white border border-slate-200 rounded-xl py-16 text-center text-xs text-slate-500">
              <Loader2 className="w-5 h-5 animate-spin text-sky-600 mx-auto mb-2" />
              <span>Carregando série histórica de Notas Fiscais...</span>
            </div>
          ) : (
            <>
              {/* 4 Mini-Cards do Período */}
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-2xs">
                  <span className="text-[10px] font-bold uppercase text-slate-500 block">
                    Menor Custo (s/ IPI)
                  </span>
                  <strong className="text-sm sm:text-base font-extrabold text-emerald-700 font-mono mt-0.5 block">
                    {fmtBrl(stats.minCost)}
                  </strong>
                </div>

                <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-2xs">
                  <span className="text-[10px] font-bold uppercase text-slate-500 block">
                    Maior Custo (s/ IPI)
                  </span>
                  <strong className="text-sm sm:text-base font-extrabold text-slate-900 font-mono mt-0.5 block">
                    {fmtBrl(stats.maxCost)}
                  </strong>
                </div>

                <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-2xs">
                  <span className="text-[10px] font-bold uppercase text-slate-500 block">
                    Custo Médio (s/ IPI)
                  </span>
                  <strong className="text-sm sm:text-base font-extrabold text-sky-800 font-mono mt-0.5 block">
                    {fmtBrl(stats.avgCost)}
                  </strong>
                </div>

                <div className="bg-white border border-slate-200 rounded-xl p-3.5 shadow-2xs">
                  <span className="text-[10px] font-bold uppercase text-slate-500 block">
                    Variação Acumulada
                  </span>
                  <div className="flex items-center gap-1 mt-0.5">
                    {stats.accumulatedVarPct !== null &&
                      stats.accumulatedVarPct > 0 && (
                        <TrendingUp className="w-3.5 h-3.5 text-rose-600" />
                      )}
                    {stats.accumulatedVarPct !== null &&
                      stats.accumulatedVarPct < 0 && (
                        <TrendingDown className="w-3.5 h-3.5 text-emerald-600" />
                      )}
                    <strong
                      className={`text-sm sm:text-base font-extrabold font-mono ${
                        stats.accumulatedVarPct !== null &&
                        stats.accumulatedVarPct > 0
                          ? "text-rose-700"
                          : stats.accumulatedVarPct !== null &&
                            stats.accumulatedVarPct < 0
                          ? "text-emerald-700"
                          : "text-slate-800"
                      }`}
                    >
                      {stats.accumulatedVarPct !== null
                        ? `${stats.accumulatedVarPct > 0 ? "+" : ""}${fmtPct(
                            stats.accumulatedVarPct
                          )}`
                        : "—"}
                    </strong>
                  </div>
                </div>
              </div>

              {/* Gráfico de Linha Recharts */}
              <div className="bg-white border border-slate-200 rounded-xl p-4 shadow-2xs space-y-3">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2 text-xs font-bold text-slate-800">
                    <LineChartIcon className="w-4 h-4 text-sky-700" />
                    <span>Curva de Evolução — Custo Unitário vs. Custo Final c/ IPI</span>
                  </div>
                  <span className="text-[11px] text-slate-500 font-mono">
                    {filteredEntries.length} entrada(s) no período
                  </span>
                </div>

                {chartData.length === 0 ? (
                  <div className="py-12 text-center text-xs text-slate-500">
                    Nenhuma entrada registrada neste período. Selecione um período maior acima.
                  </div>
                ) : (
                  <div className="h-64 w-full">
                    <ResponsiveContainer width="100%" height="100%">
                      <LineChart
                        data={chartData}
                        margin={{ top: 8, right: 16, left: 8, bottom: 8 }}
                      >
                        <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                        <XAxis
                          dataKey="shortDate"
                          tick={{ fontSize: 11, fill: "#475569" }}
                          stroke="#CBD5E1"
                        />
                        <YAxis
                          tick={{ fontSize: 11, fill: "#475569" }}
                          stroke="#CBD5E1"
                          width={72}
                          tickFormatter={(v: number) =>
                            `R$ ${Number(v).toLocaleString("pt-BR", {
                              minimumFractionDigits: 2,
                              maximumFractionDigits: 2,
                            })}`
                          }
                        />
                        <Tooltip
                          content={({ active, payload }) => {
                            if (!active || !payload || payload.length === 0) {
                              return null;
                            }
                            const d = payload[0].payload as ProtheusHistoryEntryDto;
                            return (
                              <div className="bg-white border border-slate-300 rounded-xl p-3 shadow-lg text-xs space-y-1.5 max-w-xs">
                                <div className="flex items-center justify-between gap-3 border-b border-slate-100 pb-1">
                                  <strong className="font-mono text-slate-900">
                                    {formatIsoDateBr(d.dataEntrada)}
                                  </strong>
                                  <span className="px-1.5 py-0.5 rounded bg-slate-100 font-mono text-[10px] font-bold text-slate-700">
                                    NF {d.numeroNf}
                                  </span>
                                </div>
                                {d.fornecedor && (
                                  <div className="text-[11px] text-slate-600 truncate">
                                    {d.fornecedor}
                                  </div>
                                )}
                                <div className="space-y-0.5 pt-0.5 font-mono text-[11px]">
                                  <div className="flex justify-between gap-4">
                                    <span className="text-sky-700 font-semibold">
                                      Custo Unit. (s/ IPI):
                                    </span>
                                    <strong className="text-slate-900">
                                      {fmtBrl(d.custoUnitario)}
                                    </strong>
                                  </div>
                                  <div className="flex justify-between gap-4">
                                    <span className="text-slate-500">IPI:</span>
                                    <span className="text-slate-800">
                                      {fmtPct(d.ipi)}
                                    </span>
                                  </div>
                                  <div className="flex justify-between gap-4">
                                    <span className="text-emerald-700 font-semibold">
                                      Custo Final (c/ IPI):
                                    </span>
                                    <strong className="text-slate-950">
                                      {fmtBrl(d.custoFinal)}
                                    </strong>
                                  </div>
                                  <div className="flex justify-between gap-4 text-[10px] text-slate-500 pt-0.5">
                                    <span>Quantidade NF:</span>
                                    <span>
                                      {d.quantidade.toLocaleString("pt-BR")}{" "}
                                      {triageItem.unidade}
                                    </span>
                                  </div>
                                </div>
                              </div>
                            );
                          }}
                        />
                        <Legend wrapperStyle={{ fontSize: "11px" }} />
                        <Line
                          type="monotone"
                          dataKey="custoUnitario"
                          name="Custo Unitário (s/ IPI)"
                          stroke="#0284C7"
                          strokeWidth={2.5}
                          dot={{ r: 3.5, fill: "#0284C7" }}
                          activeDot={{ r: 5.5 }}
                        />
                        <Line
                          type="monotone"
                          dataKey="custoFinal"
                          name="Custo Final (c/ IPI)"
                          stroke="#059669"
                          strokeWidth={2.5}
                          dot={{ r: 3.5, fill: "#059669" }}
                          activeDot={{ r: 5.5 }}
                        />
                      </LineChart>
                    </ResponsiveContainer>
                  </div>
                )}
              </div>

              {/* Tabela Cronológica de Entradas */}
              <div className="bg-white border border-slate-200 rounded-xl shadow-2xs overflow-hidden">
                <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between">
                  <span className="text-xs font-bold text-slate-800">
                    Histórico Cronológico de Notas Fiscais
                  </span>
                  <span className="text-[11px] text-slate-500">
                    Mais recentes no topo
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="bg-slate-900 text-slate-100 text-[10px] font-bold uppercase tracking-wider">
                        <th className="px-3 py-2">Data</th>
                        <th className="px-3 py-2">NF</th>
                        <th className="px-3 py-2">Fornecedor</th>
                        <th className="px-3 py-2 text-right">Qtd.</th>
                        <th className="px-3 py-2 text-right">Custo Unit.</th>
                        <th className="px-3 py-2 text-right">IPI</th>
                        <th className="px-3 py-2 text-right">Custo Final</th>
                        <th className="px-3 py-2 text-right">Variação</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-200/80 text-xs">
                      {tableEntriesDesc.map((h) => {
                        const isUp = h.variacaoPct != null && h.variacaoPct > 0;
                        const isDown = h.variacaoPct != null && h.variacaoPct < 0;
                        return (
                          <tr key={h.id} className="hover:bg-slate-50">
                            <td className="px-3 py-2 font-mono whitespace-nowrap text-slate-700">
                              {formatIsoDateBr(h.dataEntrada)}
                            </td>
                            <td className="px-3 py-2 whitespace-nowrap">
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-slate-100 font-mono text-[10px] font-bold text-slate-800">
                                <FileText className="w-2.5 h-2.5 text-sky-700" />
                                {h.numeroNf}
                              </span>
                            </td>
                            <td
                              className="px-3 py-2 max-w-[200px] truncate text-slate-700"
                              title={h.fornecedor || ""}
                            >
                              {h.fornecedor || "—"}
                            </td>
                            <td className="px-3 py-2 text-right font-mono whitespace-nowrap text-slate-700">
                              {h.quantidade.toLocaleString("pt-BR")}{" "}
                              <span className="text-[10px] text-slate-400">
                                {triageItem.unidade}
                              </span>
                            </td>
                            <td className="px-3 py-2 text-right font-mono font-bold text-slate-900 whitespace-nowrap">
                              {fmtBrl(h.custoUnitario)}
                            </td>
                            <td className="px-3 py-2 text-right font-mono text-slate-700 whitespace-nowrap">
                              {fmtPct(h.ipi)}
                            </td>
                            <td className="px-3 py-2 text-right font-mono font-extrabold text-slate-950 whitespace-nowrap">
                              {fmtBrl(h.custoFinal)}
                            </td>
                            <td className="px-3 py-2 text-right whitespace-nowrap font-mono">
                              {h.variacaoPct != null ? (
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-bold border ${
                                    isUp
                                      ? "bg-rose-50 border-rose-200 text-rose-700"
                                      : isDown
                                      ? "bg-emerald-50 border-emerald-200 text-emerald-700"
                                      : "bg-slate-100 border-slate-200 text-slate-600"
                                  }`}
                                >
                                  {isUp ? "+" : ""}
                                  {fmtPct(h.variacaoPct)}
                                </span>
                              ) : (
                                <span className="text-[10px] text-slate-400">
                                  1ª entrada
                                </span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
