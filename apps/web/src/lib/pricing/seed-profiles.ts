import type {
  MarketplaceFeeRuleSet,
  PricingFormulaDefinition,
  PricingProfileDefinition,
  PricingProfileParameters,
} from "./types";

/**
 * Fórmulas padrão da empresa expressas também como AST versionável, permitindo que o usuário
 * duplique ou edite qualquer fórmula pela interface na Fase 4 mantendo rastreabilidade total.
 */
export const SEED_PRICING_FORMULAS: readonly PricingFormulaDefinition[] = [
  {
    id: "formula-ttd-478-v1",
    slug: "ttd_478_padrao",
    name: "Fórmula Padrão Família TTD 478",
    versionNumber: 1,
    status: "published",
    isSystemDefault: true,
    steps: [
      {
        id: "preco_com_ipi",
        label: "Custo com IPI de entrada",
        expression: "custo * (1 + ipi_entrada)",
        unit: "BRL",
        category: "cost",
      },
      {
        id: "icms_entrada_rs",
        label: "Crédito ICMS de entrada",
        expression: "custo * icms_entrada",
        unit: "BRL",
        category: "tax_credit",
      },
      {
        id: "pis_entrada_rs",
        label: "Crédito PIS/COFINS de entrada",
        expression: "(custo - icms_entrada_rs) * pis_cofins_entrada",
        unit: "BRL",
        category: "tax_credit",
      },
      {
        id: "custo_com_credito",
        label: "Custo com crédito",
        expression: "preco_com_ipi - icms_entrada_rs - pis_entrada_rs",
        unit: "BRL",
        category: "cost",
      },
      {
        id: "icms_venda_rs",
        label: "ICMS de venda bruto",
        expression: "preco * icms_venda",
        unit: "BRL",
        category: "tax_sale",
      },
      {
        id: "pis_venda_rs",
        label: "PIS/COFINS sobre venda",
        expression: "(preco - icms_venda_rs) * pis_cofins_venda",
        unit: "BRL",
        category: "tax_sale",
      },
      {
        id: "icms_efetivo_rs",
        label: "ICMS efetivo após crédito presumido",
        expression: "icms_venda_rs * (1 - credito_presumido)",
        unit: "BRL",
        category: "tax_sale",
      },
      {
        id: "difal_rs",
        label: "Difal média estimada",
        expression: "preco * difal_media",
        unit: "BRL",
        category: "tax_sale",
      },
      {
        id: "imposto_venda",
        label: "Imposto total da venda",
        expression: "pis_venda_rs + icms_efetivo_rs + difal_rs + icms_entrada_rs",
        unit: "BRL",
        category: "tax_sale",
      },
      {
        id: "comissao_marketplace_rs",
        label: "Comissão do marketplace",
        expression: "preco * taxa_marketplace",
        unit: "BRL",
        category: "marketplace_fee",
      },
      {
        id: "receita_liquida",
        label: "Receita líquida",
        expression:
          "preco - imposto_venda - comissao_marketplace_rs - taxa_fixa_rs - frete_vendedor + retorno_marketplace_rs",
        unit: "BRL",
        category: "net_revenue",
      },
      {
        id: "margem_rs",
        label: "Margem de contribuição (R$)",
        expression: "receita_liquida - custo_com_credito",
        unit: "BRL",
        category: "margin",
      },
      {
        id: "margem_pct",
        label: "Margem de contribuição (% sobre receita líquida)",
        expression: "if(receita_liquida > 0, margem_rs / receita_liquida, 0)",
        unit: "RATIO",
        category: "margin",
      },
    ],
    outputs: {
      custo_base: "custo_com_credito",
      imposto_venda: "imposto_venda",
      receita_liquida: "receita_liquida",
      margem_rs: "margem_rs",
      margem_pct: "margem_pct",
    },
    reversePriceExpression:
      "((custo_com_credito / (1 - margem_desejada)) + icms_entrada_rs + taxa_fixa_rs + frete_vendedor - retorno_marketplace_rs) / (1 - ((1 - icms_venda) * pis_cofins_venda + icms_venda * (1 - credito_presumido) + difal_media) - taxa_marketplace)",
  },
  {
    id: "formula-cs-fabricado-v1",
    slug: "cs_fabricado_padrao",
    name: "Fórmula Padrão Família CS (Fabricado Sem PPB)",
    versionNumber: 1,
    status: "published",
    isSystemDefault: true,
    steps: [
      {
        id: "venda_sem_ipi",
        label: "Venda sem IPI de saída",
        expression: "preco * (1 - ipi_saida)",
        unit: "BRL",
        category: "price",
      },
      {
        id: "icms_rs",
        label: "ICMS sobre venda sem IPI",
        expression: "venda_sem_ipi * icms_venda",
        unit: "BRL",
        category: "tax_sale",
      },
      {
        id: "pis_rs",
        label: "PIS/COFINS sobre venda sem IPI",
        expression: "(venda_sem_ipi - icms_rs) * pis_cofins_venda",
        unit: "BRL",
        category: "tax_sale",
      },
      {
        id: "difal_rs",
        label: "Difal média sobre venda sem IPI",
        expression: "venda_sem_ipi * difal_media",
        unit: "BRL",
        category: "tax_sale",
      },
      {
        id: "imposto_venda",
        label: "Imposto total da venda",
        expression: "icms_rs + pis_rs + difal_rs",
        unit: "BRL",
        category: "tax_sale",
      },
      {
        id: "comissao_marketplace_rs",
        label: "Comissão do marketplace (sobre preço cheio)",
        expression: "preco * taxa_marketplace",
        unit: "BRL",
        category: "marketplace_fee",
      },
      {
        id: "receita_liquida",
        label: "Receita líquida",
        expression:
          "venda_sem_ipi - imposto_venda - comissao_marketplace_rs - taxa_fixa_rs - frete_vendedor + retorno_marketplace_rs",
        unit: "BRL",
        category: "net_revenue",
      },
      {
        id: "margem_rs",
        label: "Margem de contribuição (R$)",
        expression: "receita_liquida - custo",
        unit: "BRL",
        category: "margin",
      },
      {
        id: "margem_pct",
        label: "Margem de contribuição (% sobre receita líquida)",
        expression: "if(receita_liquida > 0, margem_rs / receita_liquida, 0)",
        unit: "RATIO",
        category: "margin",
      },
    ],
    outputs: {
      custo_base: "custo",
      imposto_venda: "imposto_venda",
      receita_liquida: "receita_liquida",
      margem_rs: "margem_rs",
      margem_pct: "margem_pct",
    },
    reversePriceExpression:
      "((custo / (1 - margem_desejada)) + taxa_fixa_rs + frete_vendedor - retorno_marketplace_rs) / ((1 - ipi_saida) * (1 - (icms_venda + (1 - icms_venda) * pis_cofins_venda + difal_media)) - taxa_marketplace)",
  },
  {
    id: "formula-cs-importado-v1",
    slug: "cs_importado_padrao",
    name: "Fórmula Padrão Família CS (Importado / Painel Solar)",
    versionNumber: 1,
    status: "published",
    isSystemDefault: true,
    steps: [
      {
        id: "venda_sem_ipi",
        label: "Venda sem IPI de saída",
        expression: "preco * (1 - ipi_saida)",
        unit: "BRL",
        category: "price",
      },
      {
        id: "icms_rs",
        label: "ICMS sobre venda sem IPI",
        expression: "venda_sem_ipi * icms_venda",
        unit: "BRL",
        category: "tax_sale",
      },
      {
        id: "pis_rs",
        label: "PIS/COFINS sobre venda sem IPI",
        expression: "(venda_sem_ipi - icms_rs) * pis_cofins_venda",
        unit: "BRL",
        category: "tax_sale",
      },
      {
        id: "icms_liquido_presumido_rs",
        label: "ICMS líquido de crédito presumido (p.p.)",
        expression: "icms_rs - (venda_sem_ipi * credito_presumido)",
        unit: "BRL",
        category: "tax_sale",
      },
      {
        id: "imposto_venda",
        label: "Imposto total da venda",
        expression: "pis_rs + icms_liquido_presumido_rs",
        unit: "BRL",
        category: "tax_sale",
      },
      {
        id: "comissao_marketplace_rs",
        label: "Comissão do marketplace (sobre preço cheio)",
        expression: "preco * taxa_marketplace",
        unit: "BRL",
        category: "marketplace_fee",
      },
      {
        id: "receita_liquida",
        label: "Receita líquida",
        expression:
          "venda_sem_ipi - imposto_venda - comissao_marketplace_rs - taxa_fixa_rs - frete_vendedor + retorno_marketplace_rs",
        unit: "BRL",
        category: "net_revenue",
      },
      {
        id: "margem_rs",
        label: "Margem de contribuição (R$)",
        expression: "receita_liquida - custo",
        unit: "BRL",
        category: "margin",
      },
      {
        id: "margem_pct",
        label: "Margem de contribuição (% sobre receita líquida)",
        expression: "if(receita_liquida > 0, margem_rs / receita_liquida, 0)",
        unit: "RATIO",
        category: "margin",
      },
    ],
    outputs: {
      custo_base: "custo",
      imposto_venda: "imposto_venda",
      receita_liquida: "receita_liquida",
      margem_rs: "margem_rs",
      margem_pct: "margem_pct",
    },
    reversePriceExpression:
      "((custo / (1 - margem_desejada)) + taxa_fixa_rs + frete_vendedor - retorno_marketplace_rs) / ((1 - ipi_saida) * (1 - ((1 - icms_venda) * pis_cofins_venda + (icms_venda - credito_presumido))) - taxa_marketplace)",
  },
];

