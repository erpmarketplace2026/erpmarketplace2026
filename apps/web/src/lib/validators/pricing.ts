import { z } from "zod";
import { Decimal } from "@/lib/pricing/decimal";

const decimalStringSchema = z
  .union([z.string(), z.number()])
  .transform((val) => String(val).trim().replace(",", "."))
  .refine(
    (val) => {
      try {
        Decimal.from(val);
        return true;
      } catch {
        return false;
      }
    },
    { message: "Informe um valor numérico decimal válido." }
  );

const nonNegativeDecimalSchema = decimalStringSchema.refine(
  (val) => Decimal.from(val).gte(Decimal.ZERO),
  { message: "O valor não pode ser negativo." }
);

const positiveDecimalSchema = decimalStringSchema.refine(
  (val) => Decimal.from(val).gt(Decimal.ZERO),
  { message: "O valor deve ser maior que zero." }
);

const pctPoints0To100Schema = decimalStringSchema.refine(
  (val) => {
    const d = Decimal.from(val);
    return d.gte(Decimal.ZERO) && d.lte(Decimal.HUNDRED);
  },
  { message: "O percentual deve estar entre 0% e 100%." }
);

const ratio0To1Schema = decimalStringSchema.refine(
  (val) => {
    const d = Decimal.from(val);
    return d.gte(Decimal.ZERO) && d.lte(Decimal.ONE);
  },
  { message: "A alíquota em razão decimal deve estar entre 0 e 1 (ex.: 0.0925 para 9,25%)." }
);

export const roundingModeEnumSchema = z.enum(
  ["none", "cents_90_up", "cents_90_nearest", "cents_99_up", "cents_99_nearest"],
  { errorMap: () => ({ message: "Modo de arredondamento psicológico inválido." }) }
);

export const updatePricingFeatureFlagSchema = z
  .object({
    module_enabled: z.boolean({ invalid_type_error: "O campo module_enabled deve ser booleano." }).optional(),
    semaphore_red_max_pct: pctPoints0To100Schema.optional(),
    semaphore_yellow_max_pct: pctPoints0To100Schema.optional(),
    stale_sync_threshold_hours: z
      .number({ invalid_type_error: "O limite de horas deve ser numérico." })
      .int("O limite de horas deve ser inteiro.")
      .min(1, "O limite mínimo é de 1 hora.")
      .max(8760, "O limite máximo é de 8760 horas.")
      .optional(),
    default_rounding_mode: roundingModeEnumSchema.optional(),
  })
  .refine(
    (d) => {
      if (d.semaphore_red_max_pct && d.semaphore_yellow_max_pct) {
        return Decimal.from(d.semaphore_yellow_max_pct).gte(d.semaphore_red_max_pct);
      }
      return true;
    },
    {
      message: "O limite amarelo do semáforo deve ser maior ou igual ao limite vermelho.",
    }
  );

export const listPricingListingsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  pageSize: z.coerce.number().int().min(1).max(200).default(50),
  store: z.string().max(120).optional().default("all"),
  platform: z.enum(["all", "mercadolivre", "shopee"]).optional().default("all"),
  q: z.string().max(120).optional().default(""),
  sku: z.string().max(80).optional().default(""),
  semaphore: z
    .enum(["all", "green", "yellow", "red", "loss", "pending"])
    .optional()
    .default("all"),
  marginAlert: z
    .enum(["all", "below_target", "above_target", "any_alert"])
    .optional()
    .default("all"),
  onlyPending: z
    .enum(["true", "false", "1", "0", ""])
    .optional()
    .transform((v) => v === "true" || v === "1"),
  profileId: z.string().uuid("ID de perfil inválido.").optional(),
});

export const valueOriginEnumSchema = z.enum([
  "api_ml",
  "ml_derived_estimate",
  "ml_live_quote_readonly",
  "shopee_store_rule",
  "shopee_orders_avg_reference",
  "manual",
  "simulation_override",
  "protheus",
  "erp_product_computed",
  "erp_kit_weighted",
  "profile_default",
]);

