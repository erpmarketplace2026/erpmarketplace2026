export interface TelegramProtheusInvoiceAlert {
  numeroNf: string;
  fornecedor: string;
  items: Array<{
    codigoMaterial: string;
    descricao: string;
    isNewCode: boolean;
    custoAnterior: number | null;
    custoAtual: number;
    variacaoCustoPct: number | null;
    ipiAnterior: number | null;
    ipiAtual: number;
    custoFinalAtual: number;
  }>;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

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

function shortDesc(raw: string, maxLen = 44): string {
  const clean = raw.replace(/\s+/g, " ").trim();
  if (clean.length <= maxLen) return clean;
  return `${clean.slice(0, maxLen - 1)}…`;
}

export function buildTelegramProtheusAlertsMessages(
  invoices: TelegramProtheusInvoiceAlert[],
  appBaseUrl?: string | null
): string[] {
  const nonEmpty = invoices.filter((inv) => inv.items.length > 0);
  if (nonEmpty.length === 0) return [];

  const totalAlerts = nonEmpty.reduce((acc, inv) => acc + inv.items.length, 0);
  const header = `📦 <b>Custos Protheus — Boletim de Entrada (${totalAlerts})</b>\n`;

  const blocks: string[] = [];
  for (const inv of nonEmpty) {
    const nf = escapeHtml(inv.numeroNf || "S/N");
    const forn = escapeHtml(inv.fornecedor || "Fornecedor não informado");
    const itemLines: string[] = [
      `🧾 <b>NF ${nf}</b> • ${forn}`,
    ];

    for (const it of inv.items) {
      const cod = escapeHtml(it.codigoMaterial);
      const desc = escapeHtml(shortDesc(it.descricao || "Sem descrição"));

      if (it.isNewCode) {
        itemLines.push(
          [
            `  🆕 <code>${cod}</code> — ${desc}`,
            `     Custo: <b>${fmtBrl(it.custoAtual)}</b> | IPI: <b>${fmtPct(it.ipiAtual)}</b> | Final c/ IPI: <b>${fmtBrl(it.custoFinalAtual)}</b>`,
          ].join("\n")
        );
      } else {
        const varSign =
          it.variacaoCustoPct != null && it.variacaoCustoPct > 0 ? "+" : "";
        const varBadge =
          it.variacaoCustoPct != null
            ? ` (${varSign}${fmtPct(it.variacaoCustoPct)})`
            : "";
        const trendIcon =
          it.variacaoCustoPct != null && it.variacaoCustoPct > 0 ? "📈" : "📉";

        itemLines.push(
          [
            `  ${trendIcon} <code>${cod}</code> — ${desc}`,
            `     Custo: ${fmtBrl(it.custoAnterior)} → <b>${fmtBrl(it.custoAtual)}</b>${varBadge}`,
            `     IPI: ${fmtPct(it.ipiAnterior ?? 0)} → <b>${fmtPct(it.ipiAtual)}</b> | Final c/ IPI: <b>${fmtBrl(it.custoFinalAtual)}</b>`,
          ].join("\n")
        );
      }
    }

    blocks.push(itemLines.join("\n"));
  }

  const cleanUrl = (appBaseUrl ?? "").trim().replace(/\/+$/, "");
  const footer = cleanUrl
    ? `\n👉 <a href="${escapeHtml(cleanUrl)}/custos-protheus">Abrir Triagem em Custos Protheus</a>`
    : `\n👉 Revise na aba <b>Custos Protheus</b> do ERP.`;

  const messages: string[] = [];
  let current = header;

  for (const block of blocks) {
    const candidate = `${current}\n${block}\n`;
    if (candidate.length + footer.length > 3800 && current !== header) {
      messages.push(current.trim());
      current = `📦 <b>Custos Protheus (continuação)</b>\n\n${block}\n`;
    } else {
      current = candidate;
    }
  }

  messages.push(`${current.trim()}\n${footer}`.trim());
  return messages;
}

export async function sendTelegramProtheusNotification(
  invoices: TelegramProtheusInvoiceAlert[]
): Promise<{ sent: boolean; reason?: string }> {
  const nonEmpty = invoices.filter((inv) => inv.items.length > 0);
  if (nonEmpty.length === 0) {
    return { sent: false, reason: "no_alerts" };
  }

  const botToken = process.env.TELEGRAM_BOT_TOKEN?.trim() || "";
  const chatId = process.env.TELEGRAM_CHAT_ID?.trim() || "";
  if (!botToken || !chatId) {
    return { sent: false, reason: "telegram_env_not_configured" };
  }

  const appUrl =
    process.env.NEXT_PUBLIC_APP_URL ||
    process.env.APP_BASE_URL ||
    null;

  const chunks = buildTelegramProtheusAlertsMessages(nonEmpty, appUrl);

  for (const text of chunks) {
    const res = await fetch(
      `https://api.telegram.org/bot${encodeURIComponent(botToken)}/sendMessage`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          chat_id: chatId,
          text,
          parse_mode: "HTML",
          disable_web_page_preview: true,
        }),
        cache: "no-store",
      }
    );

    if (!res.ok) {
      const errBody = await res.text().catch(() => "");
      return {
        sent: false,
        reason: `telegram_http_${res.status}: ${errBody.slice(0, 140)}`,
      };
    }
  }

  return { sent: true };
}