/**
 * Os 7 perfis oficiais extraídos de `docs/precificacao/03-perfis-precificacao.json`.
 * Valores armazenados exclusivamente como strings decimais canônicas (razão `0..1`).
 */
export const SEED_PRICING_PROFILES: readonly PricingProfileDefinition[] = [
  {
    id: "seed-profile-dropshipping",
    slug: "dropshipping",
    name: "Dropshipping",
    description: "Família TTD 478 — Dropshipping (ICMS ent. 4%, ICMS venda 4%, Créd. 75%, Difal 15,5%)",
    versionNumber: 1,
    family: "ttd_478",
    costType: "compra_antes_dos_creditos",
    ipiType: "entrada",
    formulaVersionId: "formula-ttd-478-v1",
    isSystemDefault: true,
    isActive: true,
    parameters: {
      pisCofinsEntrada: "0.0925",
      pisCofinsVenda: "0.0925",
      icmsEntrada: "0.04",
      icmsVenda: "0.04",
      creditoPresumidoIcms: "0.75",
      creditoPresumidoTipo: "percentual_do_icms_venda",
      difalMedia: "0.155",
    },
  },
  {
    id: "seed-profile-nacional-revenda",
    slug: "nacional_revenda",
    name: "Nacional Revenda",
    description: "Família TTD 478 — Nacional Revenda (ICMS ent. 12%, ICMS venda 9,5%, Créd. 77,38%, Difal 10%)",
    versionNumber: 1,
    family: "ttd_478",
    costType: "compra_antes_dos_creditos",
    ipiType: "entrada",
    formulaVersionId: "formula-ttd-478-v1",
    isSystemDefault: true,
    isActive: true,
    parameters: {
      pisCofinsEntrada: "0.0925",
      pisCofinsVenda: "0.0925",
      icmsEntrada: "0.12",
      icmsVenda: "0.095",
      creditoPresumidoIcms: "0.7738",
      creditoPresumidoTipo: "percentual_do_icms_venda",
      difalMedia: "0.10",
    },
  },
  {
    id: "seed-profile-simples-nacional",
    slug: "simples_nacional",
    name: "Simples Nacional",
    description: "Família TTD 478 — Compra de fornecedor Simples Nacional (ICMS ent. 0%, ICMS venda 9,5%, Créd. 77,38%, Difal 10%)",
    versionNumber: 1,
    family: "ttd_478",
    costType: "compra_antes_dos_creditos",
    ipiType: "entrada",
    formulaVersionId: "formula-ttd-478-v1",
    isSystemDefault: true,
    isActive: true,
    parameters: {
      pisCofinsEntrada: "0.0925",
      pisCofinsVenda: "0.0925",
      icmsEntrada: "0.00",
      icmsVenda: "0.095",
      creditoPresumidoIcms: "0.7738",
      creditoPresumidoTipo: "percentual_do_icms_venda",
      difalMedia: "0.10",
    },
  },
  {
    id: "seed-profile-importado-por-terceiro",
    slug: "importado_por_terceiro",
    name: "Importado por terceiro",
    description: "Família TTD 478 — Importado adquirido no mercado interno (ICMS ent. 4%, ICMS venda 9,5%, Créd. 77,38%, Difal 10%)",
    versionNumber: 1,
    family: "ttd_478",
    costType: "compra_antes_dos_creditos",
    ipiType: "entrada",
    formulaVersionId: "formula-ttd-478-v1",
    isSystemDefault: true,
    isActive: true,
    parameters: {
      pisCofinsEntrada: "0.0925",
      pisCofinsVenda: "0.0925",
      icmsEntrada: "0.04",
      icmsVenda: "0.095",
      creditoPresumidoIcms: "0.7738",
      creditoPresumidoTipo: "percentual_do_icms_venda",
      difalMedia: "0.10",
    },
  },
  {
    id: "seed-profile-cs-fabricado-sem-ppb",
    slug: "cs_fabricado_sem_ppb",
    name: "CS Fabricado Sem PPB",
    description: "Família CS — Fabricação própria sem PPB (Custo c/ crédito, IPI saída, ICMS 9,5%, Difal 10%)",
    versionNumber: 1,
    family: "cs",
    costType: "com_credito",
    ipiType: "saida",
    formulaVersionId: "formula-cs-fabricado-v1",
    isSystemDefault: true,
    isActive: true,
    parameters: {
      pisCofinsEntrada: "0.0925",
      pisCofinsVenda: "0.0925",
      icmsEntrada: "0.00",
      icmsVenda: "0.095",
      creditoPresumidoIcms: null,
      creditoPresumidoTipo: "none",
      difalMedia: "0.10",
    },
  },
  {
    id: "seed-profile-cs-importado",
    slug: "cs_importado",
    name: "CS importado",
    description: "Família CS — Importação própria CS (Custo líquido, IPI saída, ICMS 4%, Créd. 3 p.p. sobre venda s/ IPI)",
    versionNumber: 1,
    family: "cs",
    costType: "liquido",
    ipiType: "saida",
    formulaVersionId: "formula-cs-importado-v1",
    isSystemDefault: true,
    isActive: true,
    parameters: {
      pisCofinsEntrada: "0.0925",
      pisCofinsVenda: "0.0925",
      icmsEntrada: "0.00",
      icmsVenda: "0.04",
      creditoPresumidoIcms: "0.03",
      creditoPresumidoTipo: "pontos_percentuais_sobre_venda_sem_ipi",
      difalMedia: "0.00",
    },
  },
  {
    id: "seed-profile-painel-solar-importado",
    slug: "painel_solar_importado",
    name: "Painel Solar Importado",
    description: "Família CS — Painel Solar Importado (Custo líquido, IPI saída, ICMS 0%, Créd. 0 p.p., PIS/COFINS 9,25%)",
    versionNumber: 1,
    family: "cs",
    costType: "liquido",
    ipiType: "saida",
    formulaVersionId: "formula-cs-importado-v1",
    isSystemDefault: true,
    isActive: true,
    parameters: {
      pisCofinsEntrada: "0.0925",
      pisCofinsVenda: "0.0925",
      icmsEntrada: "0.00",
      icmsVenda: "0.00",
      creditoPresumidoIcms: "0.00",
      creditoPresumidoTipo: "pontos_percentuais_sobre_venda_sem_ipi",
      difalMedia: "0.00",
    },
  },
];