export const runSimulationBodySchema = z
  .object({
    canonicalListingKey: z.string().min(5, "Identidade canônica do anúncio inválida.").max(255),
    platform: z.enum(["mercadolivre", "shopee"], {
      errorMap: () => ({ message: "Marketplace inválido (use mercadolivre ou shopee)." }),
    }),
    sellerId: z.string().min(1, "Identificador da loja (sellerId) é obrigatório.").max(80),
    externalItemId: z.string().min(1, "ID externo do anúncio é obrigatório.").max(120),
    externalVariationId: z.string().min(1).max(120).optional().default("root"),
    internalProductId: z.string().uuid("ID do produto interno inválido.").nullable().optional(),
    profileId: z.string().uuid("Selecione um perfil de precificação válido."),
    mode: z.enum(["price_to_margin", "margin_to_price"], {
      errorMap: () => ({ message: "Modo de cálculo inválido." }),
    }),
    priceRs: positiveDecimalSchema.optional(),
    targetMarginPctPoints: decimalStringSchema.optional(),
    psychologicalRounding: roundingModeEnumSchema.optional(),
    currentListingPriceRs: nonNegativeDecimalSchema.nullable().optional(),
    costRs: positiveDecimalSchema,
    costOrigin: valueOriginEnumSchema.optional(),
    ipiPctPoints: pctPoints0To100Schema,
    ipiOrigin: valueOriginEnumSchema.optional(),
    marketplace: z.object({
      commissionPctPoints: pctPoints0To100Schema,
      commissionOrigin: valueOriginEnumSchema.optional(),
      commissionUpdatedAt: z.string().nullable().optional(),
      fixedFeeRs: nonNegativeDecimalSchema.optional().default("0"),
      fixedFeeOrigin: valueOriginEnumSchema.optional(),
      sellerShippingRs: nonNegativeDecimalSchema.optional().default("0"),
      shippingOrigin: valueOriginEnumSchema.optional(),
      marketplaceRebateRs: nonNegativeDecimalSchema.optional().default("0"),
      rebateOrigin: valueOriginEnumSchema.optional(),
      listingType: z.enum(["classic", "premium", "any"]).optional(),
      weightGrams: z.number().nonnegative().nullable().optional(),
      freeShipping: z.boolean().nullable().optional(),
      lastSyncedAt: z.string().nullable().optional(),
    }),
    useExactMarketplaceInputs: z.boolean().optional().default(false),
    saveSnapshot: z.boolean().optional().default(false),
    persistSelectedProfileOnListing: z.boolean().optional().default(false),
    notes: z.string().max(500, "Observação excede 500 caracteres.").nullable().optional(),
  })
  .superRefine((data, ctx) => {
    if (data.mode === "price_to_margin" && !data.priceRs) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["priceRs"],
        message: "Informe o preço de venda (R$) para calcular a margem.",
      });
    }
    if (data.mode === "margin_to_price" && data.targetMarginPctPoints === undefined) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["targetMarginPctPoints"],
        message: "Informe a margem desejada (%) para calcular o preço necessário.",
      });
    }
  });

export const saveListingTargetMarginBodySchema = z.object({
  canonicalListingKey: z
    .string()
    .min(5, "Identidade canônica do anúncio inválida.")
    .max(255),
  platform: z.enum(["mercadolivre", "shopee"]),
  sellerId: z.string().min(1).max(80),
  externalItemId: z.string().min(1).max(120),
  externalVariationId: z.string().min(1).max(120).optional().default("root"),
  targetMarginPctPoints: z
    .union([z.string(), z.number(), z.null()])
    .optional()
    .transform((v) => {
      if (v === null || v === undefined) return null;
      const s = String(v).trim().replace(",", ".");
      if (s === "") return null;
      const n = Number(s);
      if (!Number.isFinite(n) || n < 0 || n >= 100) {
        throw new Error("Meta de margem deve estar entre 0% e 99,99%.");
      }
      return n.toFixed(2);
    }),
  targetMarginHighDeltaPct: z
    .union([z.string(), z.number()])
    .optional()
    .default("5.00")
    .transform((v) => {
      const s = String(v).trim().replace(",", ".");
      const n = Number(s);
      if (!Number.isFinite(n) || n < 0.5 || n > 100) {
        throw new Error("Tolerância de margem alta deve estar entre 0,5% e 100%.");
      }
      return n.toFixed(2);
    }),
});

export const profileParametersSchema = z.object({
  pisCofinsEntrada: ratio0To1Schema,
  pisCofinsVenda: ratio0To1Schema,
  icmsEntrada: ratio0To1Schema,
  icmsVenda: ratio0To1Schema,
  creditoPresumidoIcms: ratio0To1Schema.nullable(),
  creditoPresumidoTipo: z.enum([
    "percentual_do_icms_venda",
    "pontos_percentuais_sobre_venda_sem_ipi",
    "none",
  ]),
  difalMedia: ratio0To1Schema,
  customParams: z
    .record(
      z.string(),
      z.object({
        value: decimalStringSchema,
        unit: z.enum(["BRL", "RATIO", "SCALAR"]),
        label: z.string().min(1).max(120),
      })
    )
    .optional(),
});

