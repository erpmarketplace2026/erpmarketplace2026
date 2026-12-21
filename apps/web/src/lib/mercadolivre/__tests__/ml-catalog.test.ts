import assert from "node:assert/strict";
import test from "node:test";
import {
  detectHasWholesale,
  fetchItemsMultigetDetailed,
  normalizeCatalogHierarchy,
  type EnrichedMlItemData,
} from "../catalog-sync";
import { buildHierarchyFromNormalizedTables } from "../../catalogo/mlCatalogRepository";
import type {
  MlFamilyDbRow,
  MlSaleOptionDbRow,
  MlVariationDbRow,
} from "../../../types/ml-catalog";

function makeEnrichedItem(
  overrides: Partial<EnrichedMlItemData> & { id: string }
): EnrichedMlItemData {
  const { id, ...rest } = overrides;
  const basePrice = rest.basePrice ?? 100;
  const promoPrice = rest.promoPrice ?? null;
  const activePrice = promoPrice ?? basePrice;
  const saleFeeAmount = rest.saleFeeAmount ?? 12;
  const shippingCostAmount = rest.shippingCostAmount ?? 8;

  return {
    item: {
      id,
      title: "Película PPF Protetor Concha Maçaneta Ppf Transparente Brilho",
      family_id: "1366747239142353",
      family_name: "Película PPF Protetor Concha Maçaneta",
      user_product_id: "MLBU10001",
      listing_type_id: "gold_special",
      catalog_listing: false,
      available_quantity: 50,
      sold_quantity: 10,
      status: "active",
      permalink: `https://produto.mercadolivre.com.br/${id.replace(/^MLB/, "MLB-")}`,
      attributes: [{ id: "SELLER_SKU", value_name: "0411202611" }],
      ...(rest.item || {}),
    },
    basePrice,
    promoPrice,
    activePrice,
    hasWholesale: rest.hasWholesale ?? false,
    saleFeeAmount,
    saleFeePct: rest.saleFeePct ?? 12,
    shippingCostAmount,
    freeShipping: rest.freeShipping ?? false,
    shippingModeLabel: rest.shippingModeLabel ?? "Envio por conta do comprador",
    shippingLogisticType: rest.shippingLogisticType ?? "ml_coleta",
    netReceiveAmount:
      rest.netReceiveAmount ??
      Number((activePrice - saleFeeAmount - shippingCostAmount).toFixed(2)),
    visits7d: rest.visits7d ?? 0,
    sales7d: rest.sales7d ?? 0,
    sales30d: rest.sales30d ?? 0,
    units7d: rest.units7d ?? rest.sales7d ?? 0,
    units30d: rest.units30d ?? rest.sales30d ?? 0,
    conversionRate7d: rest.conversionRate7d ?? 0,
    healthScore: rest.healthScore ?? 76,
    pendingGoalsCount: rest.pendingGoalsCount ?? 2,
    recommendationTitle: rest.recommendationTitle ?? null,
    recommendationAction: rest.recommendationAction ?? null,
    recommendationButton: rest.recommendationButton ?? null,
    missingVideo: rest.missingVideo ?? false,
    experienceStatus: rest.experienceStatus ?? null,
    experienceColor: rest.experienceColor ?? null,
    experienceScore: rest.experienceScore ?? null,
  };
}

test("detectHasWholesale identifies User Products wholesale tag standard_price_by_quantity", () => {
  assert.equal(
    detectHasWholesale({
      id: "MLB1223408552",
      title: "Fechadura Eletroímã",
      tags: ["user_product_listing", "standard_price_by_quantity"],
    }),
    true
  );

  assert.equal(
    detectHasWholesale({
      id: "MLB4931628445",
      title: "04 Controle Acesso",
      tags: ["user_product_listing", "good_quality_thumbnail"],
    }),
    false
  );
});

