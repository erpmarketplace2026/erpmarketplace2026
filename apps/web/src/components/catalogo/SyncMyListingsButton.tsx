"use client";

import React, { useRef, useState } from "react";
import { RefreshCw, CheckCircle2, AlertCircle, FileSpreadsheet, Square } from "lucide-react";
import { useRouter } from "next/navigation";
import { ShopeeImportModal, type ShopeeStoreOption } from "@/components/shopee/ShopeeImportModal";
import type { SerializedOrderMetrics } from "@/lib/mercadolivre/catalog-sync";

interface SyncMyListingsButtonProps {
  selectedStore?: string;
  selectedStoreLabel?: string | null;
  shopeeAccounts?: ShopeeStoreOption[];
}

interface PlannedAccountSync {
  sellerId: string;
  accountName: string;
  totalItems: number;
  batches: string[][];
  orderMetrics: SerializedOrderMetrics;
}

interface SyncProgressState {
  phase: "planning" | "batching" | "finalizing";
  storeName: string;
  processedItems: number;
  totalItems: number;
  currentBatch: number;
  totalBatches: number;
}

export function SyncMyListingsButton({
  selectedStore = "all",
  selectedStoreLabel,
  shopeeAccounts = [],
}: SyncMyListingsButtonProps) {
  const [syncing, setSyncing] = useState(false);
  const [progress, setProgress] = useState<SyncProgressState | null>(null);
  const [importOpen, setImportOpen] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; msg: string } | null>(
    null
  );
  const abortRef = useRef(false);
  const router = useRouter();

  const isShopeeSelected = selectedStore.startsWith("shopee:");
  const selectedShopeeSellerId = isShopeeSelected
    ? selectedStore.slice("shopee:".length)
    : shopeeAccounts[0]?.seller_id || null;

  const handleCancelSync = () => {
    abortRef.current = true;
  };

  const handleSync = async () => {
    setSyncing(true);
    abortRef.current = false;
    setFeedback(null);
    setProgress({
      phase: "planning",
      storeName: selectedStoreLabel || "Mercado Livre",
      processedItems: 0,
      totalItems: 0,
      currentBatch: 0,
      totalBatches: 0,
    });

    try {
      // Etapa 1: Planejamento completo (varredura total de IDs + pedidos 30d)
      const planRes = await fetch("/api/my-listings/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ mode: "plan", store: selectedStore }),
      });
      const planData = await planRes.json();

      if (!planRes.ok || !planData.success) {
        setFeedback({
          type: "error",
          msg: planData.error || "Falha ao mapear anúncios no marketplace.",
        });
        return;
      }

      if (planData.mode === "shopee_done") {
        setFeedback({
          type: "success",
          msg: planData.message || "Catálogo Shopee sincronizado com sucesso!",
        });
        router.refresh();
        return;
      }

      const accounts: PlannedAccountSync[] = Array.isArray(planData.accounts)
        ? planData.accounts
        : [];
      const shopeeSyncedItems = Number(planData.shopeeSyncedItems || 0);

      const grandTotalItems = accounts.reduce((acc, a) => acc + a.totalItems, 0);
      const grandTotalBatches = accounts.reduce((acc, a) => acc + a.batches.length, 0);

      let processedItems = 0;
      let completedBatches = 0;
      let totalActive = 0;
      let totalPaused = 0;
      let totalOptionsSynced = 0;

      // Etapa 2: Sincronização progressiva de lotes completos por Família (zero timeout na Vercel)
      for (const account of accounts) {
        const syncedIdsForAccount: string[] = [];
        const failedIdsForAccount: string[] = [];

        for (let bIdx = 0; bIdx < account.batches.length; bIdx++) {
          if (abortRef.current) break;

          const batchIds = account.batches[bIdx];
          setProgress({
            phase: "batching",
            storeName: account.accountName,
            processedItems,
            totalItems: grandTotalItems,
            currentBatch: completedBatches + 1,
            totalBatches: grandTotalBatches,
          });

          // Envia apenas as métricas de vendas relativas aos itens deste lote (payload enxuto < 1KB)
          const scopedOrderMetrics: SerializedOrderMetrics = {
            sales7d: {},
            sales30d: {},
            units7d: {},
            units30d: {},
          };
          for (const id of batchIds) {
            const key = id.toUpperCase();
            if (account.orderMetrics?.sales7d?.[key] !== undefined) {
              scopedOrderMetrics.sales7d[key] = account.orderMetrics.sales7d[key];
            }
            if (account.orderMetrics?.sales30d?.[key] !== undefined) {
              scopedOrderMetrics.sales30d[key] = account.orderMetrics.sales30d[key];
            }
            if (account.orderMetrics?.units7d?.[key] !== undefined) {
              scopedOrderMetrics.units7d[key] = account.orderMetrics.units7d[key];
            }
            if (account.orderMetrics?.units30d?.[key] !== undefined) {
              scopedOrderMetrics.units30d[key] = account.orderMetrics.units30d[key];
            }
          }

          const batchRes = await fetch("/api/my-listings/sync", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              mode: "batch",
              sellerAccountId: account.sellerId,
              itemIds: batchIds,
              orderMetrics: scopedOrderMetrics,
            }),
          });
          const batchJson = await batchRes.json();

          if (!batchRes.ok || !batchJson.success) {
            throw new Error(
              batchJson.error || `Erro ao sincronizar lote ${bIdx + 1} (${account.accountName}).`
            );
          }

          processedItems += batchIds.length;
          completedBatches += 1;
          totalOptionsSynced += Number(batchJson.optionsCount || 0);
          totalActive += Number(batchJson.activeCount || 0);
          totalPaused += Number(batchJson.pausedCount || 0);

          if (Array.isArray(batchJson.syncedItemIds)) {
            syncedIdsForAccount.push(...batchJson.syncedItemIds);
          }
          if (Array.isArray(batchJson.failedItemIds)) {
            failedIdsForAccount.push(...batchJson.failedItemIds);
          }

          setProgress({
            phase: "batching",
            storeName: account.accountName,
            processedItems,
            totalItems: grandTotalItems,
            currentBatch: completedBatches,
            totalBatches: grandTotalBatches,
          });
        }

        // Etapa 3: Só limpa anúncios obsoletos se TODOS os lotes da loja concluíram sem cancelamento
        if (!abortRef.current && syncedIdsForAccount.length > 0) {
          setProgress({
            phase: "finalizing",
            storeName: account.accountName,
            processedItems: grandTotalItems,
            totalItems: grandTotalItems,
            currentBatch: grandTotalBatches,
            totalBatches: grandTotalBatches,
          });

          await fetch("/api/my-listings/sync", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              mode: "finalize",
              sellerAccountId: account.sellerId,
              syncedItemIds: syncedIdsForAccount,
              failedItemIds: failedIdsForAccount,
              plannedTotal: account.totalItems,
            }),
          });
        }
      }

      router.refresh();

      if (abortRef.current) {
        setFeedback({
          type: "error",
          msg: `Sincronização interrompida parcialmente (${totalOptionsSynced} opções salvas).`,
        });
      } else {
        const shpText = shopeeSyncedItems > 0 ? ` + ${shopeeSyncedItems} Shopee` : "";
        setFeedback({
          type: "success",
          msg: `${totalOptionsSynced.toLocaleString("pt-BR")} anúncios ML sincronizados (${totalActive.toLocaleString("pt-BR")} ativos • ${totalPaused.toLocaleString("pt-BR")} pausados/inativos)${shpText}!`,
        });
      }
    } catch (err: unknown) {
      setFeedback({
        type: "error",
        msg:
          err instanceof Error
            ? err.message
            : "Erro de comunicação ao sincronizar anúncios.",
      });
      router.refresh();
    } finally {
      setSyncing(false);
      setProgress(null);
    }
  };

  const pct =
    progress && progress.totalItems > 0
      ? Math.min(100, Math.round((progress.processedItems / progress.totalItems) * 100))
      : 0;

  return (
    <div className="flex flex-col items-end gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        {feedback && !syncing && (
          <span
            className={`text-xs px-2.5 py-1 rounded-md flex items-center gap-1.5 transition-all ${
              feedback.type === "success"
                ? "bg-emerald-50 text-emerald-800 border border-emerald-200"
                : "bg-red-50 text-red-800 border border-red-200"
            }`}
          >
            {feedback.type === "success" ? (
              <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 shrink-0" />
            ) : (
              <AlertCircle className="w-3.5 h-3.5 text-red-600 shrink-0" />
            )}
            <span>{feedback.msg}</span>
          </span>
        )}

        {shopeeAccounts.length > 0 && (
          <button
            type="button"
            onClick={() => setImportOpen(true)}
            disabled={syncing}
            className="px-3 py-1.5 text-xs font-bold bg-[#EE4D2D] hover:bg-[#D73211] text-white rounded flex items-center justify-center gap-1.5 shadow-2xs transition-colors cursor-pointer disabled:opacity-50"
            title="Importar planilha .xlsx ou .csv de Meus Produtos exportada da Central do Vendedor Shopee"
          >
            <FileSpreadsheet className="w-3.5 h-3.5" />
            <span>Importar Anúncios Shopee</span>
          </button>
        )}

        <button
          type="button"
          onClick={handleSync}
          disabled={syncing}
          className="px-3 py-1.5 text-xs font-semibold bg-[#FFE600] hover:bg-[#F0D800] text-slate-950 rounded flex items-center justify-center gap-1.5 shadow-2xs transition-colors cursor-pointer disabled:opacity-70 disabled:cursor-not-allowed"
          title="Sincroniza 100% dos anúncios (ativos, pausados, visitas 7d, qualidade e experiência) em lotes seguros"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
          <span>
            {syncing
              ? progress?.phase === "planning"
                ? "Mapeando catálogo ML..."
                : progress?.phase === "finalizing"
                ? "Finalizando catálogo..."
                : `Sincronizando ${pct}% (${progress?.processedItems ?? 0}/${
                    progress?.totalItems ?? 0
                  })`
              : selectedStore === "all"
              ? "Sincronizar Todas as Lojas"
              : `Sincronizar ${selectedStoreLabel || "Loja"}`}
          </span>
        </button>

        {syncing && progress?.phase === "batching" && (
          <button
            type="button"
            onClick={handleCancelSync}
            className="px-2 py-1.5 text-[11px] font-semibold bg-white border border-slate-300 hover:bg-rose-50 hover:text-rose-700 hover:border-rose-300 text-slate-600 rounded flex items-center gap-1 transition-colors cursor-pointer"
            title="Interromper sincronização após o lote atual"
          >
            <Square className="w-3 h-3 fill-current" />
            <span>Parar</span>
          </button>
        )}
      </div>

      {syncing && progress && (
        <div className="w-full sm:w-[360px] bg-white border border-sky-200 rounded px-2.5 py-1.5 shadow-2xs">
          <div className="flex items-center justify-between text-[10.5px] font-semibold text-slate-700 mb-1">
            <span className="truncate">
              {progress.phase === "planning"
                ? `Varrendo todos os anúncios e vendas de ${progress.storeName}...`
                : progress.phase === "finalizing"
                ? `Concluindo auditoria de ${progress.storeName}...`
                : `${progress.storeName} • Lote ${progress.currentBatch}/${progress.totalBatches}`}
            </span>
            <span className="text-[#3483FA] font-bold ml-2 shrink-0">
              {progress.totalItems > 0
                ? `${progress.processedItems.toLocaleString("pt-BR")} / ${progress.totalItems.toLocaleString("pt-BR")} (${pct}%)`
                : "..."}
            </span>
          </div>
          <div className="w-full h-1.5 bg-slate-100 rounded-full overflow-hidden">
            <div
              className="h-full bg-[#3483FA] transition-all duration-300 rounded-full"
              style={{
                width: `${progress.phase === "planning" ? 8 : Math.max(8, pct)}%`,
              }}
            />
          </div>
        </div>
      )}

      <ShopeeImportModal
        open={importOpen}
        onClose={() => setImportOpen(false)}
        shopeeAccounts={shopeeAccounts}
        defaultSellerId={selectedShopeeSellerId}
        defaultReportType="listings"
        onImported={() => router.refresh()}
      />
    </div>
  );
}
