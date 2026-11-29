import assert from "node:assert/strict";
import test from "node:test";
import {
  buildCanonicalStoreKey,
  matchesStoreFilter,
  parseCanonicalStoreKey,
} from "../../stores/store-scope";
import { signShopeeV2Request } from "../../integrations/shopee/oauth";
import {
  parseLocalizedCurrency,
  parseShopeeReportDate,
  parseSpreadsheetBuffer,
} from "../spreadsheet-parser";
import { buildMercadoLivreHierarchy, type MyListingItem } from "../../catalogo/mlGroupingEngine";
import { getOfficialMlSaleCode } from "../../../components/vendas/formatters";
import { computeSalesDashboardAnalytics } from "../../mercadolivre/sales-analytics";
import type { MlSaleOrder } from "../../../types/ml-sales";

test("Isolamento estrito de pedidos entre Loja ML 1, Loja ML 2, Loja Shopee e Todas Agrupadas", () => {
  const accounts = [
    { platform: "mercadolivre" as const, seller_id: "111", account_name: "ML Matriz" },
    { platform: "mercadolivre" as const, seller_id: "222", account_name: "ML Filial" },
    { platform: "shopee" as const, seller_id: "999", account_name: "Shopee Oficial" },
  ];

  const sampleOrders = [
    { platform: "mercadolivre" as const, sellerId: "111", storeName: "ML Matriz", gross: 100 },
    { platform: "mercadolivre" as const, sellerId: "222", storeName: "ML Filial", gross: 250 },
    { platform: "shopee" as const, sellerId: "999", storeName: "Shopee Oficial", gross: 400 },
  ];

  const ml1Only = sampleOrders.filter((o) =>
    matchesStoreFilter({
      filterRaw: buildCanonicalStoreKey("mercadolivre", "111"),
      orderPlatform: o.platform,
      orderSellerId: o.sellerId,
      orderStoreName: o.storeName,
      accounts,
    })
  );
  assert.equal(ml1Only.length, 1);
  assert.equal(ml1Only[0].storeName, "ML Matriz");

  const ml2Only = sampleOrders.filter((o) =>
    matchesStoreFilter({
      filterRaw: "mercadolivre:222",
      orderPlatform: o.platform,
      orderSellerId: o.sellerId,
      orderStoreName: o.storeName,
      accounts,
    })
  );
  assert.equal(ml2Only.length, 1);
  assert.equal(ml2Only[0].storeName, "ML Filial");

  const shopeeOnly = sampleOrders.filter((o) =>
    matchesStoreFilter({
      filterRaw: "shopee:999",
      orderPlatform: o.platform,
      orderSellerId: o.sellerId,
      orderStoreName: o.storeName,
      accounts,
    })
  );
  assert.equal(shopeeOnly.length, 1);
  assert.equal(shopeeOnly[0].storeName, "Shopee Oficial");

  const allGrouped = sampleOrders.filter((o) =>
    matchesStoreFilter({
      filterRaw: "all",
      orderPlatform: o.platform,
      orderSellerId: o.sellerId,
      orderStoreName: o.storeName,
      accounts,
    })
  );
  assert.equal(allGrouped.length, 3);
});

test("Catálogo não mistura anúncios com mesmo título/SKU quando pertencem a lojas diferentes", () => {
  const baseItem = (overrides: Partial<MyListingItem>): MyListingItem => ({
    id: "id-1",
    sku: "PPF-FRONT-KIT",
    title: "Kit PPF Frontal Completo Película Regenerativa",
    price: 899.9,
    cost: 220,
    external_id: "MLB100001",
    platform: "mercadolivre",
    shipping: "ml_full",
    thumbnail: null,
    permalink: "https://produto.mercadolivre.com.br/MLB-100001",
    status: "active",
    available_quantity: 10,
    sold_quantity: 5,
    ...overrides,
  });

  const grouped = buildMercadoLivreHierarchy([
    baseItem({
      id: "ml-store1-item",
      external_id: "MLB1111111",
      platform: "mercadolivre",
      seller_id: "111",
      store_name: "ML Matriz",
    }),
    baseItem({
      id: "ml-store2-item",
      external_id: "MLB2222222",
      platform: "mercadolivre",
      seller_id: "222",
      store_name: "ML Filial",
    }),
    baseItem({
      id: "shp-store1-item",
      external_id: "999.777777",
      platform: "shopee",
      seller_id: "999",
      store_name: "Shopee Oficial",
    }),
  ]);

  assert.equal(grouped.length, 3, "Cada loja deve gerar sua própria família isolada");
  assert.deepEqual(
    grouped.map((g) => g.storeKey).sort(),
    ["mercadolivre:111", "mercadolivre:222", "shopee:999"]
  );
});