export const saveProfileDraftBodySchema = z.object({
  duplicateFromProfileId: z.string().uuid("ID do perfil de origem inválido.").optional(),
  slug: z.string().min(2).max(80).optional(),
  name: z
    .string()
    .min(2, "O nome do perfil deve ter ao menos 2 caracteres.")
    .max(160, "O nome do perfil excede 160 caracteres."),
  description: z.string().max(500).nullable().optional(),
  family: z.enum(["ttd_478", "cs", "custom"]),
  costType: z.enum(["compra_antes_dos_creditos", "com_credito", "liquido"]),
  ipiType: z.enum(["entrada", "saida"]),
  formulaVersionId: z.string().uuid("ID da versão de fórmula inválido.").nullable().optional(),
  parameters: profileParametersSchema,
  validFrom: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Data inicial inválida (use AAAA-MM-DD).")
    .nullable()
    .optional(),
  validTo: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Data final inválida (use AAAA-MM-DD).")
    .nullable()
    .optional(),
  changeNotes: z.string().max(500).nullable().optional(),
  publishImmediately: z.boolean().optional().default(false),
  previewConfirmed: z.boolean().optional().default(false),
});

export const manageProfileActionSchema = z.object({
  action: z.enum(["publish_draft", "activate", "deactivate", "rollback_to_version"], {
    errorMap: () => ({ message: "Ação de gerenciamento do perfil inválida." }),
  }),
  targetVersionId: z.string().uuid("ID da versão alvo inválido.").optional(),
  previewConfirmed: z.boolean().optional().default(false),
});

export const formulaStepSchema = z.object({
  id: z
    .string()
    .min(1, "O identificador do passo é obrigatório.")
    .max(64)
    .regex(/^[a-zA-Z_][a-zA-Z0-9_]*$/, "Use apenas letras, números e sublinhado no identificador do passo."),
  label: z.string().min(1, "O rótulo do passo é obrigatório.").max(140),
  expression: z
    .string()
    .min(1, "A expressão da fórmula não pode estar vazia.")
    .max(2000, "A expressão excede o limite de 2000 caracteres."),
  unit: z.enum(["BRL", "RATIO", "SCALAR"]),
  category: z
    .enum([
      "price",
      "cost",
      "tax_credit",
      "tax_sale",
      "marketplace_fee",
      "shipping",
      "rebate",
      "net_revenue",
      "margin",
    ])
    .optional(),
});

export const formulaOutputsSchema = z.object({
  custo_base: z.string().min(1, "Informe o passo de saída para custo_base."),
  imposto_venda: z.string().min(1, "Informe o passo de saída para imposto_venda."),
  receita_liquida: z.string().min(1, "Informe o passo de saída para receita_liquida."),
  margem_rs: z.string().min(1, "Informe o passo de saída para margem_rs."),
  margem_pct: z.string().min(1, "Informe o passo de saída para margem_pct."),
});

export const saveFormulaDraftBodySchema = z.object({
  slug: z.string().min(2).max(80).optional(),
  name: z
    .string()
    .min(2, "O nome da fórmula deve ter ao menos 2 caracteres.")
    .max(160, "O nome da fórmula excede 160 caracteres."),
  description: z.string().max(500).nullable().optional(),
  familyHint: z.enum(["ttd_478", "cs", "custom"]).optional().default("custom"),
  steps: z.array(formulaStepSchema).min(1, "Adicione ao menos um passo na fórmula.").max(40),
  outputs: formulaOutputsSchema,
  reversePriceExpression: z.string().max(2000).nullable().optional(),
  changeNotes: z.string().max(500).nullable().optional(),
  publishImmediately: z.boolean().optional().default(false),
  previewConfirmed: z.boolean().optional().default(false),
});

export const previewFormulaBodySchema = z.object({
  previousFormulaVersionId: z.string().uuid().nullable().optional(),
  steps: z.array(formulaStepSchema).min(1).max(40),
  outputs: formulaOutputsSchema,
  reversePriceExpression: z.string().max(2000).nullable().optional(),
  customCases: z
    .array(
      z.object({
        name: z.string().min(1).max(120),
        profileSlug: z.string().optional(),
        costRs: positiveDecimalSchema,
        ipiPctPoints: pctPoints0To100Schema,
        priceRs: positiveDecimalSchema,
        commissionPctPoints: pctPoints0To100Schema,
        fixedFeeRs: nonNegativeDecimalSchema.optional(),
        shippingRs: nonNegativeDecimalSchema.optional(),
      })
    )
    .max(20)
    .optional(),
});

