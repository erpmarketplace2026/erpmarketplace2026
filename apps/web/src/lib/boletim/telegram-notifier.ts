export interface TelegramCostAlertItem {
  numeroNf: string;
  fornecedor: string;
  codigoMaterial: string;
  descricao: string;
  tipo: "alteracao_custo" | "nao_cadastrado";
  custoAnterior: number | null;
  ipiAnterior: number | null;
  custoNovo: number;
  ipiNovo: number;
  custoFinalAnterior: number | null;
  custoFinalNovo: number;
  variacaoPercentual: number | null;
}

function escapeTelegramHtml(raw: string): string {
  return raw
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function fmtBrl(val: number | null | undefined, decimals = 4): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "—";
  return val.toLocaleString("pt-BR", {
    style: "currency",
    currency: "BRL",
    minimumFractionDigits: 2,
    maximumFractionDigits: decimals,
  });
}

function fmtPct(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return "0,00%";
  return `${val.toLocaleString("pt-BR", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}%`;
}

export function buildTelegramCostAlertsMessage(
  alerts: TelegramCostAlertItem[],
  appBaseUrl?: string | null
): string[] {
  if (alerts.length === 0) return [];

  const headerLines = [
    `🔔 <b>Alerta de Custo — Boletim de Entrada (${alerts.length})</b>`,
    "",
  ];

  const blocks: string[] = [];
  for (const item of alerts) {
    const nf = escapeTelegramHtml(item.numeroNf || "S/N");
    const forn = escapeTelegramHtml(item.fornecedor || "Não identificado");
    const cod = escapeTelegramHtml(item.codigoMaterial);
    const desc = escapeTelegramHtml(item.descricao || "Sem descrição");

    if (item.tipo === "nao_cadastrado") {
      blocks.push(
        [
          `🆕 <b>[NÃO CADASTRADO NO ERP]</b>`,
          `• <b>NF:</b> ${nf} | <b>Fornecedor:</b> ${forn}`,
          `• <b>Código:</b> <code>${cod}</code>`,
          `• <b>Descrição:</b> ${desc}`,
          `• <b>Novo Custo s/ IPI:</b> ${fmtBrl(item.custoNovo)} (IPI ${fmtPct(item.ipiNovo)})`,
          `• <b>Custo Final c/ IPI:</b> <b>${fmtBrl(item.custoFinalNovo)}</b>`,
        ].join("\n")
      );
    } else {
      const sign =
        item.variacaoPercentual != null && item.variacaoPercentual > 0 ? "+" : "";
      const varLabel =
        item.variacaoPercentual != null
          ? `${sign}${fmtPct(item.variacaoPercentual)}`
          : "1º custo";
      const icon =
        item.variacaoPercentual != null && item.variacaoPercentual > 0
          ? "📈"
          : "📉";

      blocks.push(
        [
          `${icon} <b>Alteração de Custo (${varLabel})</b>`,
          `• <b>NF:</b> ${nf} | <b>Fornecedor:</b> ${forn}`,
          `• <b>Código:</b> <code>${cod}</code>`,
          `• <b>Descrição:</b> ${desc}`,
          `• <b>Custo s/ IPI:</b> ${fmtBrl(item.custoAnterior)} → <b>${fmtBrl(item.custoNovo)}</b>`,
          `• <b>IPI:</b> ${fmtPct(item.ipiAnterior ?? 0)} → <b>${fmtPct(item.ipiNovo)}</b>`,
          `• <b>Custo c/ IPI:</b> ${fmtBrl(item.custoFinalAnterior)} → <b>${fmtBrl(item.custoFinalNovo)}</b>`,
        ].join("\n")
      );
    }
  }

  const cleanUrl = (appBaseUrl ?? "").trim().replace(/\/+$/, "");
  const footer = cleanUrl
    ? `\n👉 <a href="${escapeTelegramHtml(cleanUrl)}/precificacao?tab=alertas">Revisar e Aprovar no ERP</a>`
    : `\n👉 Revise na aba <b>Precificação → Alertas de Custo</b> no ERP.`;

  // Divide em mensagens de até 3.800 caracteres para respeitar o limite de 4.096 do Telegram
  const messages: string[] = [];
  let current = headerLines.join("\n");

  for (const block of blocks) {
    const candidate = `${current}\n${block}\n`;
    if (candidate.length + footer.length > 3800 && current !== headerLines.join("\n")) {
      messages.push(current.trim());
      current = `🔔 <b>Alerta de Custo (continuação)</b>\n\n${block}\n`;
    } else {
      current = candidate;
    }
  }

  messages.push(`${current.trim()}\n${footer}`.trim());
  return messages;
}

export async function sendTelegramCostAlertsNotification(
  alerts: TelegramCostAlertItem[]
): Promise<{ sent: boolean; reason?: string }> {
  if (alerts.length === 0) {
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

  const chunks = buildTelegramCostAlertsMessage(alerts, appUrl);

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