export function getSeedProfileBySlug(slug: string): PricingProfileDefinition | undefined {
  const norm = slug.trim().toLowerCase();
  const found = SEED_PRICING_PROFILES.find((p) => p.slug === norm);
  return found ? structuredCloneProfile(found) : undefined;
}

export function getSeedFormulaBySlug(slug: string): PricingFormulaDefinition | undefined {
  const norm = slug.trim().toLowerCase();
  const found = SEED_PRICING_FORMULAS.find((f) => f.slug === norm);
  return found ? JSON.parse(JSON.stringify(found)) : undefined;
}

function structuredCloneProfile(profile: PricingProfileDefinition): PricingProfileDefinition {
  return JSON.parse(JSON.stringify(profile)) as PricingProfileDefinition;
}

/**
 * Gera uma NOVA versão imutável de um perfil existente (`versionNumber + 1`),
 * garantindo que o objeto/versão anterior jamais seja modificado em memória ou em snapshots antigos.
 */
export function createNextProfileVersion(
  previous: PricingProfileDefinition,
  updates: {
    name?: string;
    description?: string | null;
    parameters?: Partial<PricingProfileParameters>;
    formulaVersionId?: string | null;
    validFrom?: string | null;
    validTo?: string | null;
  }
): PricingProfileDefinition {
  const cloned = structuredCloneProfile(previous);
  return {
    ...cloned,
    name: updates.name !== undefined ? updates.name : cloned.name,
    description: updates.description !== undefined ? updates.description : cloned.description,
    versionNumber: cloned.versionNumber + 1,
    formulaVersionId:
      updates.formulaVersionId !== undefined ? updates.formulaVersionId : cloned.formulaVersionId,
    validFrom: updates.validFrom !== undefined ? updates.validFrom : cloned.validFrom,
    validTo: updates.validTo !== undefined ? updates.validTo : cloned.validTo,
    parameters: {
      ...cloned.parameters,
      ...(updates.parameters ?? {}),
    },
  };
}

