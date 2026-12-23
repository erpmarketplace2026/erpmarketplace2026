# Pacote — Aba de Precificação do ERP (Antigravity / Gemini Carbon)

## Forma profissional de enviar: documento no projeto, não prompt solto no chat

Prompt colado no chat se perde, não é versionado e o agente pode resumir/
esquecer partes. O correto é o pacote virar documentação dentro do próprio
projeto do ERP, e o chat receber só uma mensagem curta apontando para ela.

## Passo a passo

1. **Backup antes de tudo.** Se o projeto usa Git: confirme que está tudo
   commitado, crie uma tag do estado atual (ex.: `pre-precificacao-2026-12-23`)
   e uma branch nova (`feat/aba-precificacao`). Faça também backup do banco
   de dados. Se não usa Git, copie a pasta inteira do projeto e o banco para
   um local seguro antes de começar — e considere passar a usar Git.
2. **Copie a pasta `docs/precificacao/`** deste pacote para dentro do projeto
   do ERP (na raiz do repositório) e faça um commit só com esses documentos.
3. **Abra o Antigravity no projeto**, na branch nova, e envie a mensagem
   inicial abaixo (curta, apontando para os arquivos).
4. **Aprove por fases.** A Fase 1 é só auditoria + plano, sem código. Revise
   o plano (arquivos que serão criados/alterados, migrations, riscos) antes
   de autorizar a Fase 2. Repita a aprovação a cada fase e confira o diff
   antes de cada commit.
5. **Teste fora de produção.** Migrations e a aba nova rodam primeiro em
   ambiente de teste/homologação, com a feature flag desligada em produção
   até a validação final com os casos reais da planilha.
6. Se o agente quiser "melhorar" fórmula, trocar biblioteca, refatorar algo
   existente ou pular uma fase: **não autorize na hora** — peça justificativa
   por escrito e decida com calma.

## Mensagem inicial para colar no Antigravity

> Leia integralmente os arquivos em `docs/precificacao/` — começando por
> `01-prompt-antigravity.md`, que é a especificação oficial desta tarefa,
> e usando `02-analise-planilha.md`, `03-perfis-precificacao.json` e
> `04-especificacao-aba.md` como referência.
>
> Execute **somente a Fase 1** descrita no prompt: auditoria do projeto e
> plano de implementação. Nesta fase, **não altere código, não crie
> migrations e não instale dependências**.
>
> Entregue o relatório da Fase 1 com: stack e estrutura do projeto, onde o
> módulo de precificação entra, como preço/frete/taxas/SKU dos anúncios do
> Mercado Livre e da Shopee estão armazenados hoje, arquivos que serão
> criados/alterados em cada fase, migrations previstas, riscos para o ERP
> em funcionamento e dúvidas que precisam da minha decisão.
>
> Aguarde minha aprovação explícita antes de iniciar qualquer implementação.

## Arquivos do pacote

- `01-prompt-antigravity.md` — especificação oficial da tarefa (fórmulas,
  perfis, editor de perfis/fórmulas, testes, fases e proibições).
- `02-analise-planilha.md` — análise das fórmulas extraídas da planilha de
  precificação da empresa, com os pontos a confirmar.
- `03-perfis-precificacao.json` — os 7 perfis de categoria com parâmetros,
  prontos para virar seed.
- `04-especificacao-aba.md` — especificação funcional da aba (custo/IPI
  manual ou Protheus, de-para de códigos, tela e modelo de dados).
