import { createSupabaseAdminClient } from "@/lib/supabase/server";
import {
  getActiveMarketplaceToken,
  getMarketplaceIntegrations,
  resolveAccountShopeeConfig,
  type IntegrationScope,
  type MarketplaceAccountInfo,
} from "@/lib/services/marketplaceIntegrations";
import { shopeeShopGet } from "@/lib/integrations/shopee/oauth";
import { loadErpWorkspaceData } from "@/lib/erp/erp-repository";
import { isMissingColumnError, isMissingTableError } from "@/lib/mercadolivre/tenant-scope";
import type { ErpListingLink, ErpProductWithSummary } from "@/types/erp-products";
import type { ProductCostTemplate } from "@/types/ml-sales";
import {
  parseLocalizedCurrency,
  parseShopeeReportDate,
  parseSpreadsheetBuffer,
} from "./spreadsheet-parser";

function round2(value: number): number {
  if (!Number.isFinite(value)) return 0;
  return Math.round((value + Number.EPSILON) * 100) / 100;
}

function pickCol(row: Record<string, string>, candidates: string[]): string {
  for (const key of candidates) {
    const val = row[key];
    if (val !== undefined && val !== "") return val.trim();
  }
  return "";
}

export function mapShopeeStatusToErp(
  rawStatus?: string | null
): "paid" | "shipped" | "delivered" | "cancelled" | "returned" {
  const s = (rawStatus || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim();

  if (
    s.includes("devol") ||
    s.includes("reembols") ||
    s.includes("return") ||
    s.includes("refund")
  ) {
    return "returned";
  }
  if (s.includes("cancel") || s === "unpaid" || s.includes("nao_pago")) {
    return "cancelled";
  }
  if (s.includes("concluid") || s.includes("entregue") || s === "completed") {
    return "delivered";
  }
  if (
    s.includes("enviado") ||
    s.includes("transito") ||
    s === "shipped" ||
    s === "to_confirm_receive" ||
    s === "processed"
  ) {
    return "shipped";
  }
  return "paid";
}

interface SharedCostLookup {
  erpLinkByExtId: Map<string, ErpListingLink>;
  erpProductBySku: Map<string, ErpProductWithSummary>;
  erpRollById: Map<string, any>;
  templatesBySku: Map<string, ProductCostTemplate>;
}

async function loadSharedCostLookup(scope: IntegrationScope): Promise<SharedCostLookup> {
  const admin = createSupabaseAdminClient();
  let templatesQuery = admin.from("product_cost_templates").select("*");
  templatesQuery = scope.organizationId
    ? templatesQuery.eq("organization_id", scope.organizationId)
    : templatesQuery.eq("user_id", scope.userId);

  const [templatesRes, erpWorkspace] = await Promise.all([
    templatesQuery,
    loadErpWorkspaceData({
      userId: scope.userId,
      organizationId: scope.organizationId ?? null,
    }).catch(() => null),
  ]);

  const templatesBySku = new Map<string, ProductCostTemplate>();
  for (const tpl of (templatesRes.data ?? []) as ProductCostTemplate[]) {
    if (tpl.sku) {
      templatesBySku.set(tpl.sku.trim().toUpperCase(), tpl);
    }
  }

  const erpLinkByExtId = new Map<string, ErpListingLink>();
  for (const link of erpWorkspace?.links ?? []) {
    if (link.platform === "shopee" && link.product) {
      erpLinkByExtId.set(link.external_listing_id.trim().toUpperCase(), link);
    }
  }

  const erpProductBySku = new Map<string, ErpProductWithSummary>();
  for (const prod of erpWorkspace?.products ?? []) {
    if (prod.sku) {
      erpProductBySku.set(prod.sku.trim().toUpperCase(), prod);
    }
  }

  const erpRollById = new Map((erpWorkspace?.rolls ?? []).map((r) => [r.id, r]));

  return {
    erpLinkByExtId,
    erpProductBySku,
    erpRollById,
    templatesBySku,
  };
}

function resolveShopeeOrderCostsAndDefaults(params: {
  account: MarketplaceAccountInfo;
  lookup: SharedCostLookup;
  itemId: string;
  sku: string | null;
  quantity: number;
  existing?: Record<string, unknown> | null;
}) {
  const { account, lookup, itemId, sku, quantity, existing } = params;
  const cleanSku = sku?.trim().toUpperCase() || "";
  const erpLink = lookup.erpLinkByExtId.get(itemId.trim().toUpperCase()) ?? null;
  const erpProduct =
    erpLink?.product ?? (cleanSku ? lookup.erpProductBySku.get(cleanSku) ?? null : null);
  const skuTpl = cleanSku ? lookup.templatesBySku.get(cleanSku) ?? null : null;

  const qty = Math.max(1, quantity);
  const linkQtyPerSale = Number(erpLink?.quantity_per_sale || 1);
  const erpUnits = qty * linkQtyPerSale;

  const existingAssignedSeller =
    existing && existing.assigned_seller_id ? String(existing.assigned_seller_id) : null;
  // Regra A3: Vendedor padrão da Loja > Vendedor padrão do SKU > null
  const resolvedSellerId =
    existingAssignedSeller ??
    account.default_seller_id ??
    skuTpl?.default_seller_id ??
    null;

  const preserveManualCosts = Boolean(existing?.costs_manually_edited);
  const existingHasLockedSnapshot =
    Boolean(existing?.cost_snapshot_locked) ||
    (Boolean(existing) &&
      (Number(existing?.cost_material ?? 0) > 0 ||
        Number(existing?.cost_packaging ?? 0) > 0 ||
        Number(existing?.cost_accessories_kit ?? 0) > 0));
  const preserveExistingCosts = preserveManualCosts || existingHasLockedSnapshot;

  // Regra A3: Alíquota de imposto padrão da Loja > Imposto do SKU > 4%
  const storeTaxPct =
    account.default_tax_pct !== null && account.default_tax_pct !== undefined
      ? Number(account.default_tax_pct)
      : null;

  const taxPct = preserveExistingCosts
    ? Number(existing?.tax_pct ?? storeTaxPct ?? 4)
    : storeTaxPct ?? (skuTpl ? Number(skuTpl.default_tax_pct) : 4);

  const erpBreakdown = erpProduct?.computed_cost_breakdown ?? null;

  const costMaterial = preserveExistingCosts
    ? Number(existing?.cost_material ?? 0)
    : erpBreakdown
    ? round2(erpBreakdown.material_cost * erpUnits)
    : skuTpl
    ? round2(Number(skuTpl.material_cost) * qty)
    : Number(existing?.cost_material ?? 0);

  const costPackaging = preserveExistingCosts
    ? Number(existing?.cost_packaging ?? 0)
    : erpBreakdown
    ? round2(erpBreakdown.packaging_cost * linkQtyPerSale)
    : skuTpl
    ? round2(Number(skuTpl.packaging_cost))
    : Number(existing?.cost_packaging ?? 0);

  const costLogistics = preserveExistingCosts
    ? Number(existing?.cost_logistics ?? 0)
    : erpBreakdown
    ? round2(erpBreakdown.logistics_cost * linkQtyPerSale)
    : skuTpl
    ? round2(Number(skuTpl.logistics_cost))
    : Number(existing?.cost_logistics ?? 0);

  const costPrinting = preserveExistingCosts
    ? Number(existing?.cost_printing ?? 0)
    : erpBreakdown
    ? round2(erpBreakdown.printing_cost * linkQtyPerSale)
    : skuTpl
    ? round2(Number(skuTpl.printing_cost))
    : Number(existing?.cost_printing ?? 0);

  const costAccessoriesKit = preserveExistingCosts
    ? Number(existing?.cost_accessories_kit ?? 0)
    : erpBreakdown
    ? round2(erpBreakdown.accessories_kit_cost * erpUnits)
    : skuTpl
    ? round2(Number(skuTpl.accessories_kit_cost) * qty)
    : Number(existing?.cost_accessories_kit ?? 0);

  const hasAssignedCostNow =
    costMaterial > 0 ||
    costPackaging > 0 ||
    costLogistics > 0 ||
    costPrinting > 0 ||
    costAccessoriesKit > 0;

  const lotSummary =
    !preserveExistingCosts && erpProduct && erpProduct.roll_consumptions.length > 0
      ? erpProduct.roll_consumptions.map((rc) => {
          const rollRef = lookup.erpRollById.get(rc.roll_id);
          const activeLot = rollRef?.active_lot ?? null;
          const meters = Number((rc.linear_meters * erpUnits).toFixed(6));
          const area = Number((rc.area_m2 * erpUnits).toFixed(6));
          const unitCost = Number(
            activeLot?.cost_per_linear_meter ?? rc.cost_per_linear_meter ?? 0
          );
          return {
            lot_id: activeLot?.id ?? null,
            lot_code: activeLot?.lot_code ?? rollRef?.lot_number ?? "VIGENTE",
            roll_id: rc.roll_id,
            roll_code: rc.roll_code,
            supplier_id: activeLot?.supplier_id ?? rollRef?.supplier_id ?? null,
            supplier_name: activeLot?.supplier_name ?? rollRef?.supplier ?? null,
            meters,
            area_m2: area,
            unit_cost_per_meter: unitCost,
            total_cost: round2(meters * unitCost),
          };
        })
      : existing?.cost_lot_summary ?? null;

  return {
    resolvedSellerId,
    preserveManualCosts,
    shouldLockSnapshot: preserveExistingCosts || hasAssignedCostNow,
    snapshotSource: existing?.cost_snapshot_source
      ? String(existing.cost_snapshot_source)
      : preserveManualCosts
      ? "manual"
      : erpBreakdown && hasAssignedCostNow
      ? "sync_erp_lot_snapshot"
      : hasAssignedCostNow
      ? "sync_template_snapshot"
      : null,
    lotSummary,
    taxPct,
    costMaterial,
    costPackaging,
    costLogistics,
    costPrinting,
    costAccessoriesKit,
  };
}

/**
 * Importa relatório oficial da Central do Vendedor Shopee (.xlsx ou .csv) para Pedidos ou Anúncios,
 * isolado rigorosamente na loja Shopee selecionada (`account`).
 */
export async function importShopeeSpreadsheet(params: {
  scope: IntegrationScope;
  account: MarketplaceAccountInfo;
  buffer: Buffer;
  fileName: string;
  forcedType?: "orders" | "listings" | "auto";
}): Promise<{
  reportType: "orders" | "listings";
  processedRows: number;
  upsertedCount: number;
  storeName: string;
}> {
  const { scope, account, buffer, fileName, forcedType = "auto" } = params;
  const parsed = parseSpreadsheetBuffer(buffer, fileName);

  if (parsed.rows.length === 0) {
    throw new Error("A planilha enviada está vazia ou não possui linhas válidas.");
  }

  const headerSet = new Set(parsed.headers);
  const isOrdersSheet =
    forcedType === "orders" ||
    (forcedType === "auto" &&
      (headerSet.has("id_do_pedido") ||
        headerSet.has("order_id") ||
        headerSet.has("order_sn") ||
        headerSet.has("status_do_pedido")));

  if (isOrdersSheet) {
    const count = await importShopeeOrdersRows(scope, account, parsed.rows);
    return {
      reportType: "orders",
      processedRows: parsed.rows.length,
      upsertedCount: count,
      storeName: account.account_name,
    };
  }

  const count = await importShopeeListingsRows(scope, account, parsed.rows);
  return {
    reportType: "listings",
    processedRows: parsed.rows.length,
    upsertedCount: count,
    storeName: account.account_name,
  };
}

async function importShopeeOrdersRows(
  scope: IntegrationScope,
  account: MarketplaceAccountInfo,
  rows: Array<Record<string, string>>
): Promise<number> {
  const admin = createSupabaseAdminClient();
  const lookup = await loadSharedCostLookup(scope);
  const nowIso = new Date().toISOString();

  interface DraftLine {
    order_line_key: string;
    order_sn: string;
    status: "paid" | "shipped" | "delivered" | "cancelled" | "returned";
    cancellation_reason: string | null;
    order_date: string;
    shipping_deadline: string | null;
    shipped_at: string | null;
    delivered_at: string | null;
    tracking_number: string | null;
    logistic_type: string | null;
    item_id: string;
    model_id: string | null;
    sku: string | null;
    product_title: string;
    quantity: number;
    buyer_name: string;
    buyer_document: string | null;
    gross_sale_amount: number;
    commission_amount: number;
    shipping_cost: number;
    voucher_rebate: number;
  }

  const draftsByKey = new Map<string, DraftLine>();
  const lineCounterByOrderSn = new Map<string, number>();

  for (const row of rows) {
    const orderSn = pickCol(row, [
      "id_do_pedido",
      "order_id",
      "order_sn",
      "n_do_pedido",
      "numero_do_pedido",
    ]).toUpperCase();
    if (!orderSn) continue;

    const rawStatus = pickCol(row, ["status_do_pedido", "order_status", "status"]);
    const status = mapShopeeStatusToErp(rawStatus);
    const cancelReason =
      pickCol(row, [
        "motivo_do_cancelamento",
        "cancel_reason",
        "status_da_devolucao_reembolso",
        "observacao_do_comprador",
      ]) || null;

    const orderDate =
      parseShopeeReportDate(
        pickCol(row, [
          "data_de_criacao_do_pedido",
          "hora_do_pagamento_do_pedido",
          "order_creation_date",
          "data_do_pedido",
        ])
      ) || nowIso;

    const shippingDeadline = parseShopeeReportDate(
      pickCol(row, ["data_prevista_de_envio", "days_to_ship", "prazo_de_envio"])
    );
    const shippedAt = parseShopeeReportDate(
      pickCol(row, [
        "tempo_de_envio_do_pedido",
        "data_de_envio",
        "ship_time",
        "hora_de_envio_do_pedido",
      ])
    );
    const deliveredAt = parseShopeeReportDate(
      pickCol(row, [
        "hora_completa_do_pedido",
        "tempo_de_conclusao_do_pedido",
        "order_complete_time",
        "data_de_entrega",
      ])
    );

    const sku =
      pickCol(row, [
        "numero_de_referencia_sku",
        "sku_principal",
        "parent_sku",
        "sku_reference_no",
        "sku",
      ]) || null;

    const rawTitle =
      pickCol(row, ["nome_do_produto", "product_name", "titulo_do_anuncio", "produto"]) ||
      `Pedido Shopee ${orderSn}`;
    const varName = pickCol(row, ["nome_da_variacao", "variation_name", "variacao"]);
    const productTitle = varName ? `${rawTitle} — ${varName}` : rawTitle;

    const itemIdRaw =
      pickCol(row, ["id_do_produto", "item_id", "ps_product_id"]) ||
      sku ||
      orderSn;
    const modelId = pickCol(row, ["id_da_variacao", "model_id", "variation_id"]) || varName || null;

    const seq = (lineCounterByOrderSn.get(orderSn) ?? 0) + 1;
    lineCounterByOrderSn.set(orderSn, seq);
    const lineKey = `${account.seller_id}:${orderSn}:${itemIdRaw}:${modelId || seq}`;

    const quantity = Math.max(
      1,
      Math.round(parseLocalizedCurrency(pickCol(row, ["quantidade", "quantity", "qtd"])) || 1)
    );

    const unitDealPrice = parseLocalizedCurrency(
      pickCol(row, ["preco_acordado", "deal_price", "preco_unitario", "preco_original"])
    );
    const subtotalVal = parseLocalizedCurrency(
      pickCol(row, [
        "subtotal_do_produto",
        "product_subtotal",
        "valor_total_dos_produtos",
        "valor_total",
      ])
    );
    const sellerVoucher = Math.abs(
      parseLocalizedCurrency(
        pickCol(row, ["cupom_do_vendedor", "desconto_do_vendedor", "seller_voucher"])
      )
    );
    const grossSale = round2(
      Math.max(0, (subtotalVal > 0 ? subtotalVal : unitDealPrice * quantity) - sellerVoucher)
    );

    // Taxas Shopee ( no pedido multi-item, aplica na 1ª linha caso o relatório traga no nível do pedido )
    const commFee = Math.abs(
      parseLocalizedCurrency(pickCol(row, ["taxa_de_comissao", "commission_fee"]))
    );
    const serviceFee = Math.abs(
      parseLocalizedCurrency(pickCol(row, ["taxa_de_servico", "service_fee"]))
    );
    const txFee = Math.abs(
      parseLocalizedCurrency(pickCol(row, ["taxa_de_transacao", "transaction_fee"]))
    );
    const totalFee = seq === 1 ? round2(commFee + serviceFee + txFee) : 0;

    const sellerShipping =
      seq === 1
        ? Math.abs(
            parseLocalizedCurrency(
              pickCol(row, [
                "frete_pago_pelo_vendedor",
                "taxa_de_envio_paga_pelo_vendedor",
                "seller_shipping_fee",
              ])
            )
          )
        : 0;

    const shopeeRebate =
      seq === 1
        ? Math.abs(
            parseLocalizedCurrency(
              pickCol(row, [
                "reembolso_shopee",
                "cupom_shopee",
                "shopee_rebate",
                "shopee_voucher",
              ])
            )
          )
        : 0;

    const buyerName =
      pickCol(row, [
        "nome_de_usuario_comprador",
        "nome_do_destinatario",
        "username_buyer",
        "comprador",
      ]) || "Comprador Shopee";
    const buyerDoc = pickCol(row, ["cpf_do_comprador", "cpf_cnpj", "buyer_cpf"]) || null;
    const tracking = pickCol(row, ["numero_de_rastreamento", "tracking_number"]) || null;
    const logistic = pickCol(row, ["opcao_de_envio", "shipping_option", "transportadora"]) || null;

    draftsByKey.set(lineKey, {
      order_line_key: lineKey,
      order_sn: orderSn,
      status,
      cancellation_reason: cancelReason,
      order_date: orderDate,
      shipping_deadline: shippingDeadline,
      shipped_at: shippedAt,
      delivered_at: deliveredAt,
      tracking_number: tracking,
      logistic_type: logistic,
      item_id: String(itemIdRaw),
      model_id: modelId,
      sku,
      product_title: productTitle,
      quantity,
      buyer_name: buyerName,
      buyer_document: buyerDoc,
      gross_sale_amount: grossSale,
      commission_amount: totalFee,
      shipping_cost: sellerShipping,
      voucher_rebate: shopeeRebate,
    });
  }

  const drafts = Array.from(draftsByKey.values());
  if (drafts.length === 0) {
    throw new Error(
      "Nenhum pedido válido encontrado na planilha. Exporte 'Meus Pedidos' na Central do Vendedor Shopee (.xlsx ou .csv)."
    );
  }

  // Busca registros existentes para preservar edições manuais de custos, vendedor e data manual de envio
  const existingMap = new Map<string, Record<string, unknown>>();
  const keys = drafts.map((d) => d.order_line_key);
  for (let i = 0; i < keys.length; i += 150) {
    const chunk = keys.slice(i, i + 150);
    const { data, error } = await admin
      .from("shopee_sales_orders")
      .select("*")
      .in("order_line_key", chunk);

    if (error && isMissingTableError(error)) {
      throw new Error(
        "Tabela `shopee_sales_orders` ainda não existe no Supabase. Rode a migration SQL `20261129170000_multi_store_ml_and_shopee_erp.sql` no SQL Editor."
      );
    }
    for (const r of (data ?? []) as Array<Record<string, unknown>>) {
      existingMap.set(String(r.order_line_key), r);
    }
  }

  const payloads = drafts.map((d) => {
    const existing = existingMap.get(d.order_line_key) ?? null;
    const costResolved = resolveShopeeOrderCostsAndDefaults({
      account,
      lookup,
      itemId: d.item_id,
      sku: d.sku,
      quantity: d.quantity,
      existing,
    });

    const isManualShip = Boolean(existing?.shipped_at_manual);
    const existingShipped = existing?.shipped_at ? String(existing.shipped_at) : null;
    const resolvedShippedAt = isManualShip
      ? existingShipped ?? d.shipped_at
      : d.shipped_at ?? existingShipped;

    const commPct =
      d.gross_sale_amount > 0 && d.commission_amount > 0
        ? round2((d.commission_amount / d.gross_sale_amount) * 100)
        : 0;
    const escrowNet = round2(
      Math.max(0, d.gross_sale_amount - d.commission_amount - d.shipping_cost + d.voucher_rebate)
    );

    return {
      organization_id: scope.organizationId,
      user_id: scope.userId,
      integration_id: account.id,
      shop_id: account.seller_id,
      store_name: account.account_name,
      order_sn: d.order_sn,
      order_line_key: d.order_line_key,
      tracking_number: d.tracking_number,
      logistic_type: d.logistic_type || "shopee_xpress",
      order_date: d.order_date,
      shipping_deadline: d.shipping_deadline,
      shipped_at: resolvedShippedAt,
      api_shipped_at: d.shipped_at ?? (existing?.api_shipped_at ? String(existing.api_shipped_at) : null),
      shipped_at_manual: isManualShip,
      delivered_at: d.delivered_at ?? (existing?.delivered_at ? String(existing.delivered_at) : null),
      status: d.status,
      cancellation_reason: d.cancellation_reason,
      item_id: d.item_id,
      model_id: d.model_id,
      sku: d.sku,
      product_title: d.product_title,
      permalink: `https://shopee.com.br/product/${account.seller_id}/${d.item_id}`,
      quantity: d.quantity,
      buyer_name: d.buyer_name,
      buyer_document: d.buyer_document,
      is_business_buyer: Boolean(d.buyer_document && d.buyer_document.replace(/\D/g, "").length === 14),
      assigned_seller_id: costResolved.resolvedSellerId,
      verified_at: existing?.verified_at ? String(existing.verified_at) : null,
      costs_manually_edited: costResolved.preserveManualCosts,
      cost_snapshot_locked: costResolved.shouldLockSnapshot,
      cost_snapshot_locked_at: existing?.cost_snapshot_locked_at
        ? String(existing.cost_snapshot_locked_at)
        : costResolved.shouldLockSnapshot
        ? nowIso
        : null,
      cost_snapshot_source: costResolved.snapshotSource,
      cost_lot_summary: costResolved.lotSummary,
      gross_sale_amount: d.gross_sale_amount,
      shopee_commission_pct: commPct,
      shopee_commission_amount: d.commission_amount,
      shopee_shipping_cost: d.shipping_cost,
      shopee_seller_voucher_rebate: d.voucher_rebate,
      escrow_net_released: escrowNet,
      escrow_release_status: d.status === "delivered" ? "released" : "pending",
      tax_pct: costResolved.taxPct,
      cost_material: costResolved.costMaterial,
      cost_packaging: costResolved.costPackaging,
      cost_logistics: costResolved.costLogistics,
      cost_printing: costResolved.costPrinting,
      cost_accessories_kit: costResolved.costAccessoriesKit,
      import_source: "shopee_sheet",
    };
  });

  let upserted = 0;
  for (let i = 0; i < payloads.length; i += 100) {
    const batch = payloads.slice(i, i + 100);
    const { error } = await admin
      .from("shopee_sales_orders")
      .upsert(batch, { onConflict: "order_line_key" });
    if (error) {
      throw new Error(`Erro ao gravar pedidos Shopee no banco: ${error.message}`);
    }
    upserted += batch.length;
  }

  return upserted;
}

async function importShopeeListingsRows(
  scope: IntegrationScope,
  account: MarketplaceAccountInfo,
  rows: Array<Record<string, string>>
): Promise<number> {
  const admin = createSupabaseAdminClient();
  const nowIso = new Date().toISOString();

  interface GroupedShopeeItem {
    externalId: string;
    title: string;
    sku: string | null;
    price: number;
    stock: number;
    sold: number;
    thumbnail: string | null;
    status: "active" | "paused" | "closed";
    variations: Array<{
      id: string;
      name: string;
      sku: string | null;
      price: number;
      available_quantity: number;
      sold_quantity: number;
    }>;
  }

  const byItem = new Map<string, GroupedShopeeItem>();

  for (const row of rows) {
    const rawItemId = pickCol(row, [
      "id_do_produto",
      "ps_product_id",
      "item_id",
      "codigo_do_produto",
    ]);
    const title = pickCol(row, ["nome_do_produto", "ps_product_name", "product_name", "titulo"]);
    if (!rawItemId && !title) continue;

    const cleanItemId = rawItemId || `SHP_${account.seller_id}_${byItem.size + 1}`;
    const externalId = cleanItemId.startsWith("SHP")
      ? cleanItemId
      : `${account.seller_id}.${cleanItemId}`;

    const parentSku = pickCol(row, ["sku_principal", "ps_sku_parent", "parent_sku", "sku"]);
    const varSku = pickCol(row, ["sku_da_variacao", "ps_sku_short", "variation_sku"]) || parentSku;
    const varId = pickCol(row, ["id_da_variacao", "ps_model_id", "variation_id"]);
    const varName = pickCol(row, ["nome_da_variacao", "ps_model_name", "variation_name"]);

    const price = parseLocalizedCurrency(
      pickCol(row, ["preco", "ps_price", "price", "preco_atual"])
    );
    const stock = Math.max(
      0,
      Math.round(parseLocalizedCurrency(pickCol(row, ["estoque", "ps_stock", "stock"])))
    );
    const sold = Math.max(
      0,
      Math.round(parseLocalizedCurrency(pickCol(row, ["vendas", "sold", "quantidade_vendida"])))
    );
    const thumb = pickCol(row, ["imagem_de_capa", "cover_image", "thumbnail"]) || null;
    const rawStatus = pickCol(row, ["status", "status_do_produto"]).toLowerCase();
    const status: "active" | "paused" | "closed" =
      rawStatus.includes("inativ") || rawStatus.includes("paus") || rawStatus === "unlist"
        ? "paused"
        : rawStatus.includes("exclu") || rawStatus.includes("ban")
        ? "closed"
        : "active";

    const existing = byItem.get(externalId);
    if (!existing) {
      const variations = varName
        ? [
            {
              id: varId || `${externalId}_v1`,
              name: varName,
              sku: varSku || null,
              price,
              available_quantity: stock,
              sold_quantity: sold,
            },
          ]
        : [];
      byItem.set(externalId, {
        externalId,
        title: title || `Anúncio Shopee ${cleanItemId}`,
        sku: parentSku || varSku || null,
        price,
        stock,
        sold,
        thumbnail: thumb,
        status,
        variations,
      });
    } else {
      if (price > 0 && (existing.price <= 0 || price < existing.price)) {
        existing.price = price;
      }
      existing.stock += stock;
      existing.sold += sold;
      if (!existing.sku && (parentSku || varSku)) existing.sku = parentSku || varSku;
      if (!existing.thumbnail && thumb) existing.thumbnail = thumb;
      if (varName) {
        existing.variations.push({
          id: varId || `${externalId}_v${existing.variations.length + 1}`,
          name: varName,
          sku: varSku || null,
          price,
          available_quantity: stock,
          sold_quantity: sold,
        });
      }
    }
  }

  const items = Array.from(byItem.values());
  if (items.length === 0) {
    throw new Error(
      "Nenhum anúncio encontrado na planilha. Exporte 'Meus Produtos' na Central do Vendedor Shopee (.xlsx ou .csv)."
    );
  }

  return persistShopeeListingsToMirror(admin, scope, account, items, nowIso);
}

async function persistShopeeListingsToMirror(
  admin: ReturnType<typeof createSupabaseAdminClient>,
  scope: IntegrationScope,
  account: MarketplaceAccountInfo,
  items: Array<{
    externalId: string;
    title: string;
    sku: string | null;
    price: number;
    stock: number;
    sold: number;
    thumbnail: string | null;
    status: "active" | "paused" | "closed";
    variations: Array<{
      id: string;
      name: string;
      sku: string | null;
      price: number;
      available_quantity: number;
      sold_quantity: number;
    }>;
  }>,
  nowIso: string
): Promise<number> {
  const skuToProductId = new Map<string, string>();
  const uniqueSkus = Array.from(
    new Set(items.map((i) => i.sku?.trim()).filter((s): s is string => Boolean(s)))
  );

  if (uniqueSkus.length > 0) {
    const { data: existingProds } = await admin
      .from("products")
      .select("id, sku")
      .eq("user_id", scope.userId)
      .in("sku", uniqueSkus);

    for (const p of existingProds ?? []) {
      if (p.sku && p.id) skuToProductId.set(p.sku, p.id);
    }

    const missingSkus = uniqueSkus.filter((s) => !skuToProductId.has(s));
    if (missingSkus.length > 0) {
      const { data: inserted } = await admin
        .from("products")
        .upsert(
          missingSkus.map((sku) => ({
            user_id: scope.userId,
            sku,
            title: items.find((i) => i.sku === sku)?.title || sku,
            cost_price: 0,
            min_selling_price: 0,
          })),
          { onConflict: "user_id,sku" }
        )
        .select("id, sku");

      for (const p of inserted ?? []) {
        if (p.sku && p.id) skuToProductId.set(p.sku, p.id);
      }
    }
  }

  const rowsWithStoreCols = items.map((item) => {
    const cleanItemDigits = item.externalId.includes(".")
      ? item.externalId.split(".")[1]
      : item.externalId;
    const estFeePct = 20;
    const estFeeAmount = round2(item.price * 0.2);
    const netAmount = round2(Math.max(0, item.price - estFeeAmount));

    return {
      user_id: scope.userId,
      organization_id: scope.organizationId,
      integration_id: account.id,
      seller_id: account.seller_id,
      store_name: account.account_name,
      product_id: item.sku ? skuToProductId.get(item.sku) ?? null : null,
      platform: "shopee",
      external_id: item.externalId,
      title: item.title,
      current_price: item.price,
      available_quantity: item.stock,
      sold_quantity: item.sold,
      permalink: `https://shopee.com.br/product/${account.seller_id}/${cleanItemDigits}`,
      thumbnail_url: item.thumbnail,
      shipping_type: "shopee_xpress",
      listing_type: "padrao",
      status: item.status,
      sale_fee_pct: estFeePct,
      sale_fee_amount: estFeeAmount,
      shipping_cost: 0,
      free_shipping: true,
      net_amount: netAmount,
      variations: item.variations,
      raw_data: {
        sku: item.sku,
        seller_id: account.seller_id,
        store_name: account.account_name,
        sale_fee_pct: estFeePct,
        sale_fee_amount: estFeeAmount,
        net_amount: netAmount,
      },
      updated_at: nowIso,
    };
  });

  let savedCount = 0;
  for (let i = 0; i < rowsWithStoreCols.length; i += 100) {
    const batch = rowsWithStoreCols.slice(i, i + 100);
    let res = await admin
      .from("my_listings")
      .upsert(batch, { onConflict: "user_id,platform,external_id" });

    if (res.error && isMissingColumnError(res.error)) {
      const legacyBatch = batch.map(
        ({ organization_id, integration_id, seller_id, store_name, ...rest }) => {
          void organization_id;
          void integration_id;
          void seller_id;
          void store_name;
          return rest;
        }
      );
      res = await admin
        .from("my_listings")
        .upsert(legacyBatch, { onConflict: "user_id,platform,external_id" });
    }

    if (res.error) {
      throw new Error(`Falha ao gravar anúncios da Shopee: ${res.error.message}`);
    }
    savedCount += batch.length;
  }

  return savedCount;
}

/**
 * Sincroniza anúncios Read-Only via API Oficial Shopee Open Platform V2 para as contas Shopee ativas.
 */
export async function syncShopeeCatalogFromApi(params: {
  scope: IntegrationScope;
  sellerAccountId?: string;
}): Promise<{ accountsSynced: number; itemsUpserted: number; errors: Array<{ account: string; message: string }> }> {
  const integrations = await getMarketplaceIntegrations(params.scope);
  const shopeeAccounts = integrations.filter(
    (a) =>
      a.platform === "shopee" &&
      a.is_active &&
      a.status !== "reauth_required" &&
      (!params.sellerAccountId || a.seller_id === params.sellerAccountId || a.id === params.sellerAccountId)
  );

  let accountsSynced = 0;
  let itemsUpserted = 0;
  const errors: Array<{ account: string; message: string }> = [];
  const admin = createSupabaseAdminClient();
  const nowIso = new Date().toISOString();

  for (const account of shopeeAccounts) {
    const config = resolveAccountShopeeConfig(account.metadata);
    if (!config) {
      errors.push({
        account: account.account_name,
        message: "Partner ID / Partner Key da Shopee não configurados para chamada de API (use OAuth V2 ou Importar Planilha).",
      });
      continue;
    }

    const token = await getActiveMarketplaceToken("shopee", params.scope, account.seller_id);
    if (!token) {
      errors.push({ account: account.account_name, message: "Token de acesso Shopee indisponível." });
      continue;
    }

    const itemIds: number[] = [];
    let offset = 0;
    while (offset < 1000) {
      const listRes = await shopeeShopGet<{
        item?: Array<{ item_id: number; item_status?: string }>;
        has_next_page?: boolean;
        next_offset?: number;
      }>({
        config,
        apiPath: "/api/v2/product/get_item_list",
        accessToken: token,
        shopId: account.seller_id,
        query: { offset, page_size: 50, item_status: "NORMAL" },
      });

      if (!listRes.ok || !listRes.data) {
        errors.push({
          account: account.account_name,
          message: listRes.message || "Falha ao listar produtos na API Shopee V2.",
        });
        break;
      }

      for (const it of listRes.data.item ?? []) {
        if (it.item_id) itemIds.push(Number(it.item_id));
      }

      if (!listRes.data.has_next_page) break;
      offset = Number(listRes.data.next_offset || offset + 50);
    }

    if (itemIds.length === 0) {
      accountsSynced++;
      continue;
    }

    const parsedItems: Parameters<typeof persistShopeeListingsToMirror>[3] = [];
    for (let i = 0; i < itemIds.length; i += 50) {
      const chunk = itemIds.slice(i, i + 50);
      const baseRes = await shopeeShopGet<{ item_list?: Array<Record<string, any>> }>({
        config,
        apiPath: "/api/v2/product/get_item_base_info",
        accessToken: token,
        shopId: account.seller_id,
        query: { item_id_list: chunk.join(",") },
      });

      for (const raw of baseRes.data?.item_list ?? []) {
        const idNum = String(raw.item_id);
        const priceObj = Array.isArray(raw.price_info) ? raw.price_info[0] : null;
        const price = Number(priceObj?.current_price ?? priceObj?.original_price ?? 0);
        const stock = Number(raw.stock_info_v2?.summary_info?.total_available_stock ?? 0);
        const sold = Number(raw.sale ?? 0);
        const thumb = Array.isArray(raw.image?.image_url_list) ? raw.image.image_url_list[0] : null;

        parsedItems.push({
          externalId: `${account.seller_id}.${idNum}`,
          title: String(raw.item_name || `Produto Shopee ${idNum}`),
          sku: raw.item_sku ? String(raw.item_sku) : null,
          price,
          stock,
          sold,
          thumbnail: thumb,
          status: raw.item_status === "NORMAL" ? "active" : "paused",
          variations: [],
        });
      }
    }

    if (parsedItems.length > 0) {
      itemsUpserted += await persistShopeeListingsToMirror(admin, params.scope, account, parsedItems, nowIso);
    }
    accountsSynced++;
  }

  return { accountsSynced, itemsUpserted, errors };
}

/**
 * Sincroniza pedidos Read-Only via API Oficial Shopee Open Platform V2 em janelas de até 15 dias.
 */
export async function syncShopeeSalesFromApi(params: {
  scope: IntegrationScope;
  from: string;
  to: string;
  sellerAccountId?: string;
}): Promise<{ accountsSynced: number; ordersUpserted: number; errors: Array<{ account: string; message: string }> }> {
  const integrations = await getMarketplaceIntegrations(params.scope);
  const shopeeAccounts = integrations.filter(
    (a) =>
      a.platform === "shopee" &&
      a.is_active &&
      a.status !== "reauth_required" &&
      (!params.sellerAccountId || a.seller_id === params.sellerAccountId || a.id === params.sellerAccountId)
  );

  let accountsSynced = 0;
  let ordersUpserted = 0;
  const errors: Array<{ account: string; message: string }> = [];

  if (shopeeAccounts.length === 0) {
    return { accountsSynced: 0, ordersUpserted: 0, errors };
  }

  const fromSec = Math.floor(Date.parse(`${params.from}T00:00:00.000-03:00`) / 1000);
  const toSec = Math.floor(Date.parse(`${params.to}T23:59:59.999-03:00`) / 1000);
  const FIFTEEN_DAYS_SEC = 14 * 24 * 3600;

  for (const account of shopeeAccounts) {
    const config = resolveAccountShopeeConfig(account.metadata);
    if (!config) continue;

    const token = await getActiveMarketplaceToken("shopee", params.scope, account.seller_id);
    if (!token) continue;

    const orderSns: string[] = [];
    for (let winStart = fromSec; winStart <= toSec; winStart += FIFTEEN_DAYS_SEC) {
      const winEnd = Math.min(toSec, winStart + FIFTEEN_DAYS_SEC - 1);
      let cursor = "";
      for (let page = 0; page < 20; page++) {
        const listRes = await shopeeShopGet<{
          order_list?: Array<{ order_sn: string }>;
          more?: boolean;
          next_cursor?: string;
        }>({
          config,
          apiPath: "/api/v2/order/get_order_list",
          accessToken: token,
          shopId: account.seller_id,
          query: {
            time_range_field: "create_time",
            time_from: winStart,
            time_to: winEnd,
            page_size: 50,
            cursor: cursor || undefined,
          },
        });

        if (!listRes.ok || !listRes.data) {
          errors.push({
            account: account.account_name,
            message: listRes.message || "Erro ao consultar lista de pedidos na API Shopee V2.",
          });
          break;
        }

        for (const o of listRes.data.order_list ?? []) {
          if (o.order_sn) orderSns.push(o.order_sn);
        }
        if (!listRes.data.more || !listRes.data.next_cursor) break;
        cursor = listRes.data.next_cursor;
      }
    }

    if (orderSns.length === 0) {
      accountsSynced++;
      continue;
    }

    const syntheticRows: Array<Record<string, string>> = [];
    for (let i = 0; i < orderSns.length; i += 50) {
      const chunk = orderSns.slice(i, i + 50);
      const detailRes = await shopeeShopGet<{ order_list?: Array<Record<string, any>> }>({
        config,
        apiPath: "/api/v2/order/get_order_detail",
        accessToken: token,
        shopId: account.seller_id,
        query: {
          order_sn_list: chunk.join(","),
          response_optional_fields:
            "item_list,buyer_username,cancel_reason,shipping_carrier,ship_by_date,pay_time",
        },
      });

      for (const ord of detailRes.data?.order_list ?? []) {
        const items = Array.isArray(ord.item_list) && ord.item_list.length > 0 ? ord.item_list : [{}];
        for (const it of items) {
          const qty = Number(it.model_quantity_purchased || 1);
          const price = Number(it.model_discounted_price ?? it.model_original_price ?? 0);
          syntheticRows.push({
            id_do_pedido: String(ord.order_sn),
            status_do_pedido: String(ord.order_status || "READY_TO_SHIP"),
            motivo_do_cancelamento: ord.cancel_reason ? String(ord.cancel_reason) : "",
            data_de_criacao_do_pedido: ord.create_time
              ? new Date(Number(ord.create_time) * 1000).toISOString()
              : new Date().toISOString(),
            data_prevista_de_envio: ord.ship_by_date
              ? new Date(Number(ord.ship_by_date) * 1000).toISOString()
              : "",
            id_do_produto: String(it.item_id || ord.order_sn),
            id_da_variacao: it.model_id ? String(it.model_id) : "",
            nome_da_variacao: it.model_name ? String(it.model_name) : "",
            sku_principal: String(it.model_sku || it.item_sku || ""),
            nome_do_produto: String(it.item_name || `Pedido Shopee ${ord.order_sn}`),
            quantidade: String(qty),
            subtotal_do_produto: String(round2(price * qty)),
            nome_de_usuario_comprador: String(ord.buyer_username || "Comprador Shopee"),
            opcao_de_envio: String(ord.shipping_carrier || "Shopee Xpress"),
          });
        }
      }
    }

    if (syntheticRows.length > 0) {
      ordersUpserted += await importShopeeOrdersRows(params.scope, account, syntheticRows);
    }
    accountsSynced++;
  }

  return { accountsSynced, ordersUpserted, errors };
}