/**
 * Duplica um perfil existente como um novo perfil independente (`versionNumber = 1`, `isSystemDefault = false`).
 */
export function duplicatePricingProfile(
  source: PricingProfileDefinition,
  newIdentity: { id: string; slug: string; name: string; description?: string | null }
): PricingProfileDefinition {
  const cloned = structuredCloneProfile(source);
  return {
    ...cloned,
    id: newIdentity.id,
    slug: newIdentity.slug,
    name: newIdentity.name,
    description: newIdentity.description ?? cloned.description,
    versionNumber: 1,
    isSystemDefault: false,
    isActive: true,
  };
}

/**
 * Templates iniciais configuráveis (editáveis por loja/organização no banco na Fase 3)
 * para estabilização de faixas de taxa fixa e frete no cálculo reverso.
 * NUNCA ficam fixos dentro do motor: são injetados como dados via `feeRuleSet`.
 */
export function createDefaultSeedMarketplaceFeeRules(): {
  mercadolivre: MarketplaceFeeRuleSet;
  shopee: MarketplaceFeeRuleSet;
} {
  return {
    mercadolivre: {
      id: "seed-fee-rules-ml",
      platform: "mercadolivre",
      name: "Tabela Configurável Mercado Livre (Faixas < R$ 79 e Frete Grátis >= R$ 79)",
      origin: "profile_default",
      tiers: [
        {
          id: "ml-under-79",
          label: "ML Abaixo de R$ 79,00 (Taxa Fixa R$ 6,00 | Sem Frete Grátis Obrigatório)",
          minPrice: "0.01",
          maxPrice: "79.00",
          listingType: "any",
          fixedFeeRs: "6.00",
          sellerShippingRs: "0.00",
          freeShippingMandatory: false,
        },
        {
          id: "ml-79-to-100",
          label: "ML R$ 79,00 a R$ 99,99 (Sem Taxa Fixa | Frete Grátis Obrigatório)",
          minPrice: "79.00",
          maxPrice: "100.00",
          listingType: "any",
          fixedFeeRs: "0.00",
          sellerShippingRs: "13.65",
          freeShippingMandatory: true,
        },
        {
          id: "ml-100-to-120",
          label: "ML R$ 100,00 a R$ 119,99 (Sem Taxa Fixa | Frete Grátis Obrigatório)",
          minPrice: "100.00",
          maxPrice: "120.00",
          listingType: "any",
          fixedFeeRs: "0.00",
          sellerShippingRs: "16.85",
          freeShippingMandatory: true,
        },
        {
          id: "ml-120-to-150",
          label: "ML R$ 120,00 a R$ 149,99 (Sem Taxa Fixa | Frete Grátis Obrigatório)",
          minPrice: "120.00",
          maxPrice: "150.00",
          listingType: "any",
          fixedFeeRs: "0.00",
          sellerShippingRs: "18.65",
          freeShippingMandatory: true,
        },
        {
          id: "ml-150-to-200",
          label: "ML R$ 150,00 a R$ 199,99 (Sem Taxa Fixa | Frete Grátis Obrigatório)",
          minPrice: "150.00",
          maxPrice: "200.00",
          listingType: "any",
          fixedFeeRs: "0.00",
          sellerShippingRs: "20.45",
          freeShippingMandatory: true,
        },
        {
          id: "ml-200-plus",
          label: "ML Acima de R$ 200,00 (Sem Taxa Fixa | Frete Grátis Obrigatório)",
          minPrice: "200.00",
          maxPrice: null,
          listingType: "any",
          fixedFeeRs: "0.00",
          sellerShippingRs: "22.45",
          freeShippingMandatory: true,
        },
      ],
    },
    shopee: {
      id: "seed-fee-rules-shopee",
      platform: "shopee",
      name: "Regra Padrão Shopee (Editável por Loja)",
      origin: "shopee_store_rule",
      tiers: [
        {
          id: "shopee-under-8",
          label: "Shopee Abaixo de R$ 8,00 (Comissão 20% + Taxa Fixa R$ 2,00)",
          minPrice: "0.01",
          maxPrice: "8.00",
          listingType: "any",
          commissionPctPoints: "20.00",
          fixedFeeRs: "2.00",
          sellerShippingRs: "0.00",
        },
        {
          id: "shopee-8-plus",
          label: "Shopee A partir de R$ 8,00 (Comissão 20% + Taxa Fixa R$ 4,00 por item)",
          minPrice: "8.00",
          maxPrice: null,
          listingType: "any",
          commissionPctPoints: "20.00",
          fixedFeeRs: "4.00",
          commissionCapRs: "104.00",
          sellerShippingRs: "0.00",
        },
      ],
    },
  };
}