test("Parser de planilhas Shopee (.csv PT-BR), moedas, datas e código oficial de venda", () => {
  const csvSample = [
    "ID do pedido;Status do pedido;Data de criação do pedido;Nome do Produto;Número de referência SKU;Quantidade;Subtotal do produto;Taxa de comissão",
    "241129SHP991;Concluído;2026-11-28 14:35;Película PPF Farol;PPF-FAROL-01;2;R$ 199,80;R$ 39,96",
  ].join("\n");

  const parsed = parseSpreadsheetBuffer(Buffer.from(csvSample, "utf8"), "pedidos_shopee.csv");
  assert.equal(parsed.rows.length, 1);
  assert.equal(parsed.rows[0].id_do_pedido, "241129SHP991");
  assert.equal(parseLocalizedCurrency(parsed.rows[0].subtotal_do_produto), 199.8);
  assert.equal(parseLocalizedCurrency(parsed.rows[0].taxa_de_comissao), 39.96);

  const iso = parseShopeeReportDate(parsed.rows[0].data_de_criacao_do_pedido);
  assert.equal(iso, "2026-11-28T14:35:00.000-03:00");

  // Garante preservação do código de venda ML e exibição do order_sn na Shopee
  assert.equal(
    getOfficialMlSaleCode({ ml_order_id: 20001, ml_pack_id: 90001, external_order_code: null }),
    "90001"
  );
  assert.equal(
    getOfficialMlSaleCode({
      ml_order_id: 123,
      ml_pack_id: null,
      external_order_code: "241129SHP991",
    }),
    "241129SHP991"
  );
});

test("Assinatura oficial HMAC-SHA256 Shopee Open Platform V2 e consolidação financeira", () => {
  const sig = signShopeeV2Request({
    partnerId: 2001234,
    partnerKey: "test_partner_secret_key",
    apiPath: "/api/v2/shop/get_shop_info",
    timestamp: 1700000000,
    accessToken: "shp_access_tok",
    shopId: 987654,
  });
  assert.equal(sig.length, 64);
  assert.match(sig, /^[0-9a-f]{64}$/);

  const parsedKey = parseCanonicalStoreKey("shopee:987654");
  assert.equal(parsedKey.mode, "canonical");
  assert.equal(parsedKey.platform, "shopee");
  assert.equal(parsedKey.sellerId, "987654");

  const makeOrder = (overrides: Partial<MlSaleOrder>): MlSaleOrder => ({
    id: "00000000-0000-4000-8000-000000000001",
    organization_id: null,
    user_id: null,
    platform: "mercadolivre",
    store_key: "mercadolivre:111",
    ml_order_id: 1001,
    ml_pack_id: null,
    ml_shipment_id: null,
    ml_seller_id: "111",
    store_name: "ML Matriz",
    order_date: "2026-11-28T15:00:00.000-03:00",
    shipping_deadline: null,
    shipped_at: "2026-11-28T17:00:00.000-03:00",
    status: "delivered",
    cancellation_reason: null,
    mlb_id: "MLB1001",
    sku: "SKU-1",
    product_title: "Produto 1",
    product_thumbnail: null,
    permalink: null,
    quantity: 1,
    buyer_name: "Cliente",
    buyer_document: null,
    is_business_buyer: false,
    assigned_seller_id: null,
    verified_at: null,
    costs_manually_edited: false,
    gross_sale_amount: 200,
    ml_commission_pct: 16,
    ml_commission_amount: 32,
    ml_shipping_cost: 18,
    ml_promo_rebate: 0,
    mp_net_released: 150,
    mp_release_date: null,
    mp_release_status: "released",
    tax_pct: 4,
    tax_amount: 8,
    cost_material: 40,
    cost_packaging: 5,
    cost_logistics: 0,
    cost_printing: 0,
    cost_accessories_kit: 0,
    seller_transfer_profit: 150,
    net_operational_profit: 97,
    created_at: "2026-11-28T15:00:00.000Z",
    updated_at: "2026-11-28T15:00:00.000Z",
    ...overrides,
  });

  const consolidated = computeSalesDashboardAnalytics({
    filteredOrders: [
      makeOrder({ id: "00000000-0000-4000-8000-000000000001", gross_sale_amount: 200, net_operational_profit: 97 }),
      makeOrder({
        id: "00000000-0000-4000-8000-000000000002",
        platform: "shopee",
        store_key: "shopee:999",
        external_order_code: "241128SHP1",
        store_name: "Shopee Oficial",
        gross_sale_amount: 150,
        seller_transfer_profit: 120,
        net_operational_profit: 75,
      }),
    ],
    sellers: [],
    analysisMode: "order_date",
  });

  assert.equal(consolidated.kpis.valid_orders_count, 2);
  assert.equal(consolidated.kpis.gross_valid_sales, 350);
  assert.equal(consolidated.kpis.net_operational_profit_total, 172);
});
