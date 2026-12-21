import prisma from '../lib/prisma.js';
import { verifyToken } from '../lib/auth.js';
import { setCorsHeaders } from '../lib/cors.js';
import { handleApiError } from '../lib/errorHandler.js';

const TIPOS_DESPESA = new Set(['fixa', 'parcelada', 'avulsa']);

function formatDate(dateValue) {
  const date = dateValue instanceof Date ? dateValue : new Date(dateValue);
  if (Number.isNaN(date.getTime())) {
    return '';
  }
  return date.toISOString().slice(0, 10);
}

function toNumber(value) {
  const parsed = Number.parseFloat(value);
  return Number.isFinite(parsed) ? parsed : 0;
}

function toPositiveNumber(value) {
  const parsed = Number.parseFloat(value);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    return null;
  }
  return parsed;
}

function parseISODate(dateValue) {
  const parsed = new Date(`${dateValue}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) {
    return null;
  }
  return parsed;
}

function getTodayDate() {
  const now = new Date();
  return new Date(now.getFullYear(), now.getMonth(), now.getDate());
}

function getValorParcelaMes(despesa, parcelaAtual) {
  const valorRegular = toNumber(despesa.valorParcela);
  const valorPrimeira =
    despesa.valorPrimeiraParcela == null ? null : toPositiveNumber(despesa.valorPrimeiraParcela);

  if (parcelaAtual === 1 && valorPrimeira != null) {
    return valorPrimeira;
  }

  return valorRegular;
}

function mapDespesaToFrontend(despesa) {
  let isPaga = Boolean(despesa.paga);
  let dtPagamento = despesa.dataPagamento ? formatDate(despesa.dataPagamento) : null;

  if ((despesa.tipo === 'fixa' || despesa.tipo === 'parcelada') && despesa.pagamentos) {
    if (despesa.pagamentos.length > 0) {
      isPaga = true;
      dtPagamento = formatDate(despesa.pagamentos[0].dataPagamento);
    } else {
      isPaga = false;
      dtPagamento = null;
    }
  }

  return {
    id: despesa.id,
    descricao: despesa.descricao,
    valor_parcela: toNumber(despesa.valorParcela),
    valor_primeira_parcela:
      despesa.valorPrimeiraParcela == null ? null : toNumber(despesa.valorPrimeiraParcela),
    tipo: despesa.tipo,
    data_inicio: formatDate(despesa.dataInicio),
    paga: isPaga,
    data_pagamento: dtPagamento,
    parcelas_total: Number(despesa.parcelasTotal) || 1,
    categoria: despesa.categoria || '',
    estabelecimento: despesa.estabelecimento || '',
    conta: despesa.conta || '',
    origem: despesa.origem || 'manual',
    confianca_ia: despesa.confiancaIA ?? null,
    notas: despesa.notas || '',
  };
}

function getReferencePeriod() {
  const now = new Date();
  const reference = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  return {
    mes: reference.getMonth() + 1,
    ano: reference.getFullYear(),
  };
}

function validateDespesaPayload(payload) {
  const {
    descricao,
    valor_parcela,
    valor_primeira_parcela,
    tipo,
    data_inicio,
    paga,
    data_pagamento,
    parcelas_total = 1,
    categoria,
    estabelecimento,
    conta,
    origem,
    notas,
    mes_referencia,
    ano_referencia,
  } = payload ?? {};

  const descricaoLimpa = String(descricao || '').trim();
  if (!descricaoLimpa) {
    return { error: 'Descrição é obrigatória' };
  }

  if (!TIPOS_DESPESA.has(tipo)) {
    return { error: 'Tipo de despesa inválido' };
  }

  const valorParcela = toPositiveNumber(valor_parcela);
  if (valorParcela == null) {
    return { error: 'Valor da despesa inválido' };
  }

  const dataInicio = parseISODate(data_inicio);
  if (!dataInicio) {
    return { error: 'Data de início inválida' };
  }

  let parcelasTotal = 1;
  let valorPrimeiraParcela = null;
  const pagaNormalizada = Boolean(paga);
  let dataPagamento = null;

  if (tipo === 'parcelada') {
    parcelasTotal = Number.parseInt(parcelas_total, 10);
    if (!Number.isInteger(parcelasTotal) || parcelasTotal < 2 || parcelasTotal > 60) {
      return { error: 'Número de parcelas deve estar entre 2 e 60' };
    }

    if (
      valor_primeira_parcela !== undefined &&
      valor_primeira_parcela !== null &&
      valor_primeira_parcela !== ''
    ) {
      valorPrimeiraParcela = toPositiveNumber(valor_primeira_parcela);
      if (valorPrimeiraParcela == null) {
        return { error: 'Valor da primeira parcela inválido' };
      }
    }
  }

  if (pagaNormalizada) {
    if (data_pagamento !== undefined && data_pagamento !== null && data_pagamento !== '') {
      dataPagamento = parseISODate(data_pagamento);
      if (!dataPagamento) {
        return { error: 'Data de pagamento inválida' };
      }
    } else {
      dataPagamento = getTodayDate();
    }
  }

  return {
    data: {
      descricao: descricaoLimpa,
      valorParcela,
      valorPrimeiraParcela,
      tipo,
      dataInicio,
      paga: pagaNormalizada,
      dataPagamento,
      parcelasTotal,
      categoria: String(categoria || ''),
      estabelecimento: String(estabelecimento || ''),
      conta: String(conta || ''),
      origem: String(origem || 'manual'),
      notas: String(notas || ''),
    },
    contexto: {
      mes: mes_referencia ? Number(mes_referencia) : null,
      ano: ano_referencia ? Number(ano_referencia) : null,
    }
  };
}

export default async function handler(req, res) {
  setCorsHeaders(req, res);

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const userId = await verifyToken(req);
  if (!userId) {
    return res.status(401).json({ success: false, message: 'Não autenticado' });
  }

  // GET - Listar despesas
  if (req.method === 'GET') {
    const reference = getReferencePeriod();
    const mes = parseInt(req.query.mes, 10) || reference.mes;
    const ano = parseInt(req.query.ano, 10) || reference.ano;
    const resumo = String(req.query.resumo || '').toLowerCase();

    try {
      if (resumo === 'anual') {
        const inicioAno = new Date(Date.UTC(ano, 0, 1));
        const inicioAnoSeguinte = new Date(Date.UTC(ano + 1, 0, 1));

        const [fixasAno, avulsasAno, parceladasAno] = await Promise.all([
          prisma.despesa.findMany({
            where: {
              usuarioId: userId,
              tipo: 'fixa',
              dataInicio: { lt: inicioAnoSeguinte },
            },
            include: { pagamentos: { where: { ano } } },
            orderBy: { dataInicio: 'desc' },
          }),
          prisma.despesa.findMany({
            where: {
              usuarioId: userId,
              tipo: 'avulsa',
              dataInicio: {
                gte: inicioAno,
                lt: inicioAnoSeguinte,
              },
            },
            orderBy: { dataInicio: 'desc' },
          }),
          prisma.despesa.findMany({
            where: {
              usuarioId: userId,
              tipo: 'parcelada',
            },
            include: { pagamentos: { where: { ano } } },
            orderBy: { dataInicio: 'desc' },
          }),
        ]);

        const meses = Array.from({ length: 12 }, (_, idx) => {
          const mesRef = idx + 1;
          const inicioMesRef = new Date(Date.UTC(ano, mesRef - 1, 1));
          const inicioMesSeguinteRef = new Date(Date.UTC(ano, mesRef, 1));

          const despesasFixasMes = fixasAno
            .filter((d) => new Date(d.dataInicio) < inicioMesSeguinteRef)
            .map((d) =>
              mapDespesaToFrontend({
                ...d,
                pagamentos: Array.isArray(d.pagamentos)
                  ? d.pagamentos.filter((p) => p.mes === mesRef && p.ano === ano)
                  : [],
              })
            );

          const despesasAvulsasMes = avulsasAno
            .filter((d) => {
              const dt = new Date(d.dataInicio);
              return dt >= inicioMesRef && dt < inicioMesSeguinteRef;
            })
            .map(mapDespesaToFrontend);

          const despesasParceladasMes = parceladasAno
            .map((d) => {
              const dataInicio = new Date(d.dataInicio);
              if (Number.isNaN(dataInicio.getTime())) return null;

              const mesInicio = dataInicio.getUTCMonth() + 1;
              const anoInicio = dataInicio.getUTCFullYear();
              const parcelasTotal = Number(d.parcelasTotal) || 1;
              const mesesDecorridos = (ano - anoInicio) * 12 + (mesRef - mesInicio);

              if (mesesDecorridos >= 0 && mesesDecorridos < parcelasTotal) {
                const parcelaAtual = mesesDecorridos + 1;
                const valorParcelaMes = getValorParcelaMes(d, parcelaAtual);
                return {
                  ...mapDespesaToFrontend({
                    ...d,
                    pagamentos: Array.isArray(d.pagamentos)
                      ? d.pagamentos.filter((p) => p.mes === mesRef && p.ano === ano)
                      : [],
                  }),
                  valor_parcela_mes: valorParcelaMes,
                  valor_parcela_regular: toNumber(d.valorParcela),
                  parcela_atual: parcelaAtual,
                  progresso: Math.round((parcelaAtual / parcelasTotal) * 100),
                };
              }
              return null;
            })
            .filter(Boolean);

          const totalFixasMes = despesasFixasMes.reduce((sum, d) => sum + d.valor_parcela, 0);
          const totalAvulsasMes = despesasAvulsasMes.reduce((sum, d) => sum + d.valor_parcela, 0);
          const totalParceladasMes = despesasParceladasMes.reduce(
            (sum, d) => sum + d.valor_parcela_mes,
            0
          );

          return {
            success: true,
            mes: mesRef,
            ano,
            despesas_fixas: despesasFixasMes,
            despesas_avulsas: despesasAvulsasMes,
            despesas_parceladas: despesasParceladasMes,
            total_fixas: totalFixasMes,
            total_avulsas: totalAvulsasMes,
            total_parceladas: totalParceladasMes,
            total_geral: totalFixasMes + totalAvulsasMes + totalParceladasMes,
          };
        });

        return res.status(200).json({
          success: true,
          ano,
          meses,
        });
      }

      const inicioMes = new Date(Date.UTC(ano, mes - 1, 1));
      const inicioMesSeguinte = new Date(Date.UTC(ano, mes, 1));

      const [fixas, avulsas, parceladas] = await Promise.all([
        prisma.despesa.findMany({
          where: {
            usuarioId: userId,
            tipo: 'fixa',
            dataInicio: {
              lt: inicioMesSeguinte,
            },
          },
          include: { pagamentos: { where: { mes, ano } } },
          orderBy: { dataInicio: 'desc' },
        }),
        prisma.despesa.findMany({
          where: {
            usuarioId: userId,
            tipo: 'avulsa',
            dataInicio: {
              gte: inicioMes,
              lt: inicioMesSeguinte,
            },
          },
          orderBy: { dataInicio: 'desc' },
        }),
        prisma.despesa.findMany({
          where: {
            usuarioId: userId,
            tipo: 'parcelada',
          },
          include: { pagamentos: { where: { mes, ano } } },
          orderBy: { dataInicio: 'desc' },
        }),
      ]);

      const despesasFixas = fixas.map(mapDespesaToFrontend);
      const despesasAvulsas = avulsas.map(mapDespesaToFrontend);

      // Calcular parcelas ativas no mês consultado
      const despesasParceladas = parceladas
        .map((d) => {
          const dataInicio = new Date(d.dataInicio);
          if (Number.isNaN(dataInicio.getTime())) {
            return null;
          }

          const mesInicio = dataInicio.getUTCMonth() + 1;
          const anoInicio = dataInicio.getUTCFullYear();
          const parcelasTotal = Number(d.parcelasTotal) || 1;

          const mesesDecorridos = (ano - anoInicio) * 12 + (mes - mesInicio);

          if (mesesDecorridos >= 0 && mesesDecorridos < parcelasTotal) {
            const parcelaAtual = mesesDecorridos + 1;
            const valorParcelaMes = getValorParcelaMes(d, parcelaAtual);

            return {
              ...mapDespesaToFrontend(d),
              valor_parcela_mes: valorParcelaMes,
              valor_parcela_regular: toNumber(d.valorParcela),
              parcela_atual: parcelaAtual,
              progresso: Math.round((parcelaAtual / parcelasTotal) * 100),
            };
          }
          return null;
        })
        .filter(Boolean);

      const totalFixas = despesasFixas.reduce((sum, d) => sum + d.valor_parcela, 0);
      const totalAvulsas = despesasAvulsas.reduce((sum, d) => sum + d.valor_parcela, 0);
      const totalParceladas = despesasParceladas.reduce((sum, d) => sum + d.valor_parcela_mes, 0);

      return res.status(200).json({
        success: true,
        despesas_fixas: despesasFixas,
        despesas_avulsas: despesasAvulsas,
        despesas_parceladas: despesasParceladas,
        total_fixas: totalFixas,
        total_avulsas: totalAvulsas,
        total_parceladas: totalParceladas,
        total_geral: totalFixas + totalAvulsas + totalParceladas,
      });
    } catch (error) {
      return handleApiError(error, res);
    }
  }

  // POST - Criar despesa
  if (req.method === 'POST') {
    try {
      const parsed = validateDespesaPayload(req.body);
      if (parsed.error) {
        return res.status(400).json({ success: false, message: parsed.error });
      }

      const despesaId = await prisma.$transaction(async (tx) => {
        const despesa = await tx.despesa.create({
          data: {
            usuarioId: userId,
            ...parsed.data,
          },
        });
        
        const isRecurring = despesa.tipo === 'fixa' || despesa.tipo === 'parcelada';
        if (isRecurring && parsed.contexto.mes && parsed.contexto.ano && despesa.paga) {
          await tx.pagamentoDespesa.create({
            data: {
               despesaId: despesa.id,
               mes: parsed.contexto.mes,
               ano: parsed.contexto.ano,
               valorPago: despesa.valorParcela,
               dataPagamento: despesa.dataPagamento || new Date()
            }
          });
        }
        return despesa.id;
      });

      return res.status(201).json({
        success: true,
        message: 'Despesa adicionada',
        id: despesaId,
      });
    } catch (error) {
      return handleApiError(error, res);
    }
  }

  // PUT - Atualizar despesa
  if (req.method === 'PUT') {
    const id = Number.parseInt(req.query.id, 10);
    if (!Number.isInteger(id)) {
      return res.status(400).json({ success: false, message: 'ID da despesa inválido' });
    }

    try {
      const parsed = validateDespesaPayload(req.body);
      if (parsed.error) {
        return res.status(400).json({ success: false, message: parsed.error });
      }

      await prisma.$transaction(async (tx) => {
        const existing = await tx.despesa.findFirst({
          where: { id, usuarioId: userId },
        });

        if (!existing) {
          throw new Error('Despesa não encontrada');
        }

        await tx.despesa.update({
          where: { id },
          data: parsed.data,
        });

        const isRecurring = existing.tipo === 'fixa' || existing.tipo === 'parcelada';
        
        if (isRecurring && parsed.contexto.mes && parsed.contexto.ano) {
           if (parsed.data.paga) {
             await tx.pagamentoDespesa.upsert({
               where: {
                 despesaId_mes_ano: { despesaId: id, mes: parsed.contexto.mes, ano: parsed.contexto.ano }
               },
               create: {
                 despesaId: id,
                 mes: parsed.contexto.mes,
                 ano: parsed.contexto.ano,
                 valorPago: parsed.data.valorParcela,
                 dataPagamento: parsed.data.dataPagamento || new Date()
               },
               update: {
                 valorPago: parsed.data.valorParcela,
                 dataPagamento: parsed.data.dataPagamento || new Date()
               }
             });
           } else {
             await tx.pagamentoDespesa.deleteMany({
               where: { despesaId: id, mes: parsed.contexto.mes, ano: parsed.contexto.ano }
             });
           }
        }
      });

      return res.status(200).json({
        success: true,
        message: 'Despesa atualizada',
      });
    } catch (error) {
      if (error.message === 'Despesa não encontrada') {
        return res.status(404).json({ success: false, message: error.message });
      }
      return handleApiError(error, res);
    }
  }

  // DELETE - Remover despesa
  if (req.method === 'DELETE') {
    const id = parseInt(req.query.id);

    try {
      const deleted = await prisma.despesa.deleteMany({
        where: {
          id,
          usuarioId: userId,
        },
      });

      if (deleted.count === 0) {
        return res.status(404).json({
          success: false,
          message: 'Despesa não encontrada',
        });
      }

      return res.status(200).json({
        success: true,
        message: 'Despesa removida',
      });
    } catch (error) {
      return handleApiError(error, res);
    }
  }

  return res.status(405).json({ success: false, message: 'Método não permitido' });
}
