"use client";

import React, { useState } from "react";
import { RefreshCw, CheckCircle2, AlertCircle, FileSpreadsheet } from "lucide-react";
import { useRouter } from "next/navigation";
import { ShopeeImportModal, type ShopeeStoreOption } from "@/components/shopee/ShopeeImportModal";

interface SyncMyListingsButtonProps {
  selectedStore?: string;
  selectedStoreLabel?: string | null;
  shopeeAccounts?: ShopeeStoreOption[];
}

export function SyncMyListingsButton({
  selectedStore = "all",
  selectedStoreLabel,
  shopeeAccounts = [],
}: SyncMyListingsButtonProps) {
  const [syncing, setSyncing] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "error"; msg: string } | null>(
    null
  );
  const router = useRouter();

  const isShopeeSelected = selectedStore.startsWith("shopee:");
  const selectedShopeeSellerId = isShopeeSelected
    ? selectedStore.slice("shopee:".length)
    : shopeeAccounts[0]?.seller_id || null;

  const handleSync = async () => {
    setSyncing(true);
    setFeedback(null);
    try {
      const res = await fetch("/api/my-listings/sync", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ store: selectedStore }),
      });
      const data = await res.json();

      if (res.ok && data.success) {
        setFeedback({
          type: "success",
          msg: data.message || "Anúncios sincronizados com sucesso!",
        });
        router.refresh();
      } else {
        setFeedback({
          type: "error",
          msg: data.error || "Falha ao sincronizar anúncios.",
        });
      }
    } catch {
      setFeedback({
        type: "error",
        msg: "Erro de comunicação ao sincronizar anúncios.",
      });
    } finally {
      setSyncing(false);
    }
  };

  return (
    <div className="flex flex-wrap items-center gap-2">
      {feedback && (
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
          className="px-3 py-1.5 text-xs font-bold bg-[#EE4D2D] hover:bg-[#D73211] text-white rounded flex items-center justify-center gap-1.5 shadow-2xs transition-colors cursor-pointer"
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
        className="px-3 py-1.5 text-xs font-semibold bg-[#FFE600] hover:bg-[#F0D800] text-slate-950 rounded flex items-center justify-center gap-1.5 shadow-2xs transition-colors disabled:opacity-60 disabled:cursor-not-allowed"
        title="Sincroniza anúncios ativos via API Read-Only sem misturar dados entre lojas"
      >
        <RefreshCw className={`w-3.5 h-3.5 ${syncing ? "animate-spin" : ""}`} />
        <span>
          {syncing
            ? "Sincronizando..."
            : selectedStore === "all"
            ? "Sincronizar Todas as Lojas"
            : `Sincronizar ${selectedStoreLabel || "Loja"}`}
        </span>
      </button>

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