test("normalizeCatalogHierarchy aligns mlbs_list 1:1 with sorted sale options and embeds extended parity fields", () => {
  const premiumItem = makeEnrichedItem({
    id: "MLB5930423604",
    item: {
      id: "MLB5930423604",
      title: "Fechadura Eletroímã Magnética Trava 150kg 12v + Suporte Cinza",
      family_id: "4463257461020088",
      family_name: "Fechadura Eletroímã Magnética Trava 150kg 12v + Suporte",
      user_product_id: "MLBU1402488164",
      listing_type_id: "gold_pro",
      available_quantity: 147,
      status: "active",
    },
    basePrice: 170.5,
    hasWholesale: true,
    saleFeeAmount: 28.13,
    shippingCostAmount: 21.35,
    freeShipping: true,
    shippingModeLabel: "Você oferece frete grátis",
    netReceiveAmount: 121.02,
    visits7d: 37,
    sales7d: 0,
    units7d: 0,
    sales30d: 2,
    conversionRate7d: 0,
    healthScore: 89,
    pendingGoalsCount: 1,
    recommendationTitle: "Ofereça envios no mesmo dia",
    recommendationButton: "Oferecer envio",
    experienceStatus: "Muito bem!",
    experienceColor: "green",
    experienceScore: 100,
  });

  const classicItem = makeEnrichedItem({
    id: "MLB1223408552",
    item: {
      id: "MLB1223408552",
      title: "Fechadura Eletroímã Magnética Trava 150kg 12v + Suporte Cinza",
      family_id: "4463257461020088",
      family_name: "Fechadura Eletroímã Magnética Trava 150kg 12v + Suporte",
      user_product_id: "MLBU1402488164",
      listing_type_id: "gold_special",
      available_quantity: 147,
      status: "active",
    },
    basePrice: 159.6,
    hasWholesale: true,
    saleFeeAmount: 18.35,
    shippingCostAmount: 21.35,
    freeShipping: true,
    shippingModeLabel: "Você oferece frete grátis",
    netReceiveAmount: 119.9,
    visits7d: 411,
    sales7d: 10,
    units7d: 19,
    sales30d: 15,
    conversionRate7d: 2.43,
    healthScore: 89,
    pendingGoalsCount: 1,
    recommendationTitle: "Ofereça envios no mesmo dia",
    recommendationButton: "Oferecer envio",
    experienceStatus: "Muito bem!",
    experienceColor: "green",
    experienceScore: 100,
  });

  const batch = normalizeCatalogHierarchy([premiumItem, classicItem]);

  assert.equal(batch.families.length, 1);
  assert.equal(batch.variations.length, 1);
  assert.equal(batch.saleOptions.length, 2);
  assert.equal(batch.variations[0].available_quantity, 147);
  assert.equal(batch.variations[0].variation_name, "Cinza");

  assert.equal(batch.saleOptions[0].item_id, "MLB1223408552");
  assert.equal(batch.saleOptions[0].sales_7d, 10);
  assert.equal(batch.saleOptions[0].units_7d, 19);
  assert.equal(batch.saleOptions[1].item_id, "MLB5930423604");

  assert.equal(batch.variations[0].mlbs_list[0].units_7d, 19);
  assert.equal(batch.variations[0].mlbs_list[0].experience_status, "Muito bem!");
});

