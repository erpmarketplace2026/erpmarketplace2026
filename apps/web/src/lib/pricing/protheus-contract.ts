import { Decimal } from "./decimal";

/**
 * Contrato isolado preparado para futura sincronização de Custo e IPI via API do Protheus.
 *
 * Regra da especificação oficial:
 * - NÃO implementa chamadas HTTP ao Protheus nesta tarefa.
 * - Prepara toda a lógica de conciliação e staging para que um valor `manual`
 *   NUNCA seja sobrescrito em silêncio por sincronização automática: divergências
 *   ficam gravadas em `pending_protheus_*` com `has_protheus_divergence = true`
 *   até decisão explícita do usuário.
 */

export interface IncomingProtheusCostItem {
  protheusCode: string;
  costAmountRs: string;
  ipiPctPoints: string;
  syncedAtIso: string;
}

export interface ExistingProductCostRowState {
  cost_amount: string | number | null;
  cost_source: "manual" | "protheus";
  cost_updated_at: string | null;
  ipi_pct_points: string | number | null;
  ipi_source: "manual" | "protheus";
  ipi_updated_at: string | null;
}

export interface ReconciledProtheusPatch {
  cost_amount: string | null;
  cost_source: "manual" | "protheus";
  cost_updated_at: string | null;
  ipi_pct_points: string | null;
  ipi_source: "manual" | "protheus";
  ipi_updated_at: string | null;
  pending_protheus_cost: string | null;
  pending_protheus_ipi_pct_points: string | null;
  pending_protheus_synced_at: string | null;
  has_protheus_divergence: boolean;
}

export function reconcileIncomingProtheusValues(
  existing: ExistingProductCostRowState | null,
  incoming: IncomingProtheusCostItem
): ReconciledProtheusPatch {
  const inCost = Decimal.from(incoming.costAmountRs);
  const inIpi = Decimal.from(incoming.ipiPctPoints);

  if (!existing) {
    return {
      cost_amount: inCost.toFixed(4),
      cost_source: "protheus",
      cost_updated_at: incoming.syncedAtIso,
      ipi_pct_points: inIpi.toFixed(4),
      ipi_source: "protheus",
      ipi_updated_at: incoming.syncedAtIso,
      pending_protheus_cost: null,
      pending_protheus_ipi_pct_points: null,
      pending_protheus_synced_at: null,
      has_protheus_divergence: false,
    };
  }

  let nextCost =
    existing.cost_amount !== null && existing.cost_amount !== undefined
      ? Decimal.from(existing.cost_amount).toFixed(4)
      : null;
  let nextCostSource = existing.cost_source;
  let nextCostUpdatedAt = existing.cost_updated_at;
  let pendingCost: string | null = null;
  let costDiverged = false;

  if (existing.cost_source === "manual" && nextCost !== null) {
    if (!Decimal.from(nextCost).eq(inCost)) {
      pendingCost = inCost.toFixed(4);
      costDiverged = true;
    }
  } else {
    nextCost = inCost.toFixed(4);
    nextCostSource = "protheus";
    nextCostUpdatedAt = incoming.syncedAtIso;
  }

  let nextIpi =
    existing.ipi_pct_points !== null && existing.ipi_pct_points !== undefined
      ? Decimal.from(existing.ipi_pct_points).toFixed(4)
      : null;
  let nextIpiSource = existing.ipi_source;
  let nextIpiUpdatedAt = existing.ipi_updated_at;
  let pendingIpi: string | null = null;
  let ipiDiverged = false;

  if (existing.ipi_source === "manual" && nextIpi !== null) {
    if (!Decimal.from(nextIpi).eq(inIpi)) {
      pendingIpi = inIpi.toFixed(4);
      ipiDiverged = true;
    }
  } else {
    nextIpi = inIpi.toFixed(4);
    nextIpiSource = "protheus";
    nextIpiUpdatedAt = incoming.syncedAtIso;
  }

  const hasDivergence = costDiverged || ipiDiverged;
  return {
    cost_amount: nextCost,
    cost_source: nextCostSource,
    cost_updated_at: nextCostUpdatedAt,
    ipi_pct_points: nextIpi,
    ipi_source: nextIpiSource,
    ipi_updated_at: nextIpiUpdatedAt,
    pending_protheus_cost: pendingCost,
    pending_protheus_ipi_pct_points: pendingIpi,
    pending_protheus_synced_at: hasDivergence ? incoming.syncedAtIso : null,
    has_protheus_divergence: hasDivergence,
  };
}