export const manageFormulaActionSchema = z.object({
  action: z.enum(["publish_draft", "activate", "deactivate"]),
  draftVersionId: z.string().uuid().optional(),
  previewConfirmed: z.boolean().optional().default(false),
});

export const upsertFeeRuleBodySchema = z.object({
  platform: z.enum(["mercadolivre", "shopee"]),
  sellerId: z.string().max(80).optional().default(""),
  name: z.string().min(2, "Informe um nome para a regra de taxas.").max(160),
  tiers: z
    .array(
      z.object({
        id: z.string().min(1).max(64),
        label: z.string().min(1).max(160),
        minPrice: nonNegativeDecimalSchema,
        maxPrice: positiveDecimalSchema.nullable(),
        maxWeightGrams: z.number().positive().nullable().optional(),
        listingType: z.enum(["classic", "premium", "any"]).optional(),
        commissionPctPoints: pctPoints0To100Schema.nullable().optional(),
        fixedFeeRs: nonNegativeDecimalSchema,
        commissionCapRs: positiveDecimalSchema.nullable().optional(),
        sellerShippingRs: nonNegativeDecimalSchema.nullable().optional(),
        freeShippingMandatory: z.boolean().optional(),
      })
    )
    .min(1, "Informe ao menos uma faixa de preço.")
    .max(30),
});

export const saveSkuCostBodySchema = z.object({
  target: z.enum(["product", "listing_override", "resolve_protheus_divergence"], {
    errorMap: () => ({ message: "Destino de atualização de custo inválido." }),
  }),
  productId: z.string().uuid("ID do produto interno inválido.").optional(),
  canonicalListingKey: z.string().min(5).max(255).optional(),
  platform: z.enum(["mercadolivre", "shopee"]).optional(),
  sellerId: z.string().min(1).max(80).optional(),
  externalItemId: z.string().min(1).max(120).optional(),
  externalVariationId: z.string().min(1).max(120).optional(),
  costRs: positiveDecimalSchema.nullable().optional(),
  ipiPctPoints: pctPoints0To100Schema.nullable().optional(),
  defaultProfileId: z.string().uuid("ID de perfil inválido.").nullable().optional(),
  manualRebateRs: nonNegativeDecimalSchema.nullable().optional(),
  preferredPriceMode: z.enum(["active_promo", "base_full"]).optional(),
  divergenceResolution: z.enum(["keep_manual", "accept_protheus"]).optional(),
});

export const codeLinkActionBodySchema = z.object({
  action: z.enum(["confirm", "reject"], {
    errorMap: () => ({ message: "Ação inválida (use confirm ou reject)." }),
  }),
  internalProductId: z.string().uuid("ID do produto interno inválido."),
  externalSystem: z.enum(["protheus", "mercadolivre_sku", "shopee_sku"], {
    errorMap: () => ({ message: "Sistema externo inválido." }),
  }),
  sellerId: z.string().max(80).optional().default(""),
  externalCode: z
    .string()
    .min(1, "O código externo não pode estar vazio.")
    .max(160, "O código externo excede 160 caracteres."),
  canonicalListingKey: z.string().max(255).nullable().optional(),
  matchReason: z
    .enum([
      "exact_sku",
      "ean",
      "similar_code",
      "similar_title",
      "spreadsheet_import",
      "existing_erp_link",
      "manual",
    ])
    .optional(),
  notes: z.string().max(500).nullable().optional(),
});

export const mlReadOnlyQuoteQuerySchema = z.object({
  canonicalListingKey: z.string().min(5, "Identidade canônica do anúncio obrigatória.").max(255),
  sellerId: z.string().min(1, "sellerId da conta Mercado Livre é obrigatório.").max(80),
  externalItemId: z
    .string()
    .regex(/^MLB-?\d+$/i, "ID do anúncio Mercado Livre inválido (esperado MLB...)."),
  simulatedPriceRs: positiveDecimalSchema,
  listingType: z.enum(["classic", "premium"]).optional().default("classic"),
  categoryId: z.string().max(40).optional(),
  freeShipping: z
    .enum(["true", "false", "1", "0", ""])
    .optional()
    .transform((v) => v === "true" || v === "1"),
});