test("buildHierarchyFromNormalizedTables aggregates stock only from Level 2, marks isSingleVariation and reads mlbs_list fallback", () => {
  const now = "2026-12-01T12:00:00.000Z";
  const dbFamilies: MlFamilyDbRow[] = [
    {
      family_id: "749005687310866",
      seller_id: "425967876",
      is_official_family_id: true,
      title: "04 Controle Acesso Terminal Facial Ds-k1t673dx Hikvision",
      thumbnail_url: null,
      status: "active",
      last_synced_at: now,
    },
  ];

  const dbVariations: MlVariationDbRow[] = [
    {
      user_product_id: "MLBU4406994416",
      family_id: "749005687310866",
      seller_id: "425967876",
      variation_name: "04 Controle Acesso Terminal Facial Ds-k1t673dx Hikvision",
      sku: "7897132852262",
      thumbnail_url: null,
      available_quantity: 5,
      mlbs_list: [
        {
          item_id: "MLB4931628445",
          clean_digits: "4931628445",
          permalink: "https://produto.mercadolivre.com.br/MLB-4931628445",
          listing_type_id: "gold_special",
          channel_label: "Clássico",
          catalog_listing: false,
          status: "active",
          missing_video: true,
          experience_status: "Muito bem!",
          experience_color: "green",
          recommendation_button: "Adicionar preços de atacado",
        },
      ],
      last_synced_at: now,
    },
  ];

  const dbOptions: MlSaleOptionDbRow[] = [
    {
      item_id: "MLB4931628445",
      user_product_id: "MLBU4406994416",
      family_id: "749005687310866",
      seller_id: "425967876",
      title: "04 Controle Acesso Terminal Facial Ds-k1t673dx Hikvision",
      category_id: "MLB276631",
      listing_type_id: "gold_special",
      catalog_listing: false,
      catalog_product_id: null,
      has_wholesale: false,
      base_price: 7500,
      promo_price: null,
      active_price: 7500,
      sale_fee_amount: 900,
      sale_fee_pct: 12,
      shipping_cost_amount: 50.75,
      free_shipping: true,
      shipping_mode_label: "Frete grátis",
      shipping_logistic_type: "ml_coleta",
      net_receive_amount: 6549.25,
      visits_7d: 15,
      sales_7d: 0,
      sales_30d: 0,
      sold_quantity: 0,
      conversion_rate_7d: 0,
      health_score: 67,
      pending_goals_count: 3,
      recommendation_title: "Adicione preços de atacado",
      recommendation_action: "Venda em maior quantidade e pague menos custos.",
      status: "active",
      sub_status: null,
      permalink: "https://produto.mercadolivre.com.br/MLB-4931628445",
      thumbnail_url: null,
      last_synced_at: now,
    },
    {
      item_id: "MLB7229277902",
      user_product_id: "MLBU4406994416",
      family_id: "749005687310866",
      seller_id: "425967876",
      title: "04 Controle Acesso Terminal Facial Ds-k1t673dx Hikvision",
      category_id: "MLB276631",
      listing_type_id: "gold_pro",
      catalog_listing: false,
      catalog_product_id: null,
      has_wholesale: false,
      base_price: 8000,
      promo_price: null,
      active_price: 8000,
      sale_fee_amount: 1360,
      sale_fee_pct: 17,
      shipping_cost_amount: 50.75,
      free_shipping: true,
      shipping_mode_label: "Frete grátis",
      shipping_logistic_type: "ml_coleta",
      net_receive_amount: 6589.25,
      visits_7d: 1,
      sales_7d: 0,
      sales_30d: 0,
      sold_quantity: 0,
      conversion_rate_7d: 0,
      health_score: 67,
      pending_goals_count: 3,
      recommendation_title: "Adicione preços de atacado",
      recommendation_action: "Venda em maior quantidade e pague menos custos.",
      status: "active",
      sub_status: null,
      permalink: "https://produto.mercadolivre.com.br/MLB-7229277902",
      thumbnail_url: null,
      last_synced_at: now,
    },
  ];

  const { families, kpis } = buildHierarchyFromNormalizedTables(
    dbFamilies,
    dbVariations,
    dbOptions
  );

  assert.equal(families.length, 1);
  assert.equal(families[0].isSingleVariation, true);
  assert.equal(families[0].totalStock, 5);
  assert.equal(kpis.totalVisits7d, 16);
  assert.equal(families[0].variations[0].missingVideo, true);
  assert.equal(
    families[0].variations[0].sellingOptions[0].experienceStatus,
    "Muito bem!"
  );
  assert.equal(
    families[0].variations[0].sellingOptions[0].recommendationButton,
    "Adicionar preços de atacado"
  );
});

test("fetchItemsMultigetDetailed falls back to GET /items/{id} when multiget returns 403 ResourceDeprecated and separates closed vs failed IDs", async () => {
  const originalFetch = globalThis.fetch;
  const calls: string[] = [];

  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push(url);

    if (url.includes("/items?ids=")) {
      return new Response(
        JSON.stringify({
          error: "ResourceDeprecated",
          message: "Resource deprecated - client no longer allowed to consume this resource",
        }),
        { status: 403, headers: { "content-type": "application/json" } }
      );
    }

    if (url.includes("/items/MLB4931628445")) {
      return new Response(
        JSON.stringify({
          id: "MLB4931628445",
          title: "04 Controle Acesso Terminal Facial Hikvision",
          status: "active",
          price: 7500,
          available_quantity: 5,
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }

    if (url.includes("/items/MLB9999999991")) {
      return new Response(
        JSON.stringify({
          id: "MLB9999999991",
          title: "Anúncio Encerrado",
          status: "closed",
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      );
    }

    if (url.includes("/items/MLB9999999992")) {
      return new Response(JSON.stringify({ message: "Not found" }), {
        status: 404,
        headers: { "content-type": "application/json" },
      });
    }

    return new Response(JSON.stringify({ message: "Bad Gateway" }), {
      status: 502,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  try {
    const result = await fetchItemsMultigetDetailed(
      ["MLB4931628445", "MLB9999999991", "MLB9999999992", "MLB8888888888"],
      "test-token"
    );

    assert.equal(result.items.length, 1);
    assert.equal(result.items[0].id, "MLB4931628445");
    assert.deepEqual(
      result.closedIds.sort(),
      ["MLB9999999991", "MLB9999999992"].sort()
    );
    assert.deepEqual(result.failedIds, ["MLB8888888888"]);
    assert.ok(calls.some((u) => u.includes("/items?ids=")));
    assert.ok(calls.some((u) => u.includes("/items/MLB4931628445")));
  } finally {
    globalThis.fetch = originalFetch;
  }
});

