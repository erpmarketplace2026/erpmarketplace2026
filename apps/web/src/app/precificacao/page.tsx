import React from "react";
import Link from "next/link";
import { redirect } from "next/navigation";
import { AlertTriangle, ArrowLeft, Lock, Settings } from "lucide-react";
import { Header } from "@/components/layout/Header";
import { PrecificacaoWorkspace } from "@/components/precificacao/PrecificacaoWorkspace";
import { getAuthContext } from "@/lib/auth/context";
import type { PricingDbClient } from "@/lib/pricing/feature-flag";
import { resolveServerPricingPageAccess } from "@/lib/pricing/page-guard";
import { createSupabaseAdminClient } from "@/lib/supabase/server";

export const dynamic = "force-dynamic";

export default async function PrecificacaoPage({
  searchParams,
}: {
  searchParams?: { tab?: string };
}) {
  const auth = await getAuthContext();
  const db = createSupabaseAdminClient() as unknown as PricingDbClient;
  const access = await resolveServerPricingPageAccess({ db, auth });

  if (!access.allowed) {
    if (access.reason === "unauthenticated") {
      redirect(access.redirectTo);
    }

    const isMigrationPending = access.reason === "migration_pending";

    return (
      <div className="min-h-screen flex flex-col bg-[#F4F6F8]">
        <Header platformName="Precificação & Margem de Contribuição" />
        <main className="flex-1 flex items-center justify-center p-6">
          <div className="max-w-lg w-full bg-white border border-slate-200 rounded-2xl p-6 shadow-sm space-y-4">
            <div className="flex items-start gap-3">
              <div
                className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 ${
                  isMigrationPending
                    ? "bg-amber-100 text-amber-700"
                    : "bg-slate-100 text-slate-700"
                }`}
              >
                {isMigrationPending ? (
                  <AlertTriangle className="w-5 h-5" />
                ) : (
                  <Lock className="w-5 h-5" />
                )}
              </div>
              <div className="space-y-1">
                <h1 className="text-base font-bold text-slate-900">
                  {access.title}
                </h1>
                <p className="text-xs text-slate-600 leading-relaxed">
                  {access.description}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-slate-100">
              <Link
                href="/dashboard"
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-300 bg-white hover:bg-slate-50 text-xs font-bold text-slate-700"
              >
                <ArrowLeft className="w-3.5 h-3.5" />
                <span>Voltar ao Dashboard</span>
              </Link>

              {access.canManageFlagInSettings && (
                <Link
                  href="/configuracoes?tab=precificacao"
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold"
                >
                  <Settings className="w-3.5 h-3.5" />
                  <span>Gerenciar Feature Flag</span>
                </Link>
              )}
            </div>
          </div>
        </main>
      </div>
    );
  }

  return (
    <PrecificacaoWorkspace
      initialSettings={access.settings}
      initialPermissions={access.permissions}
      initialTab={searchParams?.tab === "alertas" ? "cost_alerts" : "listings"}
    />
  );
}
