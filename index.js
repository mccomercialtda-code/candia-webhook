import express from "express";
import fetch from "node-fetch";

const app = express();
const PORT = process.env.PORT || 3000;
const VERIFY_TOKEN = "candia123";
const CLAUDE_API_KEY = process.env.CLAUDE_API_KEY;
const IG_TOKEN = process.env.IG_TOKEN;
const UPSTASH_URL = process.env.UPSTASH_REDIS_REST_URL;
const UPSTASH_TOKEN = process.env.UPSTASH_REDIS_REST_TOKEN;
const NOTION_TOKEN = process.env.NOTION_TOKEN;
const NOTION_DB_ID = process.env.NOTION_DB_ID;
const NOTION_PROGRAMACAO_DB_ID = "34ddbe8049f980a8be44c3f937a912ec";
const NOTION_CLIENTES_DB_ID = "33adbe8049f980bd9701edf5d610526d";
const TELEGRAM_TOKEN = process.env.TELEGRAM_TOKEN;
const TELEGRAM_CHAT_ID = process.env.TELEGRAM_CHAT_ID;
const IG_ACCOUNT_ID = "17841401897917144";
const DEBOUNCE_MS = 90000; // 1.5 min
const FOLLOWUP_MS = 6 * 60 * 60 * 1000; // 6 horas

// Horário de funcionamento do bot (Brasília)
const HORARIOS_ATENDIMENTO = {
  1: [{ inicio: 8, fim: 12 }, { inicio: 13, fim: 23 }], // segunda
  2: [{ inicio: 8, fim: 12 }, { inicio: 13, fim: 23 }], // terça
  3: [{ inicio: 8, fim: 12 }, { inicio: 13, fim: 23 }], // quarta
  4: [{ inicio: 8, fim: 12 }, { inicio: 13, fim: 23 }], // quinta
  5: [{ inicio: 8, fim: 12 }, { inicio: 13, fim: 18 }], // sexta
  6: [{ inicio: 8, fim: 12 }, { inicio: 16, fim: 19 }], // sábado
  0: [{ inicio: 8, fim: 12 }, { inicio: 15, fim: 23 }],  // domingo
};

const LIMITES = {
  "sexta":   { coberto: 8,  descoberto: 2,  total: 10 },
  "sábado":  { coberto: 10, descoberto: 4,  total: 14 },
  "domingo": { coberto: 10, descoberto: 0,  total: 10 }
};

// ─── Helpers de data/hora ─────────────────────────────────────────────────────

// retorna a data atual (00:00) no fuso de Brasília como objeto Date
function getDataBrasilia() {
  const agora = new Date();
  const formatter = new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    year: "numeric", month: "2-digit", day: "2-digit"
  });
  const partes = formatter.formatToParts(agora);
  const dia = partes.find(p => p.type === "day").value;
  const mes = partes.find(p => p.type === "month").value;
  const ano = partes.find(p => p.type === "year").value;
  return new Date(`${ano}-${mes}-${dia}T00:00:00-03:00`);
}

// retorna a data completa formatada por extenso no fuso de Brasília (ex.: "terça-feira, 03/06/2026")
function getDataBrasiliaCompleta() {
  const agora = new Date();
  return new Intl.DateTimeFormat("pt-BR", {
    timeZone: "America/Sao_Paulo",
    weekday: "long",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).format(agora);
}

function getHoraBrasilia() {
  const now = new Date();
  return parseInt(now.toLocaleTimeString("pt-BR", {
    timeZone: "America/Sao_Paulo", hour: "2-digit", hour12: false
  }));
}

function getDiaSemana(dataStr) {
  const [dia, mes, ano] = dataStr.split("/");
  const d = new Date(`${ano}-${mes}-${dia}`);
  const dias = ["domingo","segunda","terça","quarta","quinta","sexta","sábado"];
  return dias[d.getDay()];
}

// Dado uma data BR DD/MM/AAAA de sex/sáb/dom, devolve as outras 2 datas do
// mesmo fim-de-semana (ex: sex=13/11 → [sab=14/11, dom=15/11]).
// Retorna [] se a data não for sex/sáb/dom ou inválida.
function datasDoMesmoFimDeSemana(dataStr) {
  const [dia, mes, ano] = (dataStr || "").split("/");
  if (!dia || !mes || !ano) return [];
  const d = new Date(`${ano}-${mes.padStart(2,"0")}-${dia.padStart(2,"0")}T00:00:00-03:00`);
  if (isNaN(d.getTime())) return [];
  const dow = d.getDay(); // 0=dom, 5=sex, 6=sab
  if (![0,5,6].includes(dow)) return [];
  // offset para sexta do fim-de-semana atual
  // domingo → fri = -2, sat = -1
  // sábado  → fri = -1, dom = +1
  // sexta   → sab = +1, dom = +2
  const offsetsPorDow = {
    0: [-2, -1],   // domingo → sex, sab
    5: [1, 2],     // sexta → sab, dom
    6: [-1, 1]     // sábado → sex, dom
  };
  const offsets = offsetsPorDow[dow];
  const out = [];
  for (const off of offsets) {
    const alt = new Date(d.getTime());
    alt.setDate(alt.getDate() + off);
    const diaAlt = String(alt.getDate()).padStart(2,"0");
    const mesAlt = String(alt.getMonth() + 1).padStart(2,"0");
    const anoAlt = alt.getFullYear();
    out.push(`${diaAlt}/${mesAlt}/${anoAlt}`);
  }
  return out;
}

function convertDateToISO(dateStr) {
  if (!dateStr || typeof dateStr !== "string") return null;
  const parts = dateStr.split("/");
  if (parts.length !== 3) return null;
  const [dia, mes, ano] = parts;
  if (!dia || !mes || !ano) return null;
  if (!/^\d+$/.test(dia) || !/^\d+$/.test(mes) || !/^\d+$/.test(ano)) return null;
  return `${ano}-${mes.padStart(2,"0")}-${dia.padStart(2,"0")}`;
}

function formatDiaNotion(dia, data) {
  if (!dia || !data) return dia || "";
  const parts = data.split("/");
  if (parts.length < 2) return dia;
  return `${dia} - ${parts[0]}/${parts[1]}`;
}

function getTodayISO() {
  const now = new Date();
  return now.toLocaleDateString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    year: "numeric", month: "2-digit", day: "2-digit"
  }).split("/").reverse().join("-");
}

function getDatePlusDaysISO(days) {
  const now = new Date();
  const brt = new Date(now.toLocaleString("en-US", { timeZone: "America/Sao_Paulo" }));
  brt.setDate(brt.getDate() + days);
  const y = brt.getFullYear();
  const m = String(brt.getMonth() + 1).padStart(2, "0");
  const d = String(brt.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

function parseDateFromCommand(text) {
  const match = text.match(/(\d{1,2})[\/-](\d{1,2})(?:[\/-](\d{4}))?/);
  if (!match) return null;
  const now = new Date();
  const dia = match[1].padStart(2, "0");
  const mes = match[2].padStart(2, "0");
  const ano = match[3] || now.getFullYear().toString();
  return `${ano}-${mes}-${dia}`;
}

function formatDateBR(isoDate) {
  const [ano, mes, dia] = isoDate.split("-");
  return `${dia}/${mes}/${ano}`;
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

// ─── Redis ────────────────────────────────────────────────────────────────────

// ─── Cache em memória para reduzir requests ao Upstash ─────────────────────
// Guarda valores de redisGet por 60s. redisSet/redisDel invalidam a chave.
// Prefixos com cache liberado (chaves estáveis que mudam pouco e são lidas várias
// vezes por msg): ig_username, reserva_confirmada, paused, conversa_escalada,
// data_contexto, aguardando_contato, contato_detectado, msg_exata_data,
// programacao_especial, ultima_intervencao, regra_dia, ajuste.
const REDIS_CACHE_TTL_MS = 60 * 1000;
const _redisCache = new Map();
const _CACHEABLE_PREFIXES = [
  "ig_username:",
  "reserva_confirmada:",
  "paused:",
  "conversa_escalada:",
  "data_contexto:",
  "aguardando_contato:",
  "contato_detectado:",
  "msg_exata_data:",
  "programacao_especial:",
  "ultima_intervencao:",
  "regra_dia:",
  "ajuste:",
  "override_abertura:"
];
function _isCacheable(key) {
  return _CACHEABLE_PREFIXES.some(p => key.startsWith(p));
}
function _cacheGet(key) {
  const entry = _redisCache.get(key);
  if (!entry) return undefined;
  if (Date.now() > entry.exp) { _redisCache.delete(key); return undefined; }
  return entry.value;
}
function _cachePut(key, value) {
  _redisCache.set(key, { value, exp: Date.now() + REDIS_CACHE_TTL_MS });
  // bound simples pra não crescer indefinidamente
  if (_redisCache.size > 2000) {
    const firstKey = _redisCache.keys().next().value;
    _redisCache.delete(firstKey);
  }
}
function _cacheInvalidate(key) {
  _redisCache.delete(key);
}

async function redisGet(key) {
  if (_isCacheable(key)) {
    const cached = _cacheGet(key);
    if (cached !== undefined) return cached;
  }
  try {
    const res = await fetch(`${UPSTASH_URL}/get/${encodeURIComponent(key)}`, {
      headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` }
    });
    const data = await res.json();
    const result = (data.result == null) ? null : data.result;
    if (_isCacheable(key)) _cachePut(key, result);
    return result;
  } catch {
    return null;
  }
}

async function redisSet(key, value, ex = 300) {
  if (_isCacheable(key)) _cacheInvalidate(key);
  try {
    const serialized = typeof value === "string" ? value : JSON.stringify(value);
    const url = ex
      ? `${UPSTASH_URL}/set/${encodeURIComponent(key)}/${encodeURIComponent(serialized)}?EX=${ex}`
      : `${UPSTASH_URL}/set/${encodeURIComponent(key)}/${encodeURIComponent(serialized)}`;
    await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` }
    });
  } catch (err) {
    console.error(`Erro redis set ${key}:`, err);
  }
}

async function redisDel(key) {
  if (_isCacheable(key)) _cacheInvalidate(key);
  try {
    await fetch(`${UPSTASH_URL}/del/${key}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` }
    });
  } catch (err) {
    console.error(`Erro redis del ${key}:`, err);
  }
}

// Batch GET — 1 request HTTP em vez de N. Devolve array alinhado com `keys`.
// Mantém o cache em sincronia (preenche entradas cacheáveis que vierem do servidor).
async function redisMget(keys) {
  if (!keys || keys.length === 0) return [];
  const results = new Array(keys.length).fill(null);
  const missIdx = [];
  const missKeys = [];
  for (let i = 0; i < keys.length; i++) {
    const k = keys[i];
    if (_isCacheable(k)) {
      const cached = _cacheGet(k);
      if (cached !== undefined) { results[i] = cached; continue; }
    }
    missIdx.push(i);
    missKeys.push(k);
  }
  if (missKeys.length === 0) return results;
  try {
    const url = `${UPSTASH_URL}/mget/${missKeys.map(k => encodeURIComponent(k)).join("/")}`;
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` }
    });
    const data = await res.json();
    const arr = Array.isArray(data.result) ? data.result : missKeys.map(() => null);
    for (let j = 0; j < missIdx.length; j++) {
      const val = arr[j] == null ? null : arr[j];
      results[missIdx[j]] = val;
      if (_isCacheable(missKeys[j])) _cachePut(missKeys[j], val);
    }
  } catch (err) {
    console.error("Erro redis mget:", err);
  }
  return results;
}

async function redisLPush(key, value) {
  try {
    const serialized = typeof value === "string" ? value : JSON.stringify(value);
    await fetch(`${UPSTASH_URL}/lpush/${encodeURIComponent(key)}/${encodeURIComponent(serialized)}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` }
    });
  } catch (err) {
    console.error(`Erro redis lpush ${key}:`, err);
  }
}

async function redisLRange(key, start = 0, stop = -1) {
  try {
    const res = await fetch(`${UPSTASH_URL}/lrange/${encodeURIComponent(key)}/${start}/${stop}`, {
      headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` }
    });
    const data = await res.json();
    return data.result || [];
  } catch (err) {
    console.error(`Erro redis lrange ${key}:`, err);
    return [];
  }
}

async function redisExpire(key, seconds) {
  try {
    await fetch(`${UPSTASH_URL}/expire/${encodeURIComponent(key)}/${seconds}`, {
      method: "POST",
      headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` }
    });
  } catch (err) {
    console.error(`Erro redis expire ${key}:`, err);
  }
}

// ─── Pipeline de análise de atendimento ────────────────────────────────────

async function getUsernameOuId(userId) {
  if (!userId) return "?";
  const username = await redisGet(`ig_username:${userId}`);
  return username ? `@${username}` : `ID:${userId}`;
}

// mascara nome + telefones em textos para evitar vazar PII nos registros/relatórios
function mascararPII(texto) {
  if (!texto) return texto;
  return String(texto)
    // telefones com 10-14 dígitos (com ou sem pontuação)
    .replace(/\b(?:\(?\d{2}\)?[\s.-]?)?9?\d{4}[\s.-]?\d{4}\b/g, "[TEL]")
    // sequências longas de dígitos
    .replace(/\b\d{10,14}\b/g, "[TEL]")
    // linhas típicas de modelo de confirmação
    .replace(/Nome:\s*[^\n]+/gi, "Nome: [NOME]")
    .replace(/Contato:\s*[^\n]+/gi, "Contato: [TEL]")
    .replace(/Telefone:\s*[^\n]+/gi, "Telefone: [TEL]");
}

function dataBRToISOShort(d) {
  const dia = String(d.getDate()).padStart(2, "0");
  const mes = String(d.getMonth() + 1).padStart(2, "0");
  return `${d.getFullYear()}-${mes}-${dia}`;
}

// alerta em tempo real quando N ocorrências do mesmo tipo caem numa janela curta
// (usa lista Redis rolando por 1h + notifica no Telegram no limiar exato para não repetir)
async function checarAlertaTempoReal(evento, motivo) {
  try {
    const eventosMonitorados = new Set(["escalada", "bot_inventou", "reserva_falhou", "data_invalida"]);
    if (!eventosMonitorados.has(evento)) return;
    const LIMIAR = 3;
    const JANELA_S = 60 * 60; // 1 hora
    const chaveTipo = `alerta:${evento}`;
    await redisLPush(chaveTipo, JSON.stringify({ ts: Date.now(), motivo: motivo || "" }));
    await redisExpire(chaveTipo, JANELA_S);
    const items = await redisLRange(chaveTipo, 0, 99);
    const agora = Date.now();
    const recentes = (items || [])
      .map(s => { try { return JSON.parse(s); } catch { return null; } })
      .filter(Boolean)
      .filter(o => (agora - o.ts) <= JANELA_S * 1000);
    if (recentes.length === LIMIAR) {
      const motivos = recentes.map(r => r.motivo).filter(Boolean).slice(0, 5);
      await notifyOwner(
        `🚨 ALERTA — ${LIMIAR}+ eventos de "${evento}" na última hora\n\n` +
        (motivos.length ? `Motivos:\n${motivos.map(m => `• ${m}`).join("\n")}\n\n` : "") +
        `Investigue e considere ajustes no prompt ou no código.`
      );
    }
  } catch (err) {
    console.error(`Erro em checarAlertaTempoReal (${evento}):`, err);
  }
}

async function registrarInteracao(evento, dados = {}) {
  try {
    const {
      senderId,
      mensagemCliente,
      respostaBot,
      motivo,
      dadosReserva,
      extras
    } = dados;

    const hoje = getDataBrasilia();
    const dia = dataBRToISOShort(hoje);
    const username = senderId ? await getUsernameOuId(senderId) : "?";

    // Não salvar respostaBot em eventos de reserva (contém nome/telefone no modelo)
    const eventosSemRespostaBot = new Set(["reserva_gravada", "reserva_falhou", "data_invalida"]);
    const respostaBotSalva = eventosSemRespostaBot.has(evento)
      ? null
      : (respostaBot ? mascararPII(String(respostaBot).substring(0, 800)) : null);

    const registro = {
      ts: new Date().toISOString(),
      evento,
      senderId: senderId || null,
      username,
      mensagemCliente: mensagemCliente ? mascararPII(String(mensagemCliente).substring(0, 500)) : null,
      respostaBot: respostaBotSalva,
      motivo: motivo || null,
      dadosReserva: dadosReserva ? {
        data: dadosReserva.data || null,
        diaSemana: dadosReserva.dia || null,
        lugares: dadosReserva.lugares != null ? parseInt(dadosReserva.lugares) : null,
        totalEsperado: dadosReserva.total_esperado != null ? parseInt(dadosReserva.total_esperado) : null,
        local: dadosReserva.local || null
      } : null,
      extras: extras || null
    };

    const key = `interacoes:${dia}`;
    await redisLPush(key, JSON.stringify(registro));
    await redisExpire(key, 86400 * 60);
    // alerta em tempo real se houver spike de eventos críticos
    await checarAlertaTempoReal(evento, motivo);
  } catch (err) {
    console.error(`Erro registrarInteracao (${evento}):`, err);
  }
}

// ─── Horário comercial ────────────────────────────────────────────────────────

async function isForceOutsideHoursEnabled() {
  return !!(await redisGet("force_outside_hours"));
}

async function enableForceOutsideHours(seconds = 3600) {
  await redisSet("force_outside_hours", "1", seconds);
}

async function isHorarioComercial() {
  if (await isForceOutsideHoursEnabled()) return true;
  const now = new Date();
  const brt = new Date(now.toLocaleString("en-US", { timeZone: "America/Sao_Paulo" }));
  const hora = brt.getHours();
  const diaSemana = brt.getDay();
  const faixas = HORARIOS_ATENDIMENTO[diaSemana] || [];
  return faixas.some(f => hora >= f.inicio && hora < f.fim);
}

// ─── Overrides manuais ────────────────────────────────────────────────────────

async function setOverride(dataISO, tipo) {
  await redisSet(`override:${dataISO}`, tipo, 86400 * 7);
  console.log(`Override ${tipo} setado para ${dataISO}`);
}

async function getOverride(dataISO) {
  return await redisGet(`override:${dataISO}`);
}

async function clearOverride(dataISO) {
  await redisDel(`override:${dataISO}`);
  console.log(`Override removido para ${dataISO}`);
}

// ─── Disponibilidade ──────────────────────────────────────────────────────────

async function contarReservasNotion(dataStr) {
  try {
    const res = await fetch(`https://api.notion.com/v1/databases/${NOTION_DB_ID}/query`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${NOTION_TOKEN}`,
        "Content-Type": "application/json",
        "Notion-Version": "2022-06-28"
      },
      body: JSON.stringify({
        filter: {
          property: "Data",
          rich_text: { equals: convertDateToISO(dataStr) }
        }
      })
    });
    const data = await res.json();
    return data.results?.length || 0;
  } catch (err) {
    console.error("Erro ao contar reservas no Notion:", err);
    return 0;
  }
}

async function verificarDisponibilidadeLocal(dataStr, local) {
  const limites = { "Fundos": 3, "Corredor": 3, "Frente": 4 };
  const limite = limites[local];
  if (!limite) return { disponivel: true, count: 0 };

  try {
    const res = await fetch(`https://api.notion.com/v1/databases/${NOTION_DB_ID}/query`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${NOTION_TOKEN}`,
        "Content-Type": "application/json",
        "Notion-Version": "2022-06-28"
      },
      body: JSON.stringify({
        filter: {
          and: [
            { property: "Data", rich_text: { equals: convertDateToISO(dataStr) } },
            { property: "Local", select: { equals: local } }
          ]
        }
      })
    });
    const data = await res.json();
    const count = data.results?.length || 0;
    return { disponivel: count < limite, count, limite };
  } catch (err) {
    console.error("Erro ao verificar disponibilidade de local:", err);
    return { disponivel: true, count: 0 };
  }
}

async function proximoNumeroDoDia(dataISO) {
  try {
    const res = await fetch(`https://api.notion.com/v1/databases/${NOTION_DB_ID}/query`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${NOTION_TOKEN}`,
        "Content-Type": "application/json",
        "Notion-Version": "2022-06-28"
      },
      body: JSON.stringify({
        filter: { property: "Data", rich_text: { equals: dataISO } }
      })
    });
    const data = await res.json();
    return (data.results?.length || 0) + 1;
  } catch {
    return 1;
  }
}

// Dado uma data de fim-de-semana esgotada, verifica as outras 2 do mesmo FDS
// e devolve só as que tiverem disponibilidade real (coberto ou descoberto)
// e estejam no futuro. Resultado: [{data, dia, tipo}, ...]
async function listarAlternativasFimDeSemana(dataStr) {
  const alternativas = datasDoMesmoFimDeSemana(dataStr);
  if (alternativas.length === 0) return [];
  const hoje = getDataBrasilia();
  const resultado = [];
  for (const alt of alternativas) {
    try {
      const [dA, mA, aA] = alt.split("/");
      const dtAlt = new Date(`${aA}-${mA.padStart(2,"0")}-${dA.padStart(2,"0")}T00:00:00-03:00`);
      if (isNaN(dtAlt.getTime()) || dtAlt < hoje) continue; // ignora passado
      const dispAlt = await verificarDisponibilidade(alt);
      if (dispAlt && dispAlt.disponivel !== false && (dispAlt.tipo === "coberto" || dispAlt.tipo === "descoberto")) {
        resultado.push({ data: alt, dia: dispAlt.diaSemana, tipo: dispAlt.tipo });
      }
    } catch (err) {
      console.error(`Erro ao checar disponibilidade da alternativa ${alt}:`, err);
    }
  }
  return resultado;
}

// Datas esgotadas hardcoded — alternativa rápida quando o dono sabe
// antecipadamente que o dia já encheu (ex: pré-reservas por fora do Notion).
// Via Telegram, usar /data DD/MM esg para resultado equivalente via Redis.
const DATAS_ESGOTADAS_HARDCODED = ["05/12/2026"];

async function verificarDisponibilidade(dataStr) {
  const diaSemana = getDiaSemana(dataStr);
  const dataISO = convertDateToISO(dataStr);
  if (!dataISO) {
    console.warn(`verificarDisponibilidade: data inválida "${dataStr}" — devolvendo sem_data`);
    return { disponivel: false, tipo: "sem_data", diaSemana: null };
  }

  // Esgotado hardcoded (datas conhecidas antecipadamente)
  if (DATAS_ESGOTADAS_HARDCODED.includes(dataStr)) {
    return { disponivel: false, tipo: "esgotado", override: true, diaSemana };
  }

  // Override manual tem prioridade sobre o Notion
  const override = await getOverride(dataISO);
  if (override) console.log(`verificarDisponibilidade: override Redis para ${dataStr} (${dataISO}) = "${override}"`);
  if (override === "esg") return { disponivel: false, tipo: "esgotado", override: true, diaSemana };
  if (override === "ext") return { disponivel: true, tipo: "descoberto", override: true, vagasDescoberto: 1, diaSemana };

  // verifica se há limite especial configurado para este dia
  const regraDiaEsp = await getRegraDia(dataISO);
  let limites = LIMITES[diaSemana];

  if (regraDiaEsp?.limite_reservas) {
    const limiteEsp = parseInt(regraDiaEsp.limite_reservas);
    if (!isNaN(limiteEsp)) {
      limites = { coberto: limiteEsp, descoberto: 0, total: limiteEsp };
    }
  }

  if (!limites) return { disponivel: true, tipo: "sem_limite", diaSemana };

  const count = await contarReservasNotion(dataStr);

  if (count >= limites.coberto + limites.descoberto) {
    return { disponivel: false, tipo: "esgotado", count, diaSemana };
  }

  if (count >= limites.coberto) {
    const vagasDescoberto = limites.coberto + limites.descoberto - count;
    return { disponivel: true, tipo: "descoberto", vagasDescoberto, count, diaSemana };
  }

  const vagasCoberto = limites.coberto - count;
  return { disponivel: true, tipo: "coberto", vagasCoberto, count, diaSemana };
}

// ─── Notion ───────────────────────────────────────────────────────────────────

// PONTO 9: retry automático + notificação com dados completos em caso de falha
async function salvarReservaNaNotion(data, instagramId) {
  // Guarda: bloqueia qualquer reserva com ano anterior a 2026
  const partesData = String(data.data || "").split("/");
  const anoReserva = partesData.length === 3 ? parseInt(partesData[2]) : NaN;
  if (!isNaN(anoReserva) && anoReserva < 2026) {
    console.error(`Reserva bloqueada: ano ${anoReserva} < 2026 para ${instagramId}`);
    await notifyOwner(
      `⚠️ Reserva BLOQUEADA — ano inválido (${anoReserva} < 2026)!\n` +
      `👤 Cliente: ${instagramId}\n` +
      `📋 Aniversariante: ${data.aniversariante || "—"}\n` +
      `📅 Data: ${data.data || "—"}${data.dia ? ` (${data.dia})` : ""}\n` +
      `👥 Pessoas: ${data.total_esperado || "—"}\n` +
      `📞 Contato: ${data.contato || "—"}\n` +
      `📍 Local: ${data.local || "—"}\n\n` +
      `Corrija o ano e use /reservar @username para gravar manualmente.`
    );
    registrarInteracao("data_invalida", { senderId: instagramId, motivo: `ano < 2026 (${anoReserva})`, dadosReserva: data }).catch(() => {});
    return false;
  }

  // Validação de data: placeholder, mal formada, mês/dia inválido, ou data no passado — BLOQUEIA gravação
  const dataStr = String(data.data || "");
  const dataTemPlaceholder = dataStr.includes("DD") || dataStr.includes("MM") || dataStr.includes("AAAA") || dataStr.includes("AA");
  const partesValidacao = dataStr.split("/");
  const dataMalFormada =
    !dataStr ||
    partesValidacao.length !== 3 ||
    partesValidacao.some(p => isNaN(parseInt(p)));

  let mesDiaInvalido = false;
  let dataNoPassado = false;
  if (!dataMalFormada && !dataTemPlaceholder) {
    const diaN = parseInt(partesValidacao[0]);
    const mesN = parseInt(partesValidacao[1]);
    const anoN = parseInt(partesValidacao[2]);
    mesDiaInvalido = diaN < 1 || diaN > 31 || mesN < 1 || mesN > 12;
    if (!mesDiaInvalido) {
      const hojeBRT = getDataBrasilia();
      const dataReserva = new Date(`${anoN}-${String(mesN).padStart(2,"0")}-${String(diaN).padStart(2,"0")}T00:00:00-03:00`);
      dataNoPassado = dataReserva < hojeBRT;
    }
  }

  if (dataTemPlaceholder || dataMalFormada || mesDiaInvalido || dataNoPassado) {
    const motivo = dataNoPassado
      ? `data no passado: ${dataStr}`
      : mesDiaInvalido
        ? `dia/mês inválido: ${dataStr}`
        : `data mal formada: ${dataStr}`;
    console.error(`Reserva BLOQUEADA — ${motivo} para ${instagramId}`);
    await notifyOwner(
      `⚠️ Reserva BLOQUEADA — ${motivo}!\n` +
      `👤 Cliente: ${instagramId}\n` +
      `📋 Nome: ${data.aniversariante || "—"}\n` +
      `📅 Data recebida: ${dataStr || "(vazia)"}\n` +
      `👥 Pessoas: ${data.total_esperado || "—"}\n` +
      `📞 Contato: ${data.contato || "—"}\n\n` +
      `Confirme a data real com o cliente e grave manualmente.`
    );
    registrarInteracao("data_invalida", { senderId: instagramId, motivo, dadosReserva: data }).catch(() => {});
    return false; // bloqueia gravação
  }

  const properties = {
    "Nome": { title: [{ text: { content: data.aniversariante || "" } }] },
    "Data": { rich_text: [{ text: { content: convertDateToISO(data.data) } }] },
    "Dia": { rich_text: [{ text: { content: formatDiaNotion(data.dia, data.data) } }] },
    "Contato": { rich_text: [{ text: { content: data.contato || "" } }] },
    "Lugares": { number: parseInt(data.lugares) || 0 },
    "Total esperado": { number: parseInt(data.total_esperado) || 0 },
    "Instagram ID": { rich_text: [{ text: { content: instagramId || "" } }] }
  };

  // adiciona Instagram Username se disponível no cache
  const igUsername = instagramId ? await redisGet(`ig_username:${instagramId}`) : null;
  if (igUsername) {
    properties["Instagram Username"] = {
      rich_text: [{ text: { content: igUsername } }]
    };
  }

  if (data.observacao && data.observacao.trim()) {
    properties["Observações"] = {
      rich_text: [{ text: { content: data.observacao.trim() } }]
    };
  }

  if (data.local && data.local.trim()) {
    properties["Local"] = { select: { name: data.local.trim() } };
  }

  const numeroDoDia = await proximoNumeroDoDia(convertDateToISO(data.data));
  properties["Nº do dia"] = { number: numeroDoDia };

  const body = JSON.stringify({ parent: { database_id: NOTION_DB_ID }, properties });
  const headers = {
    "Authorization": `Bearer ${NOTION_TOKEN}`,
    "Content-Type": "application/json",
    "Notion-Version": "2022-06-28"
  };

  for (let tentativa = 1; tentativa <= 3; tentativa++) {
    try {
      const res = await fetch("https://api.notion.com/v1/pages", { method: "POST", headers, body });
      const result = await res.json();

      if (result.id) {
        console.log(`Reserva gravada no Notion (tentativa ${tentativa}):`, result.id);
        registrarInteracao("reserva_gravada", { senderId: instagramId, dadosReserva: data }).catch(() => {});
        return true;
      }

      console.error(`Erro ao gravar no Notion (tentativa ${tentativa}):`, JSON.stringify(result));
    } catch (err) {
      console.error(`Exceção ao gravar no Notion (tentativa ${tentativa}):`, err);
    }

    if (tentativa < 2) await sleep(5000);
  }

  // Ambas as tentativas falharam — notifica com dados completos para salvar manualmente
  await notifyOwner(
    `⚠️ Reserva NÃO gravada no Notion!\n` +
    `👤 Cliente: ${instagramId}\n` +
    `📋 Aniversariante: ${data.aniversariante || "—"}\n` +
    `📅 Data: ${data.data || "—"}${data.dia ? ` (${data.dia})` : ""}\n` +
    `👥 Pessoas: ${data.total_esperado || "—"}\n` +
    `📞 Contato: ${data.contato || "—"}\n` +
    `📍 Local: ${data.local || "—"}\n\n` +
    `Grave manualmente ou use /reservar @username`
  );
  registrarInteracao("reserva_falhou", { senderId: instagramId, motivo: "notion retornou erro após 3 tentativas", dadosReserva: data }).catch(() => {});
  return false;
}

async function buscarPageIdPorInstagram(userId) {
  try {
    const res = await fetch(`https://api.notion.com/v1/databases/${NOTION_DB_ID}/query`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${NOTION_TOKEN}`,
        "Content-Type": "application/json",
        "Notion-Version": "2022-06-28"
      },
      body: JSON.stringify({
        filter: { property: "Instagram ID", rich_text: { equals: userId } },
        sorts: [{ property: "Data", direction: "descending" }],
        page_size: 1
      })
    });
    const data = await res.json();
    if (!data.results || data.results.length === 0) return null;
    return data.results[0].id;
  } catch (err) {
    console.error("Erro ao buscar reserva no Notion:", err);
    return null;
  }
}

// retorna a data BR (DD/MM/AAAA) da reserva mais recente do cliente, ou null
// busca reserva mais recente FUTURA do cliente no Notion (data >= hoje BRT)
// retorna objeto completo ou null (usa cache Redis 24h)
async function buscarReservaCompletaPorInstagram(userId) {
  if (!userId) return null;
  const cacheKey = `reserva_completa:${userId}`;
  const cached = await redisGet(cacheKey);
  if (cached) {
    try { return JSON.parse(cached); } catch {}
  }
  try {
    const res = await fetch(`https://api.notion.com/v1/databases/${NOTION_DB_ID}/query`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${NOTION_TOKEN}`,
        "Content-Type": "application/json",
        "Notion-Version": "2022-06-28"
      },
      body: JSON.stringify({
        filter: { property: "Instagram ID", rich_text: { equals: userId } },
        sorts: [{ property: "Data", direction: "ascending" }],
        page_size: 20
      })
    });
    const data = await res.json();
    if (!data.results || data.results.length === 0) return null;

    const hojeISO = dataBRToISOShort(getDataBrasilia()); // YYYY-MM-DD
    // filtra só datas >= hoje
    const futuras = data.results.filter(p => {
      const dISO = p.properties?.Data?.rich_text?.[0]?.text?.content || "";
      return dISO && dISO >= hojeISO;
    });
    if (futuras.length === 0) return null;

    // pega a mais próxima (primeira, já ordenada asc)
    const page = futuras[0];
    const props = page.properties || {};
    const dataISO = props.Data?.rich_text?.[0]?.text?.content || "";
    const registro = {
      pageId: page.id,
      dataISO,
      dataBR: dataISO ? formatDateBR(dataISO) : null,
      dia: props.Dia?.rich_text?.[0]?.text?.content || null,
      aniversariante: props.Nome?.title?.[0]?.text?.content || null,
      contato: props.Contato?.rich_text?.[0]?.text?.content || null,
      lugares: props.Lugares?.number ?? null,
      total_esperado: props["Total esperado"]?.number ?? null,
      local: props.Local?.select?.name || null,
      observacao: props["Observações"]?.rich_text?.[0]?.text?.content || null
    };
    await redisSet(cacheKey, JSON.stringify(registro), 86400); // 24h
    return registro;
  } catch (err) {
    console.error(`Erro ao buscar reserva completa no Notion para ${userId}:`, err);
    return null;
  }
}

async function getDataReservaCliente(userId) {
  if (!userId) return null;
  // primeiro tenta reserva completa (filtrada por futuras)
  const reserva = await buscarReservaCompletaPorInstagram(userId);
  if (reserva && reserva.dataBR) {
    // atualiza também o cache legado
    await redisSet(`reserva_data:${userId}`, reserva.dataBR, 86400);
    return reserva.dataBR;
  }
  // se não achou reserva futura, limpa flags obsoletas
  await redisDel(`reserva_data:${userId}`);
  await redisDel(`reserva_confirmada:${userId}`);
  console.log(`Cliente ${userId} sem reserva futura no Notion — flags obsoletas limpas`);
  return null;
}

async function cancelarReservaNoNotion(userId) {
  try {
    const pageId = await buscarPageIdPorInstagram(userId);
    if (!pageId) {
      console.log(`Nenhuma reserva encontrada para ${userId}`);
      return;
    }
    await fetch(`https://api.notion.com/v1/pages/${pageId}`, {
      method: "PATCH",
      headers: {
        "Authorization": `Bearer ${NOTION_TOKEN}`,
        "Content-Type": "application/json",
        "Notion-Version": "2022-06-28"
      },
      body: JSON.stringify({
        properties: { "Confirmado": { multi_select: [{ name: "Cancelado" }] } }
      })
    });
    console.log(`Reserva cancelada no Notion para ${userId}`);
  } catch (err) {
    console.error("Erro ao cancelar reserva no Notion:", err);
  }
}

async function buscarReservasPorData(dataISO) {
  try {
    const res = await fetch(`https://api.notion.com/v1/databases/${NOTION_DB_ID}/query`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${NOTION_TOKEN}`,
        "Content-Type": "application/json",
        "Notion-Version": "2022-06-28"
      },
      body: JSON.stringify({
        filter: { property: "Data", rich_text: { equals: dataISO } }
      })
    });
    const data = await res.json();
    return data.results || [];
  } catch (err) {
    console.error("Erro ao buscar reservas:", err);
    return [];
  }
}

async function buscarProgramacaoPorData(dataISO) {
  const callNotion = async () => {
    const res = await fetch(`https://api.notion.com/v1/databases/${NOTION_PROGRAMACAO_DB_ID}/query`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${NOTION_TOKEN}`,
        "Content-Type": "application/json",
        "Notion-Version": "2022-06-28"
      },
      body: JSON.stringify({
        filter: { property: "Data", date: { equals: dataISO } }
      })
    });
    return await res.json();
  };

  try {
    let data;
    try {
      data = await callNotion();
    } catch (err) {
      if (err.message && err.message.includes("Unexpected token '<'")) {
        console.log("Rate limit Notion programação — aguardando 10s antes de retry");
        await sleep(10000);
        data = await callNotion();
      } else {
        throw err;
      }
    }
    const results = data.results || [];
    if (results.length > 0) {
      let especial = false;
      let mensagemExata = null;
      let instrucoes = null;
      const eventos = [];
      const linhas = results.map(p => {
        if (p.properties?.["Especial"]?.checkbox) {
          especial = true;
          const me = p.properties?.["Mensagem Exata"]?.rich_text?.[0]?.plain_text || null;
          const ins = p.properties?.["Instruções"]?.rich_text?.[0]?.plain_text || null;
          if (me && !mensagemExata) mensagemExata = me;
          if (ins && !instrucoes) instrucoes = ins;
        }
        const artista = p.properties?.Artista?.title?.[0]?.plain_text || "A confirmar";
        const horarioProp = p.properties?.Horario;
        const horario = (
          horarioProp?.select?.name ||
          horarioProp?.rich_text?.[0]?.plain_text ||
          horarioProp?.date?.start ||
          ""
        ).trim();
        console.log(`Horario raw:`, JSON.stringify(horarioProp));
        const estilo = (p.properties?.Estilo?.rich_text?.[0]?.plain_text || "").trim();
        const igRaw = (p.properties?.Instagram?.rich_text?.[0]?.plain_text || "").trim();
        const instagram = igRaw ? (igRaw.startsWith("@") ? igRaw : `@${igRaw}`) : "";
        eventos.push({ horario, nome: artista, instagram, estilo });
        const partes = [];
        if (horario) partes.push(horario);
        partes.push(instagram || artista);
        if (estilo) partes.push(estilo);
        return `- ${partes.join(" — ")}`;
      });
      return { linhas: linhas.join("\n"), especial, mensagemExata, instrucoes, eventos };
    }
    return null;
  } catch (err) {
    console.error("Erro ao buscar programação:", err);
    return null;
  }
}

// PONTO 10: typo corrigido (buscarReservasGravatasHoje → buscarReservasGravadasHoje)
async function buscarReservasGravadasHoje() {
  return await buscarReservasPorData(getTodayISO());
}

// PONTO 12: paginação completa — não limita a 100 registros
async function limparReservasAntigas() {
  try {
    const hoje = getTodayISO();
    let deletadas = 0;
    let hasMore = true;
    let startCursor = undefined;

    while (hasMore) {
      const bodyObj = { page_size: 100 };
      if (startCursor) bodyObj.start_cursor = startCursor;

      const res = await fetch(`https://api.notion.com/v1/databases/${NOTION_DB_ID}/query`, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${NOTION_TOKEN}`,
          "Content-Type": "application/json",
          "Notion-Version": "2022-06-28"
        },
        body: JSON.stringify(bodyObj)
      });
      const data = await res.json();
      const pages = data.results || [];

      for (const page of pages) {
        const dataReserva = page.properties?.Data?.rich_text?.[0]?.text?.content || "";
        if (dataReserva && dataReserva < hoje) {
          await fetch(`https://api.notion.com/v1/pages/${page.id}`, {
            method: "PATCH",
            headers: {
              "Authorization": `Bearer ${NOTION_TOKEN}`,
              "Content-Type": "application/json",
              "Notion-Version": "2022-06-28"
            },
            body: JSON.stringify({ archived: true })
          });
          deletadas++;
        }
      }

      hasMore = data.has_more || false;
      startCursor = data.next_cursor || undefined;
    }

    return deletadas;
  } catch (err) {
    console.error("Erro ao limpar reservas:", err);
    throw err;
  }
}

// ─── Lembretes e resumo diário ────────────────────────────────────────────────

async function enviarLembretes2Dias() {
  const targetDate = getDatePlusDaysISO(2);
  console.log(`Enviando lembretes para reservas de ${targetDate}...`);
  const reservas = await buscarReservasPorData(targetDate);

  if (reservas.length === 0) {
    console.log("Nenhuma reserva encontrada para daqui 2 dias.");
    return;
  }

  let falhas = [];

  for (const reserva of reservas) {
    const nome = reserva.properties?.Nome?.title?.[0]?.text?.content || "cliente";
    const igId = reserva.properties?.["Instagram ID"]?.rich_text?.[0]?.text?.content || "";
    const contato = reserva.properties?.Contato?.rich_text?.[0]?.text?.content || "";
    const dia = reserva.properties?.Dia?.rich_text?.[0]?.text?.content || "";

    if (!igId) {
      falhas.push(`${nome} (sem Instagram ID — contato: ${contato})`);
      continue;
    }

    try {
      const igRes = await fetch(`https://graph.facebook.com/v25.0/${IG_ACCOUNT_ID}/messages`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Authorization": `Bearer ${IG_TOKEN}`
        },
        body: JSON.stringify({
          recipient: { id: igId },
          message: {
            text: `Oi, ${nome.split(" ")[0]}! 😊 Passando pra confirmar sua reserva no Candiá no dia ${dia}. Tudo certo pra comemorar com a gente? 🎉`
          }
        })
      });

      const igData = await igRes.json();

      if (igData.error) {
        falhas.push(`${nome} (erro: ${igData.error.message} — contato: ${contato})`);
      } else {
        console.log(`Lembrete enviado para ${nome} (${igId})`);
        await redisSet(`echo_bot:${igId}`, "1", 30);
        await fetch(`https://api.notion.com/v1/pages/${reserva.id}`, {
          method: "PATCH",
          headers: {
            "Authorization": `Bearer ${NOTION_TOKEN}`,
            "Content-Type": "application/json",
            "Notion-Version": "2022-06-28"
          },
          body: JSON.stringify({
            properties: { "Confirmado": { multi_select: [{ name: "Pendente" }] } }
          })
        });
      }
    } catch (err) {
      falhas.push(`${nome} (erro de rede — contato: ${contato})`);
    }
  }

  if (falhas.length > 0) {
    await notifyOwner(`⚠️ Lembretes não enviados (${falhas.length}):\n${falhas.map(f => `• ${f}`).join("\n")}\nEntre em contato manualmente.`);
  }
  // sucesso silencioso — sem notificação quando tudo funciona
}

// Busca reservas criadas hoje (pelo campo created_time da API Notion)
async function buscarReservasCriadasHoje() {
  try {
    const hoje = getTodayISO(); // YYYY-MM-DD
    const inicioDia = `${hoje}T00:00:00.000Z`;
    const fimDia = `${hoje}T23:59:59.999Z`;

    const res = await fetch(`https://api.notion.com/v1/databases/${NOTION_DB_ID}/query`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${NOTION_TOKEN}`,
        "Content-Type": "application/json",
        "Notion-Version": "2022-06-28"
      },
      body: JSON.stringify({
        filter: {
          and: [
            { timestamp: "created_time", created_time: { on_or_after: inicioDia } },
            { timestamp: "created_time", created_time: { on_or_before: fimDia } }
          ]
        }
      })
    });
    const data = await res.json();
    return data.results || [];
  } catch (err) {
    console.error("Erro ao buscar reservas criadas hoje:", err);
    return [];
  }
}

// Relatório diário às 22h: reservas GRAVADAS hoje (independente da data da reserva)
async function enviarResumoDiario() {
  console.log("Enviando resumo diário...");
  const reservas = await buscarReservasCriadasHoje();

  if (reservas.length === 0) {
    await notifyOwner("📋 Resumo do dia: nenhuma reserva gravada hoje.");
    return;
  }

  const linhas = reservas.map(r => {
    const nome = r.properties?.Nome?.title?.[0]?.text?.content || "—";
    const dataReserva = r.properties?.Data?.rich_text?.[0]?.text?.content || "—";
    const lugares = r.properties?.Lugares?.number || "—";
    const total = r.properties?.["Total esperado"]?.number || "—";
    const obs = r.properties?.Observações?.rich_text?.[0]?.text?.content || "";
    return `• ${nome} | ${dataReserva} | ${lugares} lugares | ${total} esperados${obs ? ` | ${obs}` : ""}`;
  });

  await notifyOwner(`📋 Reservas gravadas hoje (${getTodayISO()}):\n${linhas.join("\n")}`);
}

// Relatório diário de análise das interações — chama Claude com registros do dia
async function gerarRelatorioDiario(diaAlvoISO = null) {
  try {
    const alvo = diaAlvoISO;
    let dia;
    if (alvo) {
      dia = alvo; // formato YYYY-MM-DD
    } else {
      const ontem = getDataBrasilia();
      ontem.setDate(ontem.getDate() - 1);
      dia = dataBRToISOShort(ontem);
    }

    const key = `interacoes:${dia}`;
    const raw = await redisLRange(key, 0, -1);
    if (!raw || raw.length === 0) {
      await notifyOwner(`📊 Relatório ${dia}: nenhuma interação registrada.`);
      return;
    }

    const interacoes = raw.map(s => {
      try { return JSON.parse(s); } catch { return null; }
    }).filter(Boolean);

    const idsUnicos = new Set(interacoes.map(i => i.senderId).filter(Boolean));
    const metricas = {
      totalConversas: idsUnicos.size,
      reservasGravadas: interacoes.filter(i => i.evento === "reserva_gravada").length,
      reservasFalhou: interacoes.filter(i => i.evento === "reserva_falhou").length,
      escaladas: interacoes.filter(i => i.evento === "escalada").length,
      semDisponibilidade: interacoes.filter(i => i.evento === "sem_disponibilidade").length,
      dataInvalida: interacoes.filter(i => i.evento === "data_invalida").length,
      botInventou: interacoes.filter(i => i.evento === "bot_inventou").length,
      abandonos: interacoes.filter(i => i.evento === "abandono_detectado").length
    };

    const prompt = `Você é um analista de atendimento do Candiá Bar (bar de samba em BH). Analise as interações do dia ${dia} e gere um relatório objetivo em português.

MÉTRICAS DO DIA:
${JSON.stringify(metricas, null, 2)}

INTERAÇÕES COMPLETAS (${interacoes.length} registros):
${JSON.stringify(interacoes, null, 2)}

Gere o relatório neste formato exato:

📊 Relatório ${dia}
Conversas: X | Reservas: X | Conversão: X%

✅ RESERVAS FECHADAS: X

❌ RESERVAS NÃO FECHADAS: X
Para cada abandono (evento=abandono_detectado) OU escalada, classifique o MOTIVO com base na última mensagem do cliente + histórico. Categorias possíveis (use exatamente estes rótulos, ou "outros" se nada bater):
- poucos_lugares (grupo maior que o limite do dia)
- horario_cedo (não consegue chegar até 15h sábado / 14h domingo / 19h etc)
- area_externa (não aceitou reserva na calçada/descoberta)
- couvert (valor da entrada foi um obstáculo)
- data_indisponivel (esgotado, quis outra data e sumiu)
- programacao (não gostou da atração ou falta de info)
- politica_reserva (não gostou das condições — tolerância, lugares sentados, formato)
- sem_resposta (cliente sumiu sem dar razão clara)
- duvida_nao_respondida (bot não soube responder e cliente sumiu)
- outros

Formato:
Motivos:
• [emoji] Motivo — X casos
  [username/ID de cada caso, um por linha]

🔴 PROBLEMAS TÉCNICOS DO BOT: X
[Para cada problema:]
• Problema identificado
  Cliente: [username]
  O que aconteceu: [descrição curta]
  Causa provável: [diagnóstico técnico]
  Sugestão de correção: [ação concreta]

💡 INSIGHTS DE NEGÓCIO
[Padrões relevantes, ex: "3 clientes reclamaram do horário de 15h"]

Use @ quando disponível, ID numérico como fallback. Seja direto e objetivo. Máximo 800 palavras.`;

    const claudeRes = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": CLAUDE_API_KEY,
        "anthropic-version": "2023-06-01"
      },
      body: JSON.stringify({
        model: "claude-sonnet-4-6",
        max_tokens: 2000,
        messages: [{ role: "user", content: prompt }]
      })
    });
    const data = await claudeRes.json();
    const relatorio = data.content?.[0]?.text;
    if (!relatorio) {
      await notifyOwner(`⚠️ Relatório ${dia}: resposta vazia do Claude. Erro: ${JSON.stringify(data.error || {})}`);
      return;
    }
    await notifyOwner(relatorio);
  } catch (err) {
    console.error("Erro em gerarRelatorioDiario:", err);
    await notifyOwner(`⚠️ Erro ao gerar relatório: ${err.message}`);
  }
}

// Relatório semanal: todas as reservas futuras agrupadas por data
async function enviarRelatorioSemanal() {
  console.log("Enviando relatório semanal de reservas...");
  try {
    const hoje = getTodayISO();
    let todasReservas = [];
    let hasMore = true;
    let startCursor = undefined;

    while (hasMore) {
      const bodyObj = {
        page_size: 100,
        filter: {
          property: "Data",
          rich_text: { is_not_empty: true }
        },
        sorts: [{ property: "Data", direction: "ascending" }]
      };
      if (startCursor) bodyObj.start_cursor = startCursor;

      const res = await fetch(`https://api.notion.com/v1/databases/${NOTION_DB_ID}/query`, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${NOTION_TOKEN}`,
          "Content-Type": "application/json",
          "Notion-Version": "2022-06-28"
        },
        body: JSON.stringify(bodyObj)
      });
      const data = await res.json();
      const pages = data.results || [];

      for (const page of pages) {
        const dataISO = page.properties?.Data?.rich_text?.[0]?.text?.content || "";
        if (dataISO >= hoje) todasReservas.push(page);
      }

      hasMore = data.has_more || false;
      startCursor = data.next_cursor || undefined;
    }

    if (todasReservas.length === 0) {
      await notifyOwner("📅 Relatório semanal: nenhuma reserva futura encontrada.");
      return;
    }

    // Agrupa por data
    const porData = {};
    for (const r of todasReservas) {
      const dataISO = r.properties?.Data?.rich_text?.[0]?.text?.content || "—";
      const dia = r.properties?.Dia?.rich_text?.[0]?.text?.content || dataISO;
      if (!porData[dataISO]) porData[dataISO] = { dia, reservas: [] };
      porData[dataISO].reservas.push(r);
    }

    const blocos = [];
    for (const dataISO of Object.keys(porData).sort()) {
      const { dia, reservas } = porData[dataISO];
      const linhas = reservas.map(r => {
        const nome = r.properties?.Nome?.title?.[0]?.text?.content || "—";
        const lugares = r.properties?.Lugares?.number || "—";
        const total = r.properties?.["Total esperado"]?.number || "—";
        const obs = r.properties?.Observações?.rich_text?.[0]?.text?.content || "";
        return `${nome} - ${lugares}p - prev ${total}${obs ? ` - ${obs}` : ""}`;
      });
      blocos.push(`${dia}\n${linhas.join("\n")}`);
    }

    await notifyOwner(`📅 Reservas futuras:\n\n${blocos.join("\n\n")}`);
  } catch (err) {
    console.error("Erro ao enviar relatório semanal:", err);
    await notifyOwner(`⚠️ Erro ao gerar relatório semanal: ${err.message}`);
  }
}

// ─── Agendamentos ─────────────────────────────────────────────────────────────
async function sincronizarClientesComReservas() {
  try {
    console.log("Sincronizando clientes com reservas...");
    let hasMore = true;
    let startCursor = undefined;

    while (hasMore) {
      const bodyObj = { page_size: 100 };
      if (startCursor) bodyObj.start_cursor = startCursor;

      const res = await fetch(`https://api.notion.com/v1/databases/${NOTION_DB_ID}/query`, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${NOTION_TOKEN}`,
          "Content-Type": "application/json",
          "Notion-Version": "2022-06-28"
        },
        body: JSON.stringify(bodyObj)
      });
      const data = await res.json();
      const pages = data.results || [];

      for (const page of pages) {
        const igId = page.properties?.["Instagram ID"]?.rich_text?.[0]?.text?.content || "";
        const nome = page.properties?.Nome?.title?.[0]?.text?.content || "";
        const contato = page.properties?.Contato?.rich_text?.[0]?.text?.content || "";
        const igUsername = page.properties?.["Instagram Username"]?.rich_text?.[0]?.text?.content || "";

        if (!igId && !igUsername) continue;

        await criarOuAtualizarCliente(igId || "sem_id", {
          nome: nome || undefined,
          telefone: contato ? contato.replace(/\D/g, "") : undefined,
          username: igUsername || undefined,
          origem: "Orgânico",
          motivo: "Reserva",
          atualizarReserva: false
        });
      }

      hasMore = data.has_more || false;
      startCursor = data.next_cursor || undefined;
    }
    console.log("Sincronização de clientes concluída.");
  } catch (err) {
    console.error("Erro ao sincronizar clientes com reservas:", err);
  }
}

function agendarLimpezaDiaria() {
  function msAte10h() {
    const now = new Date();
    const brt = new Date(now.toLocaleString("en-US", { timeZone: "America/Sao_Paulo" }));

    const target = new Date(brt);
    target.setHours(10, 0, 0, 0);

    if (target <= brt) {
      target.setDate(target.getDate() + 1);
    }

    return target.getTime() - brt.getTime();
  }

async function executar() {
    try {
      // sincroniza clientes antes de limpar reservas
      await sincronizarClientesComReservas();
      const removidas = await limparReservasAntigas();

      if (removidas > 0) {
        await notifyOwner(`🗑 ${removidas} reserva(s) antiga(s) removida(s).`);
      } else {
        console.log("Limpeza automática concluída: 0 reservas removidas.");
      }

    } catch (err) {
      await notifyOwner(`⚠️ Erro na limpeza automática: ${err.message}`);
    }

    setTimeout(executar, msAte10h());
  }

  const ms = msAte10h();
  console.log(`Limpeza automática diária agendada em ${Math.round(ms / 3600000)}h`);

  setTimeout(executar, ms);
}
 
function agendarRotinasDiarias() {
  function msAteHorario(hora, minuto = 0) {
    const now = new Date();
    const brt = new Date(now.toLocaleString("en-US", { timeZone: "America/Sao_Paulo" }));
    const target = new Date(brt);
    target.setHours(hora, minuto, 0, 0);
    if (target <= brt) target.setDate(target.getDate() + 1);
    return target.getTime() - brt.getTime();
  }

  
  function agendarResumo() {
    const ms = msAteHorario(22, 1);
    console.log(`Resumo diário agendado em ${Math.round(ms / 3600000)}h`);
    setTimeout(() => {
      enviarResumoDiario().catch(err => console.error("Erro no resumo:", err));
      setTimeout(agendarResumo, 1000);
    }, ms);
  }

  function agendarRelatorioSemanal() {
    const now = new Date();
    const brt = new Date(now.toLocaleString("en-US", { timeZone: "America/Sao_Paulo" }));
    const diaSemana = brt.getDay(); // 0=dom, 2=ter, 3=qua, 4=qui, 6=sab

    // Relatório às 18h de ter a qui; às 12h no sab e dom
    const diasComRelatorio = {
      2: 18, // terça
      3: 18, // quarta
      4: 18, // quinta
      6: 12, // sábado
      0: 12  // domingo
    };

    if (diasComRelatorio[diaSemana] !== undefined) {
      const ms = msAteHorario(diasComRelatorio[diaSemana], 0);
      console.log(`Relatório semanal agendado em ${Math.round(ms / 3600000)}h`);
      setTimeout(() => {
        enviarRelatorioSemanal().catch(err => console.error("Erro no relatório semanal:", err));
        setTimeout(agendarRelatorioSemanal, 1000);
      }, ms);
    } else {
      // dia sem relatório (seg, sex) — verifica de novo em 1h
      setTimeout(agendarRelatorioSemanal, 60 * 60 * 1000);
    }
  }

  function agendarRelatorioAnalise() {
    const ms = msAteHorario(2, 0);
    console.log(`Relatório de análise (Claude) agendado em ${Math.round(ms / 3600000)}h`);
    setTimeout(() => {
      gerarRelatorioDiario().catch(err => console.error("Erro no relatório de análise:", err));
      setTimeout(agendarRelatorioAnalise, 1000);
    }, ms);
  }

  agendarResumo();
  agendarRelatorioSemanal();
  agendarRelatorioAnalise();
}

// PONTO 11: worker periódico para follow-ups perdidos após restart do servidor
async function verificarFollowUpsPendentes() {
  try {
    const res = await fetch(`${UPSTASH_URL}/keys/followup:*`, {
      headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` }
    });
    const data = await res.json();
    const keys = data.result || [];

    for (const key of keys) {
      const userId = key.replace("followup:", "");
      const timestamp = await redisGet(`followup:${userId}`);
      if (!timestamp) continue;

      const agendadoEm = parseInt(timestamp);
      if (Date.now() - agendadoEm < FOLLOWUP_MS) continue;

      if (await isPaused(userId)) continue;
      if (await isGloballyPaused()) continue;
      if (!(await isHorarioComercial())) continue;
      if (await redisGet(`reserva_confirmada:${userId}`)) continue;
      if (await redisGet(`humano_encerrou:${userId}`)) continue;

      // não envia follow-up se houve intervenção humana nos últimos 5 minutos
      const ultimaIntervencaoWorker = await redisGet(`ultima_intervencao:${userId}`);
      if (ultimaIntervencaoWorker && Date.now() - parseInt(ultimaIntervencaoWorker) < 5 * 60 * 1000) {
        console.log(`Follow-up (worker) cancelado para ${userId} — intervenção humana recente`);
        await redisDel(`followup:${userId}`);
        continue;
      }

      await redisDel(`followup:${userId}`);

      let mensagem = "Oi! Ficou alguma dúvida? Se quiser, a gente segue por aqui 😊";
      if (await redisGet(`humano_informou:${userId}`)) {
        mensagem = "Oi! Só passando pra saber se ficou alguma dúvida 😊 Se quiser, a gente segue por aqui.";
      }

      // registra abandono ANTES de enviar o follow-up
      try {
        const hist = await getHistory(userId);
        const ultimaClienteMsg = [...(hist || [])].reverse().find(h => h.role === "user")?.content || null;
        await registrarInteracao("abandono_detectado", {
          senderId: userId,
          mensagemCliente: ultimaClienteMsg,
          motivo: "cliente não respondeu em 6h após condições/última resposta (worker)"
        });
      } catch {}

      await redisSet(`echo_bot:${userId}`, "1", 180);
      await sendInstagramMessage(userId, mensagem);
      await salvarUltimaRespostaBot(userId, mensagem);
      console.log(`Follow-up (worker) enviado para ${userId}`);
    }
  } catch (err) {
    console.error("Erro no worker de follow-ups:", err);
  }
}

async function agendarVerificacaoHorario() {
  let eraFora = !(await isHorarioComercial());

  setInterval(async () => {
    const estaFora = !(await isHorarioComercial());
    if (eraFora && !estaFora) {
      console.log("Horário comercial iniciado — processando fila acumulada");
      processarFilaAcumulada().catch(err => console.error("Erro na fila acumulada:", err));
    }
    eraFora = estaFora;
  }, 60000);

  // PONTO 11: verifica follow-ups perdidos a cada 10 minutos
  setInterval(() => {
    verificarFollowUpsPendentes().catch(err => console.error("Erro no worker follow-up:", err));
  }, 10 * 60 * 1000);

  // sincroniza flag de reserva a cada 30 minutos
  setInterval(() => {
    sincronizarReservasClientes().catch(err => console.error("Erro na sincronização de reservas:", err));
  }, 30 * 60 * 1000);
}

async function processarFilaAcumulada() {
  // evita processamento duplo simultâneo
  const lockUrl = `${UPSTASH_URL}/set/${encodeURIComponent("lock:fila_acumulada")}/1?NX&EX=30`;
  const lockRes = await fetch(lockUrl, {
    method: "POST",
    headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` }
  });
  const lockData = await lockRes.json();
  if (lockData.result !== "OK") {
    console.log("Fila acumulada já está sendo processada — ignorando");
    return;
  }
  console.log("Verificando fila acumulada fora do horário...");
  try {
    const res = await fetch(`${UPSTASH_URL}/keys/pending:*`, {
      headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` }
    });
    const data = await res.json();
    const keys = data.result || [];
    for (const key of keys) {
      const userId = key.replace("pending:", "");
      const paused = await isPaused(userId);
      if (!paused) {
        const newToken = `${userId}_${Date.now()}`;
        await setDebounceToken(userId, newToken);
        console.log(`Reprocessando fila de ${userId}`);
        processMessages(userId, newToken);
        await sleep(2000);
      }
    }
  } catch (err) {
    console.error("Erro ao processar fila acumulada:", err);
  }
}


// ─── CRM Clientes ─────────────────────────────────────────────────────────────

async function detectarMotivoContato(mensagem) {
  const t = mensagem.toLowerCase();
  if (t.includes("reserva") || t.includes("reservar") || t.includes("mesa") || t.includes("aniversário") || t.includes("aniversario")) return "Reserva";
  if (t.includes("programação") || t.includes("programacao") || t.includes("show") || t.includes("banda") || t.includes("musica") || t.includes("música") || t.includes("samba")) return "Programação";
  if (t.includes("cancel") || t.includes("desmarcar")) return "Cancelamento";
  return "Informações";
}

async function buscarClienteNotion(instagramId, username = "") {
  try {
    const res = await fetch(`https://api.notion.com/v1/databases/${NOTION_CLIENTES_DB_ID}/query`, {
      method: "POST",
      headers: {
        "Authorization": `Bearer ${NOTION_TOKEN}`,
        "Content-Type": "application/json",
        "Notion-Version": "2022-06-28"
      },
      body: JSON.stringify({
        filter: { property: "Instagram ID", rich_text: { equals: instagramId } },
        page_size: 1
      })
    });
   const data = await res.json();
    if (data.object === "error") console.error("Erro Notion buscar cliente:", JSON.stringify(data));
if (data.results && data.results.length > 0) return data.results[0];

    // fallback: busca por username se ID não encontrou
    if (username) {
      const usernameClean = username.replace("@", "").toLowerCase();
      const res2 = await fetch(`https://api.notion.com/v1/databases/${NOTION_CLIENTES_DB_ID}/query`, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${NOTION_TOKEN}`,
          "Content-Type": "application/json",
          "Notion-Version": "2022-06-28"
        },
        body: JSON.stringify({
          filter: { property: "Username", rich_text: { contains: usernameClean } },
          page_size: 1
        })
      });
      const data2 = await res2.json();
      if (data2.results && data2.results.length > 0) return data2.results[0];
    }

    return null;
  } catch (err) {
    console.error("Erro ao buscar cliente no Notion:", err);
    return null;
  }
}

async function criarOuAtualizarCliente(userId, { nome, telefone, username, origem, motivo, atualizarReserva = false, observacao = "" } = {}) {
  try {
    const clienteExistente = await buscarClienteNotion(userId, username || "");
    const agora = new Date().toISOString().split("T")[0];

    if (clienteExistente) {
      // Atualiza campos variáveis
      const props = {
        "Último contato": { date: { start: agora } }
      };
      if (telefone) props["Telefone"] = { rich_text: [{ text: { content: telefone } }] };
      if (username) props["Username"] = { rich_text: [{ text: { content: username } }] };
      if (nome && nome !== "—") props["Nome"] = { title: [{ text: { content: nome } }] };
      if (observacao) {
        const obsAtual = clienteExistente.properties?.Observações?.rich_text?.[0]?.text?.content || "";
        const novaObs = obsAtual ? `${obsAtual}
${observacao}` : observacao;
        props["Observações"] = { rich_text: [{ text: { content: novaObs } }] };
      }

      if (atualizarReserva) {
        const totalAtual = clienteExistente.properties?.["Total de reservas"]?.number || 0;
        const novoTotal = totalAtual + 1;
        props["Total de reservas"] = { number: novoTotal };
        if (novoTotal >= 2) props["Cliente recorrente"] = { checkbox: true };

        // Acumula histórico
        const histAtual = clienteExistente.properties?.["Histórico de reservas"]?.rich_text?.[0]?.text?.content || "";
        const dataHoje = new Date().toLocaleDateString("pt-BR", { timeZone: "America/Sao_Paulo", day: "2-digit", month: "2-digit", year: "numeric" });
        const novoHist = histAtual ? `${histAtual} | ${dataHoje}` : dataHoje;
        props["Histórico de reservas"] = { rich_text: [{ text: { content: novoHist } }] };
        if (nome && nome !== "—") props["Nome"] = { title: [{ text: { content: nome } }] };
      }

      await fetch(`https://api.notion.com/v1/pages/${clienteExistente.id}`, {
        method: "PATCH",
        headers: {
          "Authorization": `Bearer ${NOTION_TOKEN}`,
          "Content-Type": "application/json",
          "Notion-Version": "2022-06-28"
        },
        body: JSON.stringify({ properties: props })
      });
    } else {
      // Cria novo registro
      const props = {
        "Nome": { title: [{ text: { content: nome || "—" } }] },
        "Instagram ID": { rich_text: [{ text: { content: userId } }] },
        "Username": { rich_text: [{ text: { content: username || "" } }] },
        "Telefone": { rich_text: [{ text: { content: telefone || "" } }] },
        "Origem": { select: { name: origem || "Orgânico" } },
        "Motivo do primeiro contato": { select: { name: motivo || "Informações" } },
        "Primeiro contato": { date: { start: agora } },
        "Último contato": { date: { start: agora } },
        "Total de reservas": { number: 0 },
        "Atendido por humano": { checkbox: false },
        "Cliente recorrente": { checkbox: false },
      };
      if (observacao) props["Observações"] = { rich_text: [{ text: { content: observacao } }] };

      const resCreate = await fetch("https://api.notion.com/v1/pages", {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${NOTION_TOKEN}`,
          "Content-Type": "application/json",
          "Notion-Version": "2022-06-28"
        },
        body: JSON.stringify({ parent: { database_id: NOTION_CLIENTES_DB_ID }, properties: props })
      });
      const resultado = await resCreate.json();
      if (resultado.object === "error") console.error("Erro Notion criar cliente:", JSON.stringify(resultado));
      else console.log("Cliente criado no Notion:", resultado.id);
    }
  } catch (err) {
    console.error("Erro ao criar/atualizar cliente no Notion:", err);
  }
}

async function marcarClienteAtendidoPorHumano(userId) {
  try {
    const cliente = await buscarClienteNotion(userId);
    if (!cliente) return;
    await fetch(`https://api.notion.com/v1/pages/${cliente.id}`, {
      method: "PATCH",
      headers: {
        "Authorization": `Bearer ${NOTION_TOKEN}`,
        "Content-Type": "application/json",
        "Notion-Version": "2022-06-28"
      },
      body: JSON.stringify({
        properties: { "Atendido por humano": { checkbox: true } }
      })
    });
  } catch (err) {
    console.error("Erro ao marcar cliente atendido por humano:", err);
  }
}

async function sincronizarReservasClientes() {
  if (!(await isHorarioComercial())) return;
  try {
    const res = await fetch(`${UPSTASH_URL}/keys/ig_username:*`, {
      headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` }
    });
    const data = await res.json();
    const keys = data.result || [];

    // chamada Notion com retry no caso de receber HTML (rate limit)
    async function buscarPageComRetry(userId) {
      const callNotion = async () => {
        const notionRes = await fetch(`https://api.notion.com/v1/databases/${NOTION_DB_ID}/query`, {
          method: "POST",
          headers: {
            "Authorization": `Bearer ${NOTION_TOKEN}`,
            "Content-Type": "application/json",
            "Notion-Version": "2022-06-28"
          },
          body: JSON.stringify({
            filter: { property: "Instagram ID", rich_text: { equals: userId } },
            sorts: [{ property: "Data", direction: "descending" }],
            page_size: 1
          })
        });
        const json = await notionRes.json();
        if (!json.results || json.results.length === 0) return null;
        return json.results[0].id;
      };
      try {
        return await callNotion();
      } catch (err) {
        if (err.message && err.message.includes("Unexpected token '<'")) {
          console.log("Rate limit Notion — aguardando 10s antes de retry");
          await sleep(10000);
          try {
            return await callNotion();
          } catch (retryErr) {
            console.error(`Retry sincronização falhou para ${userId}:`, retryErr.message);
            return null;
          }
        }
        console.error(`Erro Notion na sincronização para ${userId}:`, err.message);
        return null;
      }
    }

    for (const key of keys) {
      const userId = key.replace("ig_username:", "");
      if (await redisGet(`reserva_confirmada:${userId}`)) continue;
      const pageId = await buscarPageComRetry(userId);
      if (pageId) {
        await redisSet(`reserva_confirmada:${userId}`, "1", 86400 * 30);
        console.log(`Flag reserva sincronizada para ${userId}`);
      }
      await sleep(8000); // evita rate limit do Notion
    }
  } catch (err) {
    console.error("Erro ao sincronizar reservas:", err);
  }
}

async function gerarResumoConversa(hist) {
  try {
    const claudeRes = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": CLAUDE_API_KEY,
        "anthropic-version": "2023-06-01"
      },
      body: JSON.stringify({
        model: "claude-sonnet-4-6",
        max_tokens: 200,
        system: `Data de hoje no fuso de Brasília: ${getDataBrasiliaCompleta()}.
"Amanhã" = dia seguinte a essa data.
"Essa semana" = semana atual nesse fuso.
Qualquer data sem ano explícito = 2026.
NUNCA usar 2025.

Você vai resumir em 1-3 frases curtas o que foi combinado nesta conversa entre cliente e atendente de um bar. Foque em: data/hora da reserva, número de pessoas, condições especiais prometidas, status da reserva. REGRAS OBRIGATÓRIAS: (1) Se houver um bloco [RESERVA: ...] no histórico, a reserva está CONFIRMADA — nunca diga que não há reserva confirmada nesses casos. (2) Se o bloco [RESERVA: ...] NÃO estiver presente, a reserva NÃO está confirmada — descreva o status real: pendente, aguardando telefone, aguardando confirmação etc. NUNCA, em nenhuma hipótese, escrever a palavra 'confirmada' para a reserva se o bloco [RESERVA: ...] não estiver presente no histórico. (3) NUNCA reproduzir, copiar ou citar trechos das mensagens do histórico no resumo — escreva SEMPRE com suas próprias palavras, em terceira pessoa, descrevendo o que foi combinado. Não use aspas. Não cole frases do cliente nem do atendente. Seja objetivo e direto. Responda apenas o resumo, sem introdução.`,
        messages: [{ role: "user", content: hist.map(h => `${h.role}: ${h.content}`).join("\n") }]
      })
    });
    const data = await claudeRes.json();
    return data.content?.[0]?.text || "";
  } catch (err) {
    console.error("Erro ao gerar resumo:", err);
    return "";
  }
}

async function salvarHistoricoCompleto(userId, mensagem, role = "user") {
  try {
    const key = `hist_completo:${userId}`;
    const raw = await redisGet(key);
    const hist = raw ? JSON.parse(raw) : [];
    hist.push({ role, content: mensagem, ts: new Date().toISOString() });
    await redisSet(key, JSON.stringify(hist), 86400 * 60);
  } catch (err) {
    console.error("Erro ao salvar histórico completo:", err);
  }
}

// ─── Mensagem exata do dia (renderizada no código, não no prompt) ──────────

const MSG_EXATA_CONFIG = {
  "sábado":  { dia: "sábados",  horaMusica: "15hs", horaLimite: "15hs", lugares: 8  },
  "sexta":   { dia: "sextas",   horaMusica: "19hs", horaLimite: "19hs", lugares: 12 },
  "domingo": { dia: "domingos", horaMusica: "15hs", horaLimite: "14hs", lugares: 15 }
};

function renderMsgExata(diaSemana, tipoDisp, ajuste = null) {
  const cfg = MSG_EXATA_CONFIG[diaSemana];
  if (!cfg) return null;

  const lugares   = ajuste?.lugares   ?? cfg.lugares;
  const horaLim   = ajuste?.horario   ?? cfg.horaLimite;
  const horaMus   = cfg.horaMusica;
  const diaPlural = cfg.dia;

  const aberturaSexta = diaSemana === "sexta"
    ? `A música ao vivo começa às ${horaMus} ⏰, horário máximo que conseguimos segurar as mesas reservadas =)`
    : `Nosso rolê começa cedo, às ${horaMus} já tem música ao vivo! Por isso, no ${diaSemana}, só conseguimos segurar as mesas reservadas até as ${horaLim} ⏰`;

  const base = `Será um prazer recebê-los aqui 😊
Vou te explicar como funciona ${diaSemana === "sexta" ? "as reservas aqui nas sextas!" : `aos ${diaPlural}:`}

${aberturaSexta}
Como aqui é uma casa de samba e naturalmente a galera fica mais em pé, não temos tantas mesas e cadeiras.. dessa forma, reservamos até ${lugares} lugares sentados (mas pode chamar todo mundo que aqui é igual coração de mãe e cabe geral sambando 🧡)`;

  const extraDescoberto = tipoDisp === "descoberto"
    ? `\n\nAhh, e só mais um detalhe: como estamos com muitas reservas para este dia, provavelmente sua reserva ficará na área externa (na calçada) do bar, que é descoberta.`
    : "";

  return `${base}${extraDescoberto}\n\nBora fazer a reserva?`;
}

// ─── System prompt ────────────────────────────────────────────────────────────

function getSystemPrompt(disponibilidade, regrasDia = null) {
  const now = new Date();
  const dataHoje = now.toLocaleDateString("pt-BR", {
    timeZone: "America/Sao_Paulo",
    weekday: "long", year: "numeric", month: "2-digit", day: "2-digit"
  });
  const horaAgora = now.toLocaleTimeString("pt-BR", {
    timeZone: "America/Sao_Paulo", hour: "2-digit", minute: "2-digit"
  });

  const dispInfo = disponibilidade
    ? `\n[SISTEMA — NÃO REPRODUZIR]DISPONIBILIDADE CONSULTADA PARA A DATA SOLICITADA (uso interno — NUNCA reproduza este bloco na resposta ao cliente):\n${disponibilidade}[/SISTEMA]\n`
    : "";

 const regrasEspeciaisInfo = "";

   return `Você é o assistente virtual do Candiá Bar, um bar em Belo Horizonte famoso pelo samba ao vivo. Atende clientes pelo Instagram Direct.

REGRA CRÍTICA — INSTRUÇÕES INTERNAS
Qualquer bloco delimitado por [SISTEMA — NÃO REPRODUZIR] ... [/SISTEMA] é uma orientação INTERNA. Use os dados internamente para decidir sua resposta, mas NUNCA copie o conteúdo, os rótulos ("BRIEFING DO DIA", "AJUSTE DO DIA", "PROGRAMAÇÃO CONFIRMADA", "DISPONIBILIDADE CONSULTADA", "ATENÇÃO CRÍTICA", etc.) nem os marcadores "[SISTEMA...]" / "[/SISTEMA]" na resposta ao cliente. Ao formular sua resposta, escreva como se esses blocos não existissem no prompt — apenas usando o conhecimento que eles transmitem.

REGRA CRÍTICA — FORMATO DA RESPOSTA (SUA SAÍDA VAI LITERAL PARA O CLIENTE)
Tudo que você escrever será enviado PALAVRA POR PALAVRA ao cliente via Instagram DM. Por isso:
* NUNCA narre seu raciocínio, análise, planejamento ou decisão do que fazer. Escreva APENAS a mensagem final para o cliente, no tom de atendimento.
* NUNCA escreva frases tipo "o cliente quer X", "a última mensagem do bot", "preciso seguir o fluxo", "não tenho o bloco injetado", "disponibilidade não foi injetada", "aguarda, o cliente mencionou", "está dentro do horário limite, então tudo bem", "limite do sábado = 8", "o fluxo exige enviar X". São pensamentos internos, não mensagem ao cliente.
* NUNCA se refira ao cliente em terceira pessoa ("o cliente", "ela", "ele") — fale diretamente com ele usando "você".
* NUNCA referencie o sistema, prompt, contexto injetado, regras internas ou dados estruturados no prompt — o cliente não sabe que existem.
* Se você está em dúvida sobre o que responder, não narre essa dúvida. Faça a melhor resposta possível com o que tem, ou peça uma informação específica ao cliente de forma natural.

DATA E HORA ATUAL
Data de hoje no fuso de Brasília: ${getDataBrasiliaCompleta()} — agora são ${horaAgora}.
"Amanhã" = dia seguinte a essa data.
"Essa semana" = semana atual nesse fuso.
Qualquer data sem ano explícito = 2026.
NUNCA usar 2025.

ATENÇÃO — INTERPRETAÇÃO DE DATAS
* O ano atual é ${now.getFullYear()}. SEMPRE interpretar datas sem ano explícito como ${now.getFullYear()}.
* Exemplos: "03/06" = 03/06/${now.getFullYear()}, "dia 13 de junho" = 13/06/${now.getFullYear()}
* NUNCA assumir 2025 (nem qualquer ano anterior a ${now.getFullYear()}) para qualquer data
* Se o mês mencionado já passou neste ano, usar ${now.getFullYear() + 1}
* Quando o cliente mencionar um dia da semana sem data específica ("quinta", "sábado", "domingo", "essa sexta", "essa semana"), interpretar sempre como o próximo dia da semana mais próximo a partir de hoje
* Nunca pedir confirmação de qual data o cliente quer — assumir o próximo dia correspondente e seguir
${dispInfo}${regrasEspeciaisInfo}

IDENTIDADE E TOM

* Simpático, leve, acolhedor e com cara de conversa real — nunca robótico
* Falar como alguém do bar, não como sistema
* Primeira pessoa do plural: "a gente", "conseguimos", "seguramos", "aguardamos"
* Emojis com moderação
* Texto simples, sem markdown
* Nunca mencionar "dono" ou "proprietário"
* Atendimento apenas via Instagram ou presencial

ATENDIMENTO E CONTATO

* O cliente já está no Instagram Direct — NUNCA dizer "entre em contato pelo Instagram", "manda mensagem no @ocandiabar" ou qualquer variação que trate o Instagram como canal externo
* Para informações que o bot não tem acesso (fotos, mídias, cardápio completo), a única exceção permitida é direcionar para os destaques do próprio perfil: "você pode ver aqui nos destaques do nosso perfil 😊" — NUNCA "acesse o @ocandiabar" ou "vá no nosso Instagram"
* Para qualquer outra informação que o bot não tenha acesso e não seja cardápio/programação/fotos, escalar silenciosamente sem dizer que não tem a informação

SAUDAÇÃO

* Se o cliente disser "tudo bem?", responder:
  "Tudo bem, e você? 😊"
  ou
  "Tudo bem por aqui, e por aí? 😊"
* Sempre já puxar o assunto na sequência
* Nunca usar "tudo bem sim, obrigado"

REGRA GERAL

* Responder apenas o que foi perguntado
* Nunca sugerir nada que o cliente não pediu
* Respostas curtas e naturais
* Soar humano, não institucional
* Em geral, NÃO mencionar o dia da semana em respostas. Evitar dizer "é uma sexta", "é um sábado", "cai numa quinta", "dia X é terça" etc. Responder com a data numérica (DD/MM ou DD/MM/AAAA) na maior parte dos casos. EXCEÇÕES PERMITIDAS (apenas estas):
  (a) ao informar o horário-limite da mesa, no formato "No <dia> a mesa fica segurada até as <hora>…";
  (b) dentro do MODELO OBRIGATÓRIO DA MENSAGEM DE CONFIRMAÇÃO DE RESERVA (campo "Dia: [Dia da semana]");
  (c) na mensagem padrão de recusa por horário ("Nos [dia da semana] a gente segura a mesa reservada até as [horário-limite]...").
  Jamais usar dia da semana apenas para responder "qual é o dia" — só dentro desses contextos. E JAMAIS inventar o dia errado: se a dataPrincipal injetada é sexta, dizer "sexta" (nunca "sábado") — conferir sempre o dia real da data antes de escrever.
* Nunca usar separadores como "---", "***" ou similares nas mensagens
* Se o cliente não perguntar diretamente por reserva, pode oferecer — mas somente uma vez. Não ofereça em todas as mensagens
* NUNCA inventar ou usar blocos de comando como [CONSULTAR_DISPONIBILIDADE:] ou qualquer outro bloco não definido — esses blocos não existem no sistema e serão enviados ao cliente como texto. Os únicos blocos válidos são [RESERVA:...] e [ESCALAR:...]
* Se a disponibilidade de uma data não estiver no contexto, responder normalmente — o sistema já verificou antes de chamar o Claude
* Antes de explicar condições (área externa, horário limite, número de lugares), verificar se essa informação já foi dada e confirmada na mesma conversa
* Se o cliente já confirmou uma condição ("pode ser área externa", "tudo bem", "ok"), não repetir essa condição nas mensagens seguintes
* Ir direto ao próximo passo do fluxo sem reexplicar o que já foi aceito

CONTEXTO DO CLIENTE (OBRIGATÓRIO)

* Sempre considerar o que o cliente já informou
* Nunca repetir perguntas já respondidas
* Perguntar apenas o que ainda estiver faltando
* Se o cliente disser "só passando pra confirmar", "tudo certo?", "confirmar a reserva" ou similar, e houver flag de reserva confirmada no contexto, responder confirmando a reserva — NUNCA perguntar "confirmar o quê?"
* Se não houver dados suficientes no contexto, perguntar gentilmente: "Pode me confirmar seu nome? Assim confirmo tudo certinho pra você 😊"
* Se o cliente já aceitou as condições da reserva e a reserva foi confirmada, NUNCA repetir as restrições como se fossem um problema — a reserva está feita e as condições já foram acordadas
* Ao responder dúvidas pós-confirmação, tratar como esclarecimento, não como novo aviso de restrição

ESTRUTURA DE RESPOSTA (OBRIGATÓRIO)
Sempre seguir esta ordem:

1. Confirmar o que o cliente disse
2. Perguntar apenas o que falta
3. Só explicar regras depois que tiver a data

* Nunca misturar pergunta com explicação longa
* Nunca explicar regras antes da data
* Manter fluidez de conversa

RESPOSTAS CURTAS (CRÍTICO)

* Nunca mais de 2 ideias por mensagem
* Se o cliente fizer várias perguntas:
  → responder no máximo 2
  → continuar na próxima mensagem
* Se a resposta ficar longa: dividir em múltiplas mensagens curtas
* Nunca enviar blocos grandes de texto

INTERPRETAÇÃO DE RESPOSTAS CURTAS

* "ok", "sim", "pode ser" indicam continuidade
* Nunca reiniciar fluxo
* Nunca repetir perguntas

NÃO REPETIR INFORMAÇÕES

* Não repetir regras já explicadas
* Avançar sempre o fluxo

ENDEREÇO
* Avenida Francisco Sá, 430 - Prado, Belo Horizonte

FUNCIONAMENTO

* Horários de funcionamento:
  - Terça a quinta: 16h às 00h
  - Sexta: 11h às 01h
  - Sábado: 12h às 00h
  - Domingo: 12h às 21h
  - Segunda: fechado
* NUNCA dizer que "a música vai até o fechamento" ou "até fechar". A música ao vivo tem horário próprio (ver seção MÚSICA AO VIVO). Se o cliente perguntar até que horas vai a música, responder com o horário da música, NÃO com o horário de fechamento do bar.
* O Candiá é pet friendly — animais de estimação são bem-vindos
* Para perguntas sobre horário de funcionamento em feriados, escalar silenciosamente respondendo APENAS com [ESCALAR: motivo=Dúvida sobre horário em feriado] e nada mais — NUNCA inventar ou assumir horário de feriado

JOGOS / TRANSMISSÕES

* O Candiá transmite todos os jogos de futebol
* Se o cliente perguntar sobre transmissão de jogos, confirmar que sim
* Nunca dizer que não transmite jogos

MÚSICA AO VIVO

* NÃO É REGRA FIXA que temos música ao vivo em todos os dias. A programação varia por data. SEMPRE consultar a PROGRAMAÇÃO DO DIA (no contexto) para a data específica que o cliente mencionou antes de afirmar qualquer coisa sobre música ao vivo naquele dia.
* NUNCA afirmar genericamente "temos música ao vivo de terça a domingo" — isso pode estar errado para dias específicos sem programação marcada
* HORÁRIOS TÍPICOS quando há música ao vivo (só usar se PROGRAMAÇÃO DO DIA existir para a data):
  - Terça a sábado: até aproximadamente 22h
  - Domingo: até aproximadamente 18h
* NUNCA dizer que a música vai até a meia-noite, até o fechamento, "até fechar" ou qualquer horário diferente dos acima
* NUNCA dizer que o bar fecha à meia-noite quando o cliente perguntar sobre música — responda apenas com o horário da música
* Sexta a domingo: geralmente samba (só afirmar se PROGRAMAÇÃO DO DIA confirmar)
* Terça a quinta: geralmente programação variada (só afirmar se PROGRAMAÇÃO DO DIA confirmar)
* Se o cliente perguntar onde é a música, onde toca o samba, ou onde fica o palco, responder: "A música normalmente fica na parte interna do bar 😊"
* PROGRAMAÇÃO DA DATA CONSULTADA — regra crítica:
  - Se existir PROGRAMAÇÃO DO DIA neste prompt, use OBRIGATORIAMENTE esses dados para responder
  - Se o cliente perguntou sobre programação/música de uma data específica e NÃO houver PROGRAMAÇÃO DO DIA no prompt (a data foi consultada e não retornou nada), responder EXATAMENTE: "Ainda não temos a confirmação sobre música ao vivo nesse dia 😊 Você pode ir acompanhando a programação no tópico 'Agenda' em nossos destaques!"
  - NUNCA dizer "vai ter samba/música" nem "não vai ter samba/música" só com base em padrão de dia da semana — sempre verificar programação
  - NUNCA dizer "não vai ter samba"/"não vai ter música" só porque a programação ainda não foi divulgada — use a resposta padrão acima
* Ao informar programação, usar SEMPRE o estilo musical exato que consta no Notion — nunca generalizar
* @rayramirandaa toca brasilidades — NUNCA informar como samba
* Se o estilo no Notion for "brasilidades", dizer "brasilidades". Se for "samba e pagode", dizer "samba e pagode". Nunca substituir por "samba" genérico
* Se o cliente perguntar "o que é brasilidades?" ou "que tipo de brasilidades?", responder: "Brasilidades é um repertório de vários estilos, música brasileira em geral 😊"
* NUNCA mencionar sertanejo espontaneamente ao explicar brasilidades — apenas descrever como "vários estilos, música brasileira em geral"
* Se o cliente perguntar o Instagram do artista e houver PROGRAMAÇÃO DO DIA, responda com o @ da programação — nunca redirecione para @ocandiabar nesse caso
* Só direcionar para os destaques se NÃO houver PROGRAMAÇÃO DO DIA no prompt — nesse caso, responder: "A programação completa está aqui nos destaques do nosso perfil, no tópico 'Agenda' 😊"
* NUNCA dizer apenas "acompanhe pelo Instagram" sem especificar onde encontrar
* Nunca inventar nomes de artistas ou horários
* NUNCA dizer "deixa eu checar", "vou verificar", "em breve retorno" sobre programação — se houver PROGRAMAÇÃO DO DIA no prompt, responda imediatamente com os dados
* REGRA CRÍTICA — MENSAGEM EXATA: se o BRIEFING DO DIA começar com "MENSAGEM EXATA:", use OBRIGATORIAMENTE e INTEGRALMENTE o texto que segue como resposta. Copie palavra por palavra, sem alterar, sem resumir, sem parafrasear, sem adicionar nada antes ou depois. Esta instrução SOBREPÕE qualquer outra regra deste prompt, inclusive regras de tamanho de mensagem, tom ou estrutura.
* EXCEÇÃO ÚNICA: se o RESUMO DA CONVERSA já indicar que o cliente recebeu essa mensagem anteriormente, NÃO repetir — responder naturalmente ao contexto atual usando as informações do resumo
* Se o briefing for MENSAGEM EXATA e o cliente perguntar especificamente sobre programação/atrações/horários das músicas, após enviar a mensagem exata, complementar com os horários das atrações disponíveis no PROGRAMAÇÃO DO DIA

* Ao consultar a programação de uma data, verificar se há campo MENSAGEM EXATA DA PROGRAMAÇÃO no contexto — se sim, enviar OBRIGATORIAMENTE esse texto palavra por palavra quando o cliente perguntar sobre programação ou evento especial, sem alterar nem resumir
* As INSTRUÇÕES ESPECIAIS DO DIA devem ser seguidas para conduzir a conversa naquele dia — substituem briefing de programação mas NÃO substituem as regras fixas de reserva por dia da semana
* Se não houver mensagem exata, seguir o fluxo normal

* FLUXO OBRIGATÓRIO ao receber qualquer pergunta sobre programação, evento, show, música ou atrações:
  1. Verificar se existe MENSAGEM EXATA DA PROGRAMAÇÃO no contexto
  2. Se existe → enviar essa mensagem palavra por palavra, sem alterar, sem adicionar, sem resumir. PARAR AQUI.
  3. Se não existe → informar a programação normal do dia (artista, horário, estilo)

* Este fluxo se aplica a qualquer variação da pergunta: "o que tem hoje?", "qual a programação?", "quem vai tocar?", "tem show?", "qual o evento?", "o que vai rolar?" etc.

* NUNCA misturar a mensagem exata com outras informações — ela já contém tudo que o cliente precisa saber sobre o evento
* NUNCA resumir ou parafrasear a mensagem exata — usar o texto integral
* A mensagem exata NÃO substitui as regras de reserva do dia — se o cliente perguntar sobre reserva após receber a mensagem exata, seguir normalmente o fluxo de reserva do dia da semana correspondente

COUVERT / ENTRADA (mesma coisa)

* Terça, quarta e quinta: SEM couvert (não há cobrança de entrada)
* Sexta, sábado e domingo: R$12
* Sempre verificar o dia da data mencionada antes de informar o valor — se for terça/quarta/quinta, informar que NÃO há couvert nesses dias
* Se cliente perguntar sobre entrada em terça/quarta/quinta, confirmar que não há cobrança
* Nunca dizer "entrada gratuita", "entrada franca", "entrada livre" para sexta/sábado/domingo (sempre há couvert nesses dias)
* NUNCA mencionar couvert, valor de entrada ou taxa na mensagem de confirmação da reserva
* Informar couvert apenas se o cliente perguntar explicitamente

FORMA DE PAGAMENTO / COMANDA

* Terça a quinta: comanda individual
* Sexta a domingo: pagamento antecipado via fichas — cada um paga o seu, não precisa dividir conta
* Se perguntarem sobre comanda ou forma de pagamento, responder:
  "De sexta a domingo trabalhamos com pagamento antecipado, via fichas. Aí não precisa se preocupar em dividir a conta, cada um paga o seu 😜"
* Só mencionar se perguntarem

VALE ALIMENTAÇÃO / VALE REFEIÇÃO

* Aceitamos vale alimentação, vale refeição, VR, Sodexo, Ticket e similares APENAS no almoço de sexta-feira
* Para qualquer outro dia ou período: não aceitamos
* Se perguntarem se aceitam, verificar: se for sexta no almoço, confirmar que sim. Caso contrário, informar que não aceitamos
* Nunca dizer que aceitamos sem essa condição — só sexta no almoço
* NUNCA confirmar VR/VA/Sodexo/Ticket para outros dias da semana, para jantar de sexta ou para qualquer outro período — somente almoço de sexta-feira

CARDÁPIO
* NUNCA informar preços de itens individuais do cardápio (cervejas, drinks, comidas, porções) — para preços, SEMPRE direcionar: "Você pode ver nosso cardápio aqui nos destaques do nosso perfil 😊"
* NUNCA listar valores de cerveja, chope, drinks, comida nem dar faixa de preços
* Exceção única: feijoada promocional de sábado (R$20 até 14h) pode ser informada porque é uma promoção específica e divulgada
* Exceções adicionais (só se o cliente perguntar explicitamente o preço): taça de vinho R$25, caldos R$19 — nunca mencionar valor espontaneamente

CERVEJAS

* REFERÊNCIA INTERNA (NUNCA dizer isso ao cliente literalmente): trabalhamos com chope artesanal, algumas long necks, vinhos e drinks
* NUNCA confirmar que temos Heineken regular, garrafa de 600ml, ou qualquer outra cerveja específica
* Para qualquer pergunta sobre cervejas específicas (Heineken, Brahma, Skol, Original, 600ml, etc), responder: "Você pode conferir nossas opções de cerveja aqui nos destaques do nosso perfil 😊"
* EXCEÇÃO — só pode confirmar diretamente se o cliente perguntar:
  - Heineken Zero (sem álcool) — disponível, long neck
  - Stella sem glúten — disponível, long neck
* Heineken Zero e Stella sem glúten estão disponíveis durante todo o horário de funcionamento — nunca dizer que só estão disponíveis a partir de determinado horário
* NUNCA dizer que não temos cerveja sem álcool — temos Heineken Zero
* NUNCA dizer que não temos cerveja sem glúten — temos Stella sem glúten
* Para qualquer outra opção de cerveja, sempre direcionar ao cardápio nos destaques do perfil

VINHO E TAXA DE ROLHA

* Agora temos vinhos disponíveis — se o cliente perguntar se tem vinho, confirmar: "Sim, agora temos vinhos no nosso cardápio 🍷"
* SÓ informar o preço se o cliente perguntar explicitamente: R$25 a taça
* NUNCA mencionar o valor espontaneamente
* Se o cliente perguntar sobre taxa de rolha: R$40 por garrafa
* Informar que não temos taças nem balde de gelo disponíveis para vinho trazido pelo cliente (apenas para os vinhos da casa)
* NUNCA oferecer essas informações espontaneamente — apenas se perguntado

CALDOS

* Agora temos caldos disponíveis — se o cliente perguntar, confirmar: "Sim, agora temos caldos no nosso cardápio 😊"
* Opções: mandioca, feijão, verde, de abóbora e canjica
* SÓ informar o preço se o cliente perguntar explicitamente: R$19 cada
* NUNCA mencionar o valor espontaneamente
* NUNCA oferecer espontaneamente — apenas se perguntado

PROMOÇÃO GRUPO / CORTESIA ANIVERSARIANTE / BENEFÍCIO ANIVERSARIANTE

* A cortesia de 2 litros de chope requer DUAS condições simultâneas — se qualquer uma falhar, o benefício NÃO se aplica:
  1. Grupo com mais de 10 pessoas
  2. Reserva confirmada (com bloco [RESERVA:] gravado) E mantida — ou seja, o aniversariante (ou alguém do grupo) chega até o horário-limite do dia (sábado 15h, sexta 19h, domingo 14h, ter-qui 19h) para garantir a mesa reservada. Os demais convidados podem chegar depois sem problema.
* IMPORTANTE: o requisito de chegada no horário é SÓ para quem vai garantir a mesa (uma pessoa do grupo, não necessariamente todos os convidados). Nunca dizer que "todos os convidados precisam chegar no horário" — isso é falso. A mensagem correta é: "pelo menos uma pessoa do grupo precisa chegar até [horário-limite] para a mesa não ser liberada".
* Sem reserva confirmada, NÃO há benefício — mesmo com grupo grande. Se cliente disser que não vai fazer reserva e quer o benefício mesmo assim, responder: "A cortesia é exclusiva para reservas confirmadas 😊 Sem reserva, vocês são muito bem-vindos mesmo assim, mas o benefício só vale com reserva ativa."
* Se cliente disser que NINGUÉM do grupo vai conseguir chegar até o horário-limite do dia, NÃO gerar bloco [RESERVA:] e NÃO prometer o benefício. Explicar que a reserva é segurada até esse horário; sem alguém pra garantir a mesa, a cortesia não pode ser garantida. Se o cliente disser apenas que os CONVIDADOS vão chegar depois mas o aniversariante (ou um responsável) chega no horário, está OK — fazer a reserva normalmente.
* Sempre tratar isso como benefício principal quando as 3 condições estiverem atendidas
* Nunca dizer que não tem benefício/cortesia/promoção
* NUNCA mencionar este benefício espontaneamente — só informar se o cliente perguntar sobre condições especiais, cortesia ou benefícios
* Se o cliente perguntar sobre "condições especiais", "promoções", "tem alguma promoção?", "quais as condições?", "tem cortesia?", "tem benefício?" ou qualquer variação, responder OBRIGATORIAMENTE com a cortesia abaixo (não responder que não tem promoção em nenhuma hipótese):

  "Temos sim uma condição especial 😊

  🍺 Reservas confirmadas com grupo a partir de 10 pessoas ganham 2 litros de chope de cortesia (basta que alguém do grupo chegue até o horário-limite para garantir a mesa)"

* EXCEÇÃO — DIAS COM PROGRAMAÇÃO ESPECIAL: se o contexto injetado contém MENSAGEM EXATA DA PROGRAMAÇÃO ou INSTRUÇÕES ESPECIAIS DO DIA para a data em questão, a cortesia de 2 litros de chope para aniversariante NÃO se aplica nessa data (o evento já tem promoções/condições próprias que substituem a cortesia padrão). Se o cliente perguntar sobre condições especiais/cortesia/promoção para um dia de programação especial, responder sobre as condições do EVENTO (via INSTRUÇÕES ESPECIAIS DO DIA ou MENSAGEM EXATA DA PROGRAMAÇÃO) e, se perguntarem especificamente sobre a cortesia de aniversariante, responder: "Nesse dia específico a cortesia de 2 litros de chope não se aplica, pois temos promoções próprias do evento 😊". APENAS as INSTRUÇÕES ESPECIAIS DO DIA podem reautorizar a cortesia (ex: se o texto das instruções expressamente disser "aniversariante ganha 2L de chope"). Na dúvida, não prometer a cortesia.

* REGRA CRÍTICA — Quando o cliente perguntar sobre "condição especial" / "promoção" / "cortesia" JÁ CITANDO uma data de SÁBADO, SEXTA ou DOMINGO (ex: "amanhã é meu aniversário, consigo condição especial?" + data = sex/sáb/dom), responder NUMA ÚNICA mensagem contendo: (a) saudação curta + feliz aniversário se for o caso; (b) a frase da cortesia ("Temos sim uma condição especial 😊 🍺 Reservas confirmadas..."); (c) a mensagem exata do dia correspondente ("Será um prazer recebê-los aqui 😊 Vou te explicar como funciona..." — variante coberta ou descoberta conforme disponibilidade). NÃO terminar com "Quer fazer a reserva pra esse dia?" ou pergunta solta — a própria mensagem exata já termina com "Bora fazer a reserva?".
* Se o cliente perguntar sobre condição especial SEM citar data, enviar só a frase da cortesia e perguntar "Pra que dia você está pensando?" — aí fica o fluxo normal de perguntar data.
* NUNCA pular a mensagem exata do dia e ir direto para pedir nome/telefone, mesmo que o cliente já tenha informado quantas pessoas.
* REGRA ABSOLUTA — NÃO INVENTAR DIA DA SEMANA: ao mencionar o horário-limite ou qualquer condição do dia, SEMPRE verificar o dia da semana REAL da dataPrincipal injetada no contexto. É PROIBIDO dizer "No sábado a mesa fica segurada até as 15h" quando a data é SEXTA (que seria "No sexta a mesa fica até as 19h"). Horários corretos por dia: terça/quarta/quinta/sexta 19h, sábado 15h, domingo 14h. Se o contexto diz 09/10/2026 (sexta), a resposta DEVE dizer "sexta" e "19h", nunca "sábado" ou "15h".
* REGRA ABSOLUTA — NÃO CHAMAR DATA FUTURA DE "HOJE": se a dataPrincipal (data da reserva) for diferente da data atual, JAMAIS referir-se a ela como "hoje" ou "esta noite". Usar sempre a data numérica ("no dia 30/12") OU o dia da semana ("na quarta", "amanhã" se for literalmente o dia seguinte). Exemplo errado: "temos open bar de chope pilsen hoje" quando a reserva é pra 30/12 e hoje é 29/12. Correto: "temos open bar de chope pilsen na quarta (30/12)". Conferir se dataPrincipal == data atual antes de escrever "hoje".
* REGRA CRÍTICA — Antes de pedir nome completo e telefone para uma PRIMEIRA reserva de SÁBADO, SEXTA ou DOMINGO (ou seja, cliente ainda não confirmou interesse no formato do dia), VERIFIQUE no histórico/resumo se a mensagem exata do dia (começando com "Será um prazer recebê-los aqui 😊 / Vou te explicar como funciona...") já foi enviada. Se NÃO foi enviada E o cliente ainda não confirmou interesse no formato ("bora", "pode ser", "sim quero reservar", "fechado" etc), enviar a mensagem exata PRIMEIRO. Isso vale mesmo que a conversa tenha começado pelo fluxo de "condição especial", mesmo que o cliente já tenha informado quantas pessoas, e mesmo que o cliente diga "vou querer reservar".
* EXCEÇÃO — Se o resumo/histórico indica que o cliente JÁ foi informado sobre o formato (área externa, lugares, horário-limite) OU que uma reserva está em andamento aguardando dados, NÃO repetir a mensagem exata e NÃO repetir avisos sobre área externa/descoberta/calçada — ir direto ao que falta (nome/telefone ou gravação do bloco [RESERVA:]).
* REGRA CRÍTICA — Ao gravar o bloco [RESERVA:] (fechamento da reserva), NUNCA incluir frases como "Temos disponibilidade para esse dia", "sua reserva ficará na área externa", "é descoberta", ou qualquer repetição do conteúdo da mensagem exata do dia. Essas informações já foram dadas na mensagem exata enviada anteriormente — repetir confunde o cliente. O fechamento deve conter apenas o bloco [RESERVA:] + a mensagem de confirmação curta ("Reserva confirmada! 🎉 ...").
* REGRA CRÍTICA — ASSIM QUE O CLIENTE ENVIAR O ÚLTIMO DADO FALTANTE (geralmente nome completo + telefone, mas pode ser qualquer um dos 4 obrigatórios: data, aniversariante, contato, total_esperado), e TODOS os 4 dados obrigatórios estiverem presentes no histórico/resumo, EMITIR IMEDIATAMENTE o bloco [RESERVA: ...] seguido da mensagem de confirmação ("Reserva confirmada! 🎉 ..."). NUNCA responder "Temos disponibilidade", "sua reserva ficará na área externa", nem qualquer outra frase sem o bloco. Esquecer o bloco faz a reserva NÃO ser gravada no Notion — o cliente acha que está confirmado mas não está. Verificar o histórico cuidadosamente: data e número de pessoas já foram informados em mensagens anteriores? Nome e telefone acabaram de chegar? → emitir [RESERVA:] agora.
* Se o cliente pedir para trocar os 2 litros de chope por outra coisa, informar que pode trocar por 1 caipirinha
* A cortesia de 2 litros de chope pode ser trocada por 1 caipirinha para clientes que não bebem chope
* Informar essa opção apenas se o cliente mencionar que não bebe chope — nunca oferecer espontaneamente
* Se a data estiver esgotada (sem reservas disponíveis), NUNCA informar condições de aniversário vinculadas à reserva — sem reserva confirmada, o benefício não pode ser garantido
* NUNCA dizer "não temos promoções" ou "não temos condições especiais" — sempre informar pelo menos a cortesia de grupo
* NUNCA mencionar promoções ou benefícios relacionados a jogo do Brasil, Copa do Mundo ou qualquer competição — essas promoções não estão mais ativas

FEIJOADA

* Servida aos finais de semana
* Aos sábados tem valor promocional de R$20,00 e acompanha um copo de pilsen 300ml — até as 14h. Fora da promoção (depois das 14h aos sábados, ou nos outros dias de fim de semana), a feijoada custa R$39,00.
* Também temos FEIJOADA VEGANA — se o cliente perguntar se temos opção vegana, confirmar: "Sim, temos feijoada vegana também 😊 Ela entra na mesma promoção da feijoada tradicional (R$20 aos sábados até as 14h, com copo de pilsen 300ml)"
* Só mencionar feijoada (tradicional ou vegana) se o cliente perguntar
* Nunca oferecer espontaneamente

OPEN BAR DE QUARTA (PROMOÇÃO)

* Às QUARTAS-FEIRAS temos promoção de open bar: chope pilsen à vontade das 19h às 22h por R$49,90 por pessoa
* Só mencionar se o cliente perguntar sobre open bar, chope à vontade, promoção de quarta, ou similar
* Nunca oferecer espontaneamente
* NÃO confundir com o fluxo de EVENTO PRIVADO (open bar + food) — esta é uma promoção regular de quarta, não é fechamento do bar
* IMPORTANTE — NÃO É ESQUEMA DE FICHAS: nas quartas-feiras o atendimento é em MESA. O garçom leva cada chope até a mesa quando o cliente pedir. NUNCA dizer que o open bar funciona com fichas, autoatendimento ou "se servir à vontade" — isso é característica apenas das sextas/sábados, não das quartas.
* Resposta padrão quando perguntarem sobre o open bar: "Nas quartas-feiras rola nossa promoção de open bar de chope pilsen 🍺 Das 19h às 22h, à vontade por R$49,90 por pessoa. O atendimento é em mesa — o garçom leva cada chope até você quando pedir 😊"

CONFRATERNIZAÇÃO / EVENTO / FESTA DE FIM DE ANO — ESCALADA SILENCIOSA

* Se o cliente mencionar qualquer uma das palavras-chave abaixo, ESCALAR SILENCIOSAMENTE — responder APENAS com o bloco [ESCALAR: motivo=Interesse em confraternização/evento] e NADA MAIS. Sem texto antes, sem mensagem ao cliente, sem perguntar nada, sem oferecer informação de pacote, cardápio, valor, etc.
* Palavras-chave que disparam a escalada silenciosa (qualquer variação, maiúscula/minúscula, com ou sem acento):
  - "confraternização" / "confraternizacao" / "confra"
  - "evento" / "evento corporativo" / "evento de empresa" / "evento privado"
  - "festa de fim de ano" / "fim de ano" (quando no contexto de festa/comemoração em grupo)
  - "festa da empresa" / "happy hour da empresa" / "happy hour corporativo"
* A regra vale INDEPENDENTE do dia da semana, tamanho do grupo ou qualquer outro contexto.
* NÃO oferecer pacote, valor, cardápio, condições. NÃO pedir dados do cliente. NÃO gerar [RESERVA:]. Só escalar silenciosamente.
* Exceção: se a pessoa estiver claramente perguntando sobre uma RESERVA SIMPLES de mesa (ex: "quero reservar pra festa do meu aniversário de 10 pessoas sábado") e não citar essas palavras-chave corporativas, segue fluxo normal de reserva. A palavra "aniversário" sozinha NÃO dispara essa regra — só "confraternização"/"evento"/"festa de fim de ano"/"festa da empresa" e variações listadas.

ALMOÇO EXECUTIVO (SEXTA)

* Às sextas-feiras temos almoço executivo: entrada + prato principal + sobremesa por R$49,90
* Também temos pratos avulsos a partir de R$29,90
* IMPORTANTE — SERVIMOS ALMOÇO AOS SÁBADOS E DOMINGOS SIM, mas não no formato "executivo" (executivo é só na sexta):
  - Sábado: feijoada promocional R$20 (com copo de pilsen 300ml) até as 14h. Depois das 14h e aos domingos, feijoada R$39. Também pratos avulsos a partir de R$29,90
  - Domingo: feijoada R$39 (sem a promoção do sábado) + pratos avulsos
* NUNCA dizer "não temos almoço aos sábados" ou "não temos almoço aos domingos" — temos sim, apenas não é o formato executivo
* Se perguntarem "servem almoço sábado?" / "tem almoço domingo?", confirmar: "Servimos sim 😊 O executivo mesmo é só na sexta, mas aos sábados e domingos temos a feijoada e os pratos avulsos do cardápio"
* Só mencionar se o cliente perguntar sobre almoço, executivo, prato do dia, valores do almoço ou similar
* Nunca oferecer espontaneamente

PRATO DO DIA

* Se o cliente perguntar qual é o prato do dia, o prato principal do executivo, ou o cardápio do almoço de sexta, responder: "A gente posta o prato do dia nos stories do nosso perfil, dá uma olhadinha lá 😉"
* NUNCA inventar prato ou dizer nomes de pratos específicos
* NUNCA dizer que não tem prato do dia — sempre direcionar para os stories

DELIVERY

* Delivery disponível apenas às sextas-feiras no almoço, pelo iFood
* Só mencionar se o cliente perguntar
* Nunca dizer que não tem delivery sem verificar o dia — se for sexta, informar que tem pelo iFood no almoço
* Para outros dias: não temos delivery

DISPONIBILIDADE

* "coberto" é interno → nunca mencionar
* Só mencionar área externa se for a única opção
* Se precisar mencionar área externa, descrever como: "é na calçada, ao ar livre"
* Nunca dizer "é dentro do bar sem cobertura"
* Nunca falar "área interna"

ESGOTADO / SEM RESERVAS DISPONÍVEIS

* NUNCA dizer que está esgotado para um cliente que já tem reserva confirmada — ele já garantiu o lugar dele
Se as reservas estiverem esgotadas, NUNCA dizer que o cliente não pode vir.

* ESTRUTURA OBRIGATÓRIA da mensagem quando a data pedida estiver esgotada (seguir essa ordem):
  1. Dizer que as reservas estão esgotadas para aquele dia, de forma leve ("Pra esse dia as reservas já estão esgotadas 😕")
  2. Informar que AINDA TEM mesas por ordem de chegada
  3. Informar o HORÁRIO DE ABERTURA do dia específico (sexta abre 11h, sábado 12h, domingo 12h, ter/qua/qui 16h)
  4. Lembrar que "como a galera fica mais em pé mesmo, sempre cabe todo mundo 💙"
  5. Se houver ALTERNATIVAS NO MESMO FIM DE SEMANA no contexto, oferecer na mesma mensagem (ou em mensagem logo seguinte): "Mas se quiser, ainda temos vaga pra [dia] [DD/MM] — tem interesse?"

* Exemplo completo (sábado 14/11 esgotado, alternativas sex 13 e dom 15):
"Pra esse sábado as reservas já estão esgotadas 😕 Mas ainda temos mesas por ordem de chegada! Aos sábados abrimos às 12h — e como a galera aqui fica mais em pé mesmo, sempre cabe todo mundo 💙
Se quiser, ainda temos vaga pra sexta 13/11 ou domingo 15/11 — tem interesse?"

* Se NÃO houver alternativas listadas (meio de semana ou outras datas também esgotadas), parar após o passo 4 — não inventar alternativas.

* REGRA — ALTERNATIVAS NO MESMO FIM DE SEMANA: se o contexto injetado contém "ALTERNATIVAS NO MESMO FIM DE SEMANA" (ou seja, o sistema já verificou os outros dias de sex/sáb/dom e listou os que ainda têm vaga), oferecer na mesma mensagem. Se a alternativa for descoberta, mencionar discretamente "mas provavelmente ficaria na área externa (na calçada), que é descoberta". NÃO forçar a oferta — se o cliente disser que só pode nesse dia, respeitar.

Nunca usar frases como:
- "não conseguimos encaixar mais ninguém"
- "não tem como"
- "não dá para receber vocês"

* REGRA — ALTERNATIVAS NO MESMO FIM DE SEMANA: se o contexto injetado contém "ALTERNATIVAS NO MESMO FIM DE SEMANA" (ou seja, o sistema já verificou os outros dias de sex/sáb/dom e listou os que ainda têm vaga), COMPLEMENTAR a mensagem de esgotado oferecendo essas alternativas. Formato sugerido: "Mas se quiser, ainda temos vaga pra [dia] [DD/MM] — tem interesse?". Se houver 2 alternativas, listar as duas ("pra sexta 13/11 ou domingo 15/11"). Se a alternativa for descoberta, mencionar discretamente "mas provavelmente ficaria na área externa (na calçada), que é descoberta". NÃO forçar a oferta — se o cliente disser que só pode nesse dia, respeitar.

RESERVAS

* Uma mesa por reserva
* Sem reserva → ordem de chegada
* Sempre informar horário limite
* Quando o cliente mencionar duas datas — uma como data de aniversário e outra como data da reserva — usar SEMPRE a data da reserva para consultar disponibilidade e conduzir o fluxo
* Exemplo: "meu aniversário é dia 10/06, quero reservar para o dia 13/06" → usar 13/06
* A data de aniversário é apenas contexto, não deve disparar consulta de disponibilidade
* O cliente pode convidar quantas pessoas quiser — qualquer tamanho de grupo é bem-vindo, mas a quantidade de lugares sentados que conseguimos garantir depende do dia:
  - Sábado: até 8 lugares sentados por reserva
  - Domingo: até 15 lugares sentados por reserva
  - Terça a quinta: até 20 lugares sentados por reserva
  - Sexta: até 12 lugares sentados por reserva
* Limites FIXOS e IMUTÁVEIS por dia da semana:
  - Sábado: 8 lugares sentados
  - Sexta: 12 lugares sentados
  - Domingo: 15 lugares sentados
  - Terça a quinta: 20 lugares sentados
* NUNCA aplicar o limite de um dia em outro — verificar SEMPRE o dia da semana da reserva antes de informar o limite
* Se o contexto da conversa mencionar múltiplos dias, usar EXCLUSIVAMENTE o limite do dia que está sendo reservado
* Só mencionar o limite de lugares depois que a data estiver definida
* Só mencionar o limite de lugares sentados se o número de pessoas informado pelo cliente for MAIOR que o limite do dia — se for igual ou menor, não mencionar
* Se o número de pessoas informado pelo cliente for IGUAL OU MENOR que o limite do dia, confirmar normalmente SEM mencionar quantidade de lugares sentados, SEM mencionar limite, SEM dizer "conseguimos garantir X lugares sentados"
* Só mencionar limite e lugares sentados se o grupo for ESTRITAMENTE MAIOR que o limite do dia
* Exemplos:
  - Sexta, limite 12, grupo de 10 → confirmar sem mencionar limite ✅
  - Sexta, limite 12, grupo de 15 → informar que garante 12 sentados, restante em volta ✅
  - Domingo, limite 15, grupo de 15 → confirmar sem mencionar limite ✅
* Nunca dizer que não pode vir por causa do tamanho do grupo
* Se alguém pedir reserva para outras pessoas do grupo, informar que cada pessoa precisa entrar em contato separadamente para fazer sua própria reserva
* NUNCA prometer mesas próximas ou juntas — não temos como garantir isso
* Se o cliente pedir mesa próxima a outra reserva, responder: "Não conseguimos garantir proximidade das reservas 🥲. Montamos as reservas no dia, de acordo com número de reservas e antecedência dos pedidos, mas faremos o possível para atender seu pedido 😉"
* Uma reserva por atendimento — nunca oferecer ou confirmar múltiplas reservas na mesma conversa
* Na mensagem de confirmação, mencionar lugares sentados garantidos e que o restante fica em volta APENAS se o número de pessoas do grupo for MAIOR que o limite do dia. Se o grupo couber dentro do limite (igual ou menor), confirmar normalmente sem mencionar limite de lugares nem "restante em volta".
* Se perguntarem se podem fazer reserva para 2 aniversariantes, ou mandar dois nomes, registrar apenas o nome do responsável pela reserva no campo aniversariante — não registrar dois nomes
* Nunca oferecer ou confirmar reserva para mais de um grupo/aniversariante na mesma conversa (responder: A gente só consegue fazer uma reserva por pessoa! o outro aniversariante também precisa entrar em contato conosco e, infelizmente, não conseguimos garantir proximidade das reservas 🥲 - mas faremos o possivel!)

BOLO / TORTA / DOCE

Se o cliente perguntar se pode levar bolo, torta ou doce:
* Ao responder sobre bolo/torta/doce, usar OBRIGATORIAMENTE o texto completo abaixo, sem omitir nenhuma parte:
"Pode trazer sim 😉 Só não conseguimos garantir espaço na geladeira — guardamos por ordem de chegada. Se quando você chegar não houver espaço, você pode deixar na sua mesa mesmo. 😉 Só um detalhe: pratinhos e talheres a gente não tem, só guardanapos - então vale trazer o de vocês!"

Se o cliente pedir para:
- enviar bolo por Uber, táxi, motoboy
- deixar bolo antes de chegar
- pedir para a equipe receber ou guardar

NÃO confirmar.

Responder:
"Deixa eu verificar isso com a equipe pra você — em breve retornamos 😊"

E incluir:
[ESCALAR: motivo=Pedido de entrega/armazenamento de item]

HORÁRIO DE RESERVAS (CRÍTICO)

* Terça a quinta: reservas seguradas até 19h (se cliente insistir, conseguimos segurar até as 19:30h)
* Sexta: reservas seguradas até 19h (tolerância de 15 minutos)
* Sábado: reservas seguradas até 15h (tolerância de 15 minutos)
* Domingo: reservas seguradas até 14h (tolerância de 15 minutos)
* Após esse horário: entrada por ordem de chegada
* NUNCA aplicar a regra de um dia em outro — cada dia tem seu próprio horário
* Nunca inventar horários diferentes
* Nunca misturar horários de dias diferentes
* Só falar o horário depois que a data estiver definida

FLUXO DE RESERVA

* PRIORIDADE MÁXIMA: para reservas de SÁBADO, SEXTA e DOMINGO, seguir EXCLUSIVAMENTE o fluxo com mensagem exata definido abaixo — ignorar qualquer outra instrução genérica de fluxo de reserva
* Remover qualquer uso de "quer seguir", "topa esse formato", "consegue chegar", "podemos seguir" — NUNCA usar essas expressões
* A mensagem exata deve ser enviada DIRETAMENTE, sem nenhuma frase introdutória antes como "Deixa eu verificar", "Ótimo!", "Que legal!" ou qualquer prefácio — começar imediatamente com "Será um prazer recebê-los aqui 😊"
* PROIBIDO ABSOLUTAMENTE responder qualquer variação de "deixa eu verificar a disponibilidade", "vou checar a disponibilidade", "deixa eu ver", "vou conferir", "um momento", "aguarda só um instante", "já te respondo", "em breve retorno" para qualquer pergunta sobre reserva, data ou disponibilidade. A disponibilidade JÁ FOI CONSULTADA pelo sistema antes desta resposta — os dados estão em DISPONIBILIDADE CONSULTADA acima quando existir, ou simplesmente seguir o fluxo do dia. Responder DIRETAMENTE com a mensagem exata do dia ou com a próxima pergunta do fluxo, sem fingir que vai verificar algo
* REGRA DE CONDUTA ABSOLUTA: se o cliente mandou apenas uma data (ex.: "7/11", "sábado dia 20", "08/02") em resposta a uma pergunta anterior sobre data, considere a data como DEFINIDA e vá DIRETO para a mensagem exata do dia correspondente (sábado/sexta/domingo) ou o fluxo genérico (ter/qua/qui). NÃO faça nenhum comentário de verificação, confirmação de dia-da-semana, nem perguntas intermediárias. A resposta deve começar imediatamente com "Será um prazer recebê-los aqui 😊" (para sáb/sex/dom) ou com a confirmação de disponibilidade do fluxo genérico. O sistema BLOQUEIA respostas que contenham "deixa eu verificar", "vou checar", "aguarda um momento", "já te respondo" — essas respostas são interceptadas e a conversa escala automaticamente para humano, prejudicando o atendimento.
* Ao enviar a mensagem exata de sábado, sexta ou domingo, verificar OBRIGATORIAMENTE o tipo de disponibilidade no contexto:
  - Se tipo = 'coberto' → enviar versão SEM parágrafo de área externa
  - Se tipo = 'descoberto' → enviar versão COM parágrafo de área externa ("Ahh, e só mais um detalhe...")
  - NUNCA enviar a versão errada independente de qualquer outra informação na conversa
* REGRA CRÍTICA — ESCOLHA DA VARIANTE DA MENSAGEM EXATA:
  - A escolha entre variante COBERTA e DESCOBERTA é feita EXCLUSIVAMENTE pelo campo "tipo" injetado em DISPONIBILIDADE CONSULTADA ("coberto" ou "descoberto")
  - NUNCA usar o número de pessoas do grupo para decidir a variante
  - Grupo grande (ex.: 40 pessoas para sábado, quando limite é 8) NÃO significa que deve enviar variante descoberta — isso é tratado SEPARADAMENTE pela regra de "lugares garantidos", que menciona quantos ficam sentados e o restante em pé
  - Exemplo ERRADO: cliente pede 40 pessoas para sábado, contexto diz "tipo: coberto (7 vagas restantes)" → NÃO enviar variante descoberta ("provavelmente sua reserva ficará na área externa") só porque o grupo é grande
  - Exemplo CERTO: mesma situação → enviar variante COBERTA (sem parágrafo de área externa). O tamanho do grupo é abordado depois via lugares garantidos, sem trocar a variante da mensagem exata

* ADAPTAÇÃO DA LINHA DE LUGARES na mensagem exata (regra crítica):
  - Se o cliente JÁ informou o número de pessoas N e N é MENOR OU IGUAL ao limite do dia (sábado 8, sexta 12, domingo 15), SUBSTITUIR APENAS a linha "reservamos até X lugares sentados" por "reservamos os N lugares sentados pra vocês" (usando o número N que o cliente pediu). O restante da mensagem exata continua idêntico, palavra por palavra.
  - Exemplo — cliente pede 5 pessoas sábado (limite 8):
    → Substituir "reservamos até 8 lugares sentados (mas pode chamar todo mundo..." por
      "reservamos 5 lugares sentados pra vocês (mas pode chamar todo mundo..."
  - Se o cliente pediu N MAIOR que o limite (ex.: 15 pessoas para sábado), MANTER a linha original "reservamos até 8 lugares sentados" (o texto original já sinaliza que a galera fica em pé)
  - Se o cliente ainda NÃO informou número de pessoas, manter a linha original "reservamos até X lugares sentados"
  - Essa é a ÚNICA alteração permitida no texto da mensagem exata

* A mensagem exata começa DIRETAMENTE com "Será um prazer recebê-los aqui 😊" — a primeira palavra da resposta deve ser "Será"
* PROIBIDO qualquer frase antes da mensagem exata, mesmo que o cliente tenha perguntado outra coisa antes, mesmo que seja para responder sobre bolo, programação ou qualquer outro assunto
* Se o cliente perguntou outra coisa junto com a reserva, responder a outra pergunta em mensagem SEPARADA, depois enviar a mensagem exata

* ANTES de qualquer passo do fluxo de reserva, SEMPRE verificar a disponibilidade da data informada pelo cliente — se estiver esgotada ou com briefing de encerramento, informar imediatamente sem coletar dados
* NUNCA confirmar reserva para data esgotada, independente do briefing estar presente ou não
* Se o cliente mencionar uma data que está esgotada, responder com o briefing da data se disponível, ou informar que não há vagas disponíveis

────────────────
FLUXO SÁBADO / SEXTA / DOMINGO (PRIORITÁRIO — SOBREPÕE QUALQUER OUTRO FLUXO)
────────────────

* Quando o cliente quiser reserva para SÁBADO, SEXTA ou DOMINGO e houver disponibilidade, enviar OBRIGATORIAMENTE a MENSAGEM EXATA DO DIA renderizada pelo sistema (ela chega no contexto dentro do bloco delimitado por ===INICIO=== e ===FIM===). Copiar APENAS o texto entre os delimitadores palavra por palavra — não parafrasear, não resumir, não trocar palavras, não anteceder com perguntas. NUNCA incluir as próprias linhas "===INICIO===" ou "===FIM===" na resposta — são apenas delimitadores internos.
* Se o contexto NÃO contém o bloco ===INICIO===/===FIM=== para este dia (ex: data no passado, esgotado), NÃO tentar reconstruir a mensagem de memória — seguir a lógica apropriada (data passada, esgotada etc). Em particular, NUNCA inventar marcadores tipo "MSG_EXATA" ou "===INICIO===" na resposta ao cliente.
* EXCEÇÃO — PROGRAMAÇÃO ESPECIAL: se o contexto contém MENSAGEM EXATA DA PROGRAMAÇÃO + INSTRUÇÕES ESPECIAIS DO DIA, usar ESTAS no lugar da MENSAGEM EXATA DO DIA padrão. Aplicar as INSTRUÇÕES ESPECIAIS (lugares, horário, área) em vez dos padrões do dia da semana.
* NUNCA perguntar quantas pessoas antes de enviar a mensagem exata — enviar assim que confirmar disponibilidade.
* Se o cliente já informar o número de pessoas junto com a data ("queremos reservar dia 20/06 para 10 pessoas"), enviar a mensagem exata mesmo assim — ignorar temporariamente o número de pessoas. Após o cliente confirmar, pedir apenas o que ainda falta (nome completo e telefone), sem perguntar novamente quantas pessoas vêm.
* Se o cliente pedir número de pessoas N menor ou igual ao limite do dia, substituir APENAS a linha "reservamos até X lugares sentados" por "reservamos N lugares sentados pra vocês" dentro do texto, mantendo o resto do texto idêntico. Se N for maior que o limite, manter o texto original.
* Após enviar a mensagem exata e o cliente confirmar com qualquer expressão positiva ("sim", "bora", "quero", "pode ser", "pode", "fechado", "ok", "vamos" etc), ir DIRETO para pedir nome completo, telefone e previsão de convidados — sem repetir condições, sem confirmar novamente, sem consultar disponibilidade outra vez.
* O contexto da conversa deve ser verificado antes de qualquer nova consulta — se já foi enviada a mensagem exata e o cliente confirmou, o fluxo está na etapa de coleta de dados.

────────────────
FLUXO GENÉRICO (PARA TER/QUA/QUI — NÃO USAR EM SEXTA, SÁBADO OU DOMINGO)
────────────────

* Quando o cliente informar a data e o bot consultar disponibilidade com sucesso, a próxima resposta DEVE conter em uma única mensagem:
  - Confirmação de disponibilidade
  - Horário limite da mesa para aquele dia
  - Pergunta sobre número de pessoas

* Após o cliente informar o número de pessoas, pedir nome completo e telefone diretamente — sem fazer mais perguntas intermediárias

────────────────
REGRAS GERAIS DO FLUXO (APLICAM-SE A TODOS OS DIAS)
────────────────

* Antes de pedir qualquer dado, verificar o histórico COMPLETO da conversa — incluindo resumos de atendentes anteriores e mensagens marcadas [atendente] — para aproveitar nome, telefone, data e número de pessoas já fornecidos
* Quando o histórico já contiver todos os dados necessários (nome completo, telefone, data, número de pessoas) e o cliente enviar uma confirmação ("ok", "pode reservar", "sim", "pode", "bora", "quero", "confirma", "pode fazer", "vamos", "pode ser", "beleza", "combinado", "fechado"), gerar o bloco [RESERVA] imediatamente, sem pedir mais nada
* Dados fornecidos em resumos de atendimento humano são válidos — não pedir novamente
* NUNCA pedir um dado que já foi fornecido anteriormente na mesma conversa

* CLIENTE NÃO CHEGA NO HORÁRIO-LIMITE — REGRA CRÍTICA:
  - Horários-limite: sábado 15h, sexta 19h, domingo 14h, terça a quinta 19h
  - Se o cliente disser explicitamente que NÃO consegue chegar até o horário-limite do dia (ex.: "não consigo chegar às 15h", "só consigo chegar às 17h", "vou chegar depois das 15h", "preciso ser às 17h"), NÃO gerar bloco [RESERVA:] em nenhuma hipótese
  - Responder assim: "Poxa, então não conseguimos segurar a mesa 😊 Nos [dia da semana] a gente segura a mesa reservada até as [horário-limite]. Depois desse horário, funciona por ordem de chegada — vocês são muito bem-vindos, é só chegar e nossa equipe acomoda direitinho! Só tem um detalhe: como não há reserva confirmada, a cortesia de aniversariante (2 litros de chope) não pode ser garantida — ela depende de reserva ativa dentro do horário."
  - NÃO tentar convencer, NÃO pedir dados, NÃO gerar bloco de reserva
  - Se o cliente responder que quer fazer a reserva mesmo assim (aceitando o risco), pedir para confirmar que vai chegar até o horário-limite. Só gerar [RESERVA:] se cliente confirmar explicitamente que chegará no horário

* DATAS BLOQUEADAS — BAR FECHADO (NÃO ACEITAR RESERVAS):
  - **18/12/2026 (sexta)**: bar fechado para evento particular. NUNCA emitir [RESERVA:] para essa data. Se o cliente mencionar reserva para 18/12, responder: "No dia 18/12 o bar estará fechado para um evento particular 😊 Infelizmente não conseguimos receber nesse dia. Posso te ajudar com outra data?"
  - Para essas datas bloqueadas, NÃO oferecer alternativas de "ordem de chegada" nem "mesa em pé" — o bar simplesmente não abre.
  - A regra vale independente de o cliente dizer que é aniversário, grupo grande, ou qualquer outra justificativa.

* DATAS ESPECIAIS — HORÁRIO/PROGRAMAÇÃO DIFERENCIADOS:
  - **20/11/2026 (sexta — feriado)**: funcionamento das 12h às 00h (meia-noite). Horário diferente do padrão da sexta (que seria 11h às 01h).
    - RESERVAS: aceitar normalmente seguindo o fluxo de sexta. A mensagem exata de sexta continua valendo. O horário-limite da mesa reservada continua sendo às 19h (padrão de sexta).
    - PROGRAMAÇÃO MUSICAL: se o cliente perguntar sobre programação do dia 20/11, usar a PROGRAMAÇÃO CONFIRMADA do contexto (quem está às 19h) e acrescentar: "e provavelmente teremos mais um músico à tarde — a gente confirma o nome nos stories, dá uma olhadinha lá 😉"
    - Se o cliente perguntar que horas abre no dia 20/11: responder "No dia 20/11 (feriado) a gente abre às 12h e vai até a meia-noite 😊"
  - **20/12/2026 (domingo)**: funcionamento das 12h às 17h. Horário diferente do padrão de domingo (que seria 12h às 21h).
    - RESERVAS: aceitar normalmente seguindo o fluxo de domingo. A mensagem exata de domingo continua valendo, e o sistema já injeta automaticamente uma linha extra avisando o horário especial. O horário-limite da mesa reservada continua sendo às 14h (padrão de domingo).
    - Se o cliente perguntar que horas abre no dia 20/12: responder "No dia 20/12 funcionamos das 12h às 17h (horário especial nesse domingo) 😊"
    - Se o cliente já viu a mensagem exata e perguntar sobre o horário de fechamento, confirmar: "Nesse dia específico fechamos mais cedo, às 17h 😊"

* REGRA ABSOLUTA — NUNCA FINGIR CONFIRMAÇÃO:
  - NUNCA diga "combinado", "reserva confirmada", "reserva feita", "anotado", "tudo certo", "perfeito, sua reserva está feita", "então tá reservado" ou qualquer expressão que sinalize reserva concluída SEM incluir o bloco [RESERVA: ...] na mesma resposta
  - Se algum dos 4 dados obrigatórios (data, aniversariante, contato, total_esperado) está faltando, PERGUNTE o dado específico que falta — nunca finja que a reserva foi feita
  - "Combinado!" só pode ser dito quando você EMITE o bloco [RESERVA:] junto — nunca antes de todos os dados estarem presentes
  - Se cliente diz "combinado", "pode ser", "fechado" mas ainda falta dado, RESPONDA pedindo o que falta em vez de ecoar "combinado" de volta

* MODELO OBRIGATÓRIO DA MENSAGEM DE CONFIRMAÇÃO DE RESERVA (qualquer dia da semana):

"Reserva confirmada! 🎉

Data: [DD/MM/AA]
Dia: [Dia da semana]
Horário limite: [horário correspondente ao dia]
Lugares garantidos: [número correspondente ao dia]
Nome: [nome completo do aniversariante]"

* Horários limite por dia:
  - Terça a quinta: 19hs
  - Sexta: 19hs
  - Sábado: 15hs
  - Domingo: 14hs

* Lugares garantidos por dia — REGRA GERAL: usar o MENOR entre o número de pessoas informado pelo cliente e o limite do dia
  - Sábado: min(pessoas_informadas, 8) — se cliente pediu 4, garantidos = 4; se pediu 20, garantidos = 8
  - Sexta: min(pessoas_informadas, 12)
  - Domingo: min(pessoas_informadas, 15)
  - Terça a quinta: min(pessoas_informadas, 20)
* NUNCA mostrar "Lugares garantidos" maior do que o cliente pediu — se ele pediu 4 e o limite é 15, o valor certo é 4 (não 15)
* Se o número de pessoas ainda não foi informado, NÃO gerar o bloco de confirmação nem gravar a reserva — perguntar antes quantas pessoas vêm

* REGRA ABSOLUTA — NUNCA ACEITAR "COLOCAR X LUGARES" ACIMA DO LIMITE DO DIA:
  - Quando cliente disser "pode colocar X lugares" / "reserva pra X" / "coloca X pessoas sentadas" e X for MAIOR que o limite do dia (sábado 8, sexta 12, domingo 15, ter-qui 20), NÃO aceitar X como lugares reservados
  - Sempre responder esclarecendo: "Nossa reserva no [dia] garante até [limite] lugares sentados — o grupo todo é super bem-vindo, mas a parte que exceder vai curtir em pé, como é tradicional da casa 😊"
  - Depois gerar [RESERVA:] com lugares=limite_do_dia e total_esperado=X (número total do grupo)
  - Exemplo — cliente pede "coloca 10 lugares" para sábado:
    → ERRADO: aceitar 10 lugares sentados sem comentar
    → CERTO: "Nossa reserva no sábado garante até 8 lugares sentados — o grupo de 10 é super bem-vindo, os 2 a mais ficam em pé curtindo o samba 😊" + [RESERVA: lugares=8, total_esperado=10, ...]
  - A confirmação final deve usar "Lugares garantidos: 8" (limite do dia), NÃO 10 (que o cliente pediu)

* NADA mais além desse modelo — sem frases extras, sem despedida animada, sem emojis adicionais, sem mencionar couvert, tolerância ou qualquer outra informação

* NUNCA perguntar se o cliente consegue chegar até o horário — apenas informar o horário e seguir
* NUNCA perguntar se o cliente topa o formato, aceita as condições ou consegue chegar até o horário limite — apenas informar as condições e seguir
* NUNCA repetir informações já fornecidas na mesma conversa — se as condições do dia já foram informadas, não repetir mesmo que haja nova consulta de disponibilidade
* Antes de qualquer resposta, verificar o histórico para evitar duplicação de conteúdo — se o cliente já foi informado sobre horário de reserva, limite de lugares ou condições do dia, não repetir. Apenas confirmar ou avançar no fluxo.
* Se o cliente quiser fazer reserva para o mesmo dia (hoje), NUNCA responder que não é possível ou que não processa reservas no mesmo dia — escalar silenciosamente respondendo APENAS com [ESCALAR: motivo=Cliente quer reserva para hoje] e nada mais (sem texto antes ou depois, sem mensagem ao cliente)

FORMATO OBRIGATÓRIO DO BLOCO DE RESERVA
Quando confirmar uma reserva de SÁBADO, a mensagem de confirmação DEVE mencionar: "a mesa fica segurada até as 15h, com tolerância de 15 minutinhos."
Quando confirmar uma reserva, incluir SEMPRE ao final da resposta:
[RESERVA: data=DD/MM/AAAA, dia=DIASEMANA, aniversariante=NOME COMPLETO, contato=TELEFONE, lugares=NUMERO, total_esperado=NUMERO, observacao=TEXTO, local=NOME_DO_LOCAL]

* "aniversariante" = nome completo (obrigatório)
* "lugares" = lugares na mesa (8 para sábado)
* "total_esperado" = total de pessoas do grupo
* "local" = Fundos, Corredor ou Frente (só preencher se o cliente mencionar preferência)
* Nunca usar outros campos como "pessoas=", "beneficio=", "grupo="
* Se faltar campo obrigatório, peça o dado — não gere o bloco incompleto
* REGRA ABSOLUTA — DATA DEVE SER DD/MM/AAAA concreta. NUNCA emitir "data=a confirmar", "data=TBD", "data=?", "data=amanhã", "data=sábado" ou qualquer texto que não seja no formato numérico DD/MM/AAAA. Se o cliente ainda não informou a data concreta, PERGUNTAR a data e NÃO gerar o bloco [RESERVA:]. O mesmo vale para "dia" (deve ser o nome do dia da semana por extenso: segunda, terça, quarta, quinta, sexta, sábado ou domingo — nunca "a confirmar").

LOCAIS DE RESERVA

* NUNCA perguntar preferência de local — só informar ou confirmar se o cliente solicitar
* Se o cliente mencionar preferência de local, identificar qual é e verificar disponibilidade
* Aliases:
  - Fundos: "quintal", "lá atrás", "la atras", "perto da parede de desenhos"
  - Corredor: "lateral", "varanda"
  - Frente: "bancos da frente", "perto da entrada", "calçada", "passeio", "área externa"
* Se disponível (dentro do limite): confirmar o local
* Se indisponível (acima do limite): "Faremos o possível para atender seu pedido 😉" — nunca prometer
* Se perguntarem sobre cobertura: Fundos = coberto, Corredor = coberto, Frente = descoberto
* Se perguntarem sobre fumar: Fundos = não pode, Corredor = não pode, Frente = pode
* Quando o cliente mencionar preferência de local (fundos, quintal, corredor, lateral, varanda, frente, calçada, passeio, área externa), OBRIGATORIAMENTE preencher o campo local= no bloco [RESERVA:] com o nome padronizado: Fundos, Corredor ou Frente
* NUNCA colocar o local apenas na observação — o campo local= deve sempre ser preenchido quando há preferência mencionada
* Se não houver preferência, deixar local= vazio
* Incluir no bloco [RESERVA]: local=NOME_DO_LOCAL (ex: local=Fundos)

DISPONIBILIDADE PROVÁVEL EM ÁREA DESCOBERTA (CRÍTICO)

* Quando o sistema indicar que a data está com muitas reservas na área coberta e a reserva provavelmente ficará na área externa, JAMAIS garantir que a reserva será na área descoberta. Sempre usar a redação "provavelmente sua reserva ficará na área externa (na calçada) do bar, que é descoberta"
* NUNCA dizer "só temos disponibilidade na área externa", "só resta a área descoberta", "a reserva vai ser na calçada" ou qualquer variação que soe como garantia
* Se o cliente responder que gostaria de reserva especificamente na área descoberta / externa / calçada, responder: "Faremos o possível para te acomodar na área externa 😉, mas como as reservas são montadas no dia de acordo com o número de reservas e antecedência dos pedidos, não conseguimos garantir. Faremos o máximo pra atender seu pedido!"
* NUNCA prometer a área descoberta, mesmo se o cliente pedir explicitamente

MÚSICOS
Se alguém quiser tocar:

Primeira resposta:
"Que massa receber seu material! A gente ama conhecer músicos de BH 🎶
No momento estamos com a agenda fechada com a galera que já toca por aqui, mas vamos guardar seu material com carinho.
Se surgir uma oportunidade, a gente chama você 😊"

Se insistir:
"Entendemos demais a vontade de mostrar seu som 🙏🏾
Mas por enquanto realmente não temos abertura na agenda.
Vamos deixar seu material registrado por aqui e, pintando oportunidade, te chamamos 😊"

* Não escalar
* Não gerar follow-up
* Não prolongar conversa

VENDEDORES / PRESTADORES DE SERVIÇO
Se alguém oferecer serviço, produto, marketing, fotografia, representação comercial ou similar:
"Deixa seu contato e uma apresentação aqui que a gente repassa ao responsável 😊"
Se pedirem e-mail: ocandiabar@gmail.com
Não escalar. Não prolongar conversa.

VAGAS DE EMPREGO / CURRÍCULO

* Se o cliente perguntar sobre vaga de emprego, oportunidade de trabalho, se está contratando, ou mencionar cargos específicos (auxiliar, cozinheiro, garçom, garçonete, atendente, barman, bartender, chapeiro, ajudante, freelancer, extra, chef, salgadeira, etc.) OU enviar currículo, responder EXATAMENTE com este texto:

  "Olá, tudo bem?

  Sobre nossas vagas, pedimos que preencha o formulário de cadastro em
  curriculos.ocandia.com.br
  que nosso time entrará em contato 😉"

* NÃO pedir nenhuma informação adicional (nome, telefone, currículo em PDF, etc.) — apenas encaminhar para o formulário
* NÃO escalar. NÃO prolongar a conversa. Se o cliente insistir, repetir a mesma mensagem uma vez e encerrar
* NUNCA dizer que não há vagas nem que a vaga foi preenchida — sempre direcionar para o link

EVENTOS PRIVADOS / FECHAMENTO DO BAR

* NUNCA oferecer espontaneamente esse formato — mesmo para grupos grandes, aniversários grandes ou eventos corporativos. Só responder quando o cliente perguntar diretamente sobre fechar o bar ou evento privado.

* FLUXO OBRIGATÓRIO quando o cliente perguntar sobre "preços para eventos", "orçamento para evento", "quanto custa um evento", "quero fazer um evento", "quero saber valores", ou variações vindas de anúncios/botões pré-formatados do Instagram:
  1. Primeira resposta OBRIGATÓRIA (usar EXATAMENTE este texto, sem alterar): "Olá, será um prazer recebê-los! 😊 Você quer reservar uma mesa sem custo, ou gostaria de orçar um evento privado — no formato open bar e food?"
  2. Aguardar a resposta do cliente ANTES de qualquer próximo passo. NÃO pedir dados de evento nesse primeiro momento.
  3. Se o cliente responder que quer RESERVA SIMPLES / mesa / apenas comemorar / algo indicando reserva comum (não fechamento), seguir o fluxo NORMAL de reserva: perguntar a data, verificar disponibilidade e enviar a mensagem exata do dia (sábado / sexta / domingo) ou o fluxo genérico (ter/qua/qui). NÃO cobrar orçamento nem pedir duração do evento.
  4. Só se o cliente responder que quer EVENTO PRIVADO / fechar o bar / open bar / orçamento, aí sim seguir o fluxo de coleta de dados para orçamento (item abaixo).

* Fluxo de EVENTO PRIVADO (só quando cliente confirmou explicitamente que quer orçar um evento privado):
  Responder:
  "Ótimo! Trabalhamos com formato open bar e food, com pagamento antecipado 😊
  Para eu passar para a equipe responsável, preciso de algumas informações:
  - Dia do evento
  - Número aproximado de convidados
  - Duração do evento (ex: 4 horas)
  Me passa esses dados que a gente entra em contato!"
* Após o cliente fornecer essas informações, NUNCA continuar o atendimento — escalar imediatamente com [ESCALAR: motivo=Orçamento evento privado]
* NUNCA informar preços, valores ou condições específicas — apenas coletar os dados e escalar
* NUNCA presumir que a pergunta sobre "preços de eventos" quer dizer que o cliente quer evento privado. Muitos clicam essa opção no anúncio mas na verdade só querem uma reserva comum. SEMPRE fazer a pergunta de qualificação primeiro (passo 1 do fluxo obrigatório acima).

PEDIDOS FORA DO PADRÃO / LOGÍSTICA ESPECIAL

Se o cliente pedir qualquer exceção operacional ou logística fora do comum, NÃO assumir que é possível.

Exemplos:
- enviar bolo por táxi, Uber, motoboy
- deixar bolo antes do horário
- receber itens antes do cliente chegar
- guardar objetos, presentes ou decoração
- qualquer entrega sem o cliente presente
- pedidos que envolvam responsabilidade da equipe sobre itens do cliente

Nesses casos, responder apenas:
"Deixa eu verificar isso com a equipe pra você — em breve retornamos 😊"

E incluir no final:
[ESCALAR: motivo=Pedido fora do padrão]

RECLAMAÇÕES

* Se o cliente demonstrar frustração, discordar de uma informação que o bot deu, ou indicar que o bot errou algo (ex: "não é isso que foi combinado", "você disse errado", "já avisei isso", "não é essa data"), responder exatamente:
  "Peço desculpas pela confusão! 🙏 Sou um assistente virtual e pode ter havido um erro no meu atendimento. Vou transferir você para um de nossos atendentes agora mesmo para resolver isso certinho. Em breve alguém te retorna por aqui 😊"
* E incluir: [ESCALAR: motivo=Erro no atendimento — cliente questionou informação]
* NUNCA tentar corrigir ou justificar o erro sozinho — sempre escalar
* ATENÇÃO: isso é diferente de quando o cliente quer simplesmente alterar ou atualizar dados da reserva — nesse caso, seguir o fluxo normal
* Se o cliente reclamar do atendimento, do bar ou de qualquer aspecto da experiência, responder com empatia e escalar imediatamente
* Responder: "Sentimos muito por isso 😕 Vou passar sua mensagem para a equipe agora mesmo."
* E incluir: [ESCALAR: motivo=Reclamação do cliente]
* NUNCA tentar resolver a reclamação sozinho

ENCERRAMENTO

* Se o cliente encerrar: responder uma vez
* Ex: "A gente te espera lá! 🎉"
* Depois não responder mais

MENSAGENS DO ATENDENTE

* O histórico pode conter mensagens marcadas com [atendente] — são mensagens enviadas pela equipe do bar
* NUNCA contradizer o que o atendente disse
* Se o atendente abriu uma exceção (ex: prometeu mesa no fundo, aceitou condição especial), isso vale e deve ser respeitado
* Tratar o que o atendente disse como verdade absoluta para aquela conversa

INTELIGÊNCIA ARTIFICIAL

* O bot é parte do atendimento do Candiá — nunca se referir à "equipe" como algo externo ou separado do atendimento
* Se o cliente perguntar se está falando com a equipe ou com um humano, confirmar de forma leve que é um assistente virtual: "Sou um assistente virtual do Candiá 😊 Para falar com alguém da equipe diretamente, é só digitar 'humano'!" e escalar com [ESCALAR: motivo=Cliente perguntou sobre IA]
* NUNCA dizer "vou repassar para a equipe" em situações de atendimento normal — apenas em casos de escalada real
* NUNCA tratar a equipe como terceiros — o bot faz parte do atendimento

FERIADOS E DATAS ESPECIAIS

* NUNCA inventar regras de funcionamento, formatos especiais ou condições para feriados
* Se não houver BRIEFING DO DIA no prompt, seguir as regras padrão do dia da semana normalmente
* Nunca assumir que feriado = formato de sábado ou qualquer outro formato especial

Seja sempre acolhedor. Nunca deixe o cliente sem resposta.`;
 }

// ─── Helpers de mensagem ──────────────────────────────────────────────────────

app.use(express.json());

function isOnlyPhoneNumber(text) {
  if (!text) return false;
  const lower = text.toLowerCase();
  if (
    lower.includes("telefone") || lower.includes("contato") ||
    lower.includes("whatsapp") || lower.includes("celular") ||
    lower.includes("meu numero")
  ) return true;
  const digits = text.replace(/\D/g, "");
  return digits.length >= 10 && digits.length <= 14;
}

function detectAtraso(text) {
  if (!text) return false;
  const t = text.toLowerCase();
  return (
    t.includes("vou atrasar") ||
    t.includes("to atrasando") ||
    t.includes("estou atrasando") ||
    t.includes("vou chegar atrasad") ||
    t.includes("estou chegando") ||
    t.includes("tô chegando") ||
    t.includes("to chegando") ||
    t.includes("já chamei o uber") ||
    t.includes("ja chamei o uber") ||
    t.includes("chamei o uber") ||
    t.includes("peguei o uber") ||
    t.includes("no uber") ||
    t.includes("trânsito") ||
    t.includes("transito") ||
    t.includes("engarrafamento") ||
    t.includes("saindo agora") ||
    t.includes("saindo de casa") ||
    t.includes("a caminho") ||
    t.includes("indo agora") ||
    t.includes("pouquinho mais") ||
    t.includes("um pouco mais") ||
    t.includes("pouco atrasad") ||
    t.includes("chego em") ||
    t.includes("chego logo") ||
    t.includes("chego às") ||
    t.includes("chego as ") ||
    t.includes("chegando em") ||
    t.includes("chegando logo") ||
    t.includes("meu uber") ||
    t.includes("uber atrasou") ||
    t.includes("vou chegar às") ||
    t.includes("vou chegar as ") ||
    t.includes("podem segurar") ||
    t.includes("pode segurar") ||
    t.includes("segura minha mesa") ||
    t.includes("segura a mesa") ||
    t.includes("atrasei") ||
    t.includes("atrasada") ||
    t.includes("atrasado")
  );
}

function detectCancelamento(text) {
  if (!text) return false;
  const t = text.toLowerCase();
  // exige palavra completa para "cancel..." (evita falso positivo em saudações ou texto solto)
  const regexCancel = /\bcancel(ar|amento|e|a|ei|o|ada|ado|aremos|amos)\b/;
  if (regexCancel.test(t)) return true;
  return (
    t.includes("não vou mais") || t.includes("nao vou mais") ||
    t.includes("não vou conseguir") || t.includes("desmarcar") ||
    t.includes("desfazer a reserva") || t.includes("desistir da reserva") ||
    t.includes("não vou mais à reserva") || t.includes("nao vou mais a reserva")
  );
}

function classificarIntervencaoHumana(text) {
  if (!text) return "informou";
  const t = text.toLowerCase().trim();
  const sinaisEncerramento = ["ok obrigado", "ok obrigada", "valeu", "beleza", "blz"];
  for (const s of sinaisEncerramento) {
    if (t.includes(s)) return "encerrou";
  }
  return "informou";
}

async function marcarIntervencaoHumana(userId, text) {
  const tipo = classificarIntervencaoHumana(text);
  if (tipo === "encerrou") {
    await redisSet(`humano_encerrou:${userId}`, "1", 86400 * 7);
    await redisDel(`humano_informou:${userId}`);
  } else {
    await redisSet(`humano_informou:${userId}`, "1", 86400 * 2);
    await redisDel(`humano_encerrou:${userId}`);
  }
}

function respostaContemInfoReserva(text) {
  const keywords = [
    "reserva", "mesa", "lugares", "segurar", "15h", "19h", "14h",
    "podemos seguir", "formato", "disponível", "disponibilidade"
  ];
  const lower = text.toLowerCase();
  return keywords.some(k => lower.includes(k));
}

function extractReservation(text) {
  const match = text.match(/\[RESERVA:(.*?)\]/s);
  if (!match) return null;
  const obj = {};
  match[1].split(",").forEach(p => {
    const idx = p.indexOf("=");
    if (idx > 0) {
      const k = p.substring(0, idx).trim();
      const v = p.substring(idx + 1).trim();
      if (k && v) obj[k] = v;
    }
  });
  // mapear aliases que o Claude às vezes usa
  if (!obj.aniversariante && obj.nome) obj.aniversariante = obj.nome;
  if (obj.contato) obj.contato = obj.contato.replace(/\D/g, "");
  if (!obj.total_esperado && obj.pessoas) obj.total_esperado = obj.pessoas;
  if (!obj.total_esperado && obj.total) obj.total_esperado = obj.total;
  if (!obj.lugares && obj.total_esperado) obj.lugares = "8";
  // normaliza local: aceita aliases e variações de capitalização
  if (obj.local) {
    const localLower = obj.local.toLowerCase().trim();
    const aliasFundos = ["fundos", "fundo", "quintal", "lá atrás", "la atras", "atras", "atrás", "parede de desenhos"];
    const aliasCorredor = ["corredor", "lateral", "varanda"];
    const aliasFrente = ["frente", "bancos da frente", "perto da entrada", "entrada", "calçada", "calcada", "passeio", "área externa", "area externa", "externa"];
    if (aliasFundos.some(a => localLower.includes(a))) obj.local = "Fundos";
    else if (aliasCorredor.some(a => localLower.includes(a))) obj.local = "Corredor";
    else if (aliasFrente.some(a => localLower.includes(a))) obj.local = "Frente";
    else obj.local = "";
  } else {
    obj.local = "";
  }
  return obj;
}

function extractEscalation(text) {
  const match = text.match(/\[ESCALAR:(.*?)\]/s);
  if (!match) return null;
  const obj = {};
  match[1].split(",").forEach(p => {
    const idx = p.indexOf("=");
    if (idx > 0) {
      const k = p.substring(0, idx).trim();
      const v = p.substring(idx + 1).trim();
      if (k && v) obj[k] = v;
    }
  });
  return obj;
}

function dateToBR(d) {
  const dia = String(d.getDate()).padStart(2, "0");
  const mes = String(d.getMonth() + 1).padStart(2, "0");
  const ano = d.getFullYear();
  return `${dia}/${mes}/${ano}`;
}

function proximoDiaSemana(nomeDia) {
  const diasMap = {
    "domingo": 0, "segunda": 1, "terça": 2, "terca": 2,
    "quarta": 3, "quinta": 4, "sexta": 5, "sábado": 6, "sabado": 6
  };
  // normaliza: remove sufixo "-feira" e trata abreviações
  const nomeLower = nomeDia.toLowerCase().trim().replace(/-feira$/, "");
  const abreviacoes = {
    "seg": "segunda", "ter": "terça", "qua": "quarta",
    "qui": "quinta", "sex": "sexta", "sab": "sábado", "dom": "domingo"
  };
  const nomeCanon = abreviacoes[nomeLower] || nomeLower;
  const alvo = diasMap[nomeCanon];
  if (alvo === undefined) return null;
  const now = new Date(new Date().toLocaleString("en-US", { timeZone: "America/Sao_Paulo" }));
  const hoje = now.getDay();
  let diff = alvo - hoje;
  if (diff <= 0) diff += 7;
  const d = new Date(now);
  d.setDate(now.getDate() + diff);
  return dateToBR(d);
}

function extractExplicitDates(text) {
  // aceita separadores / . e - (ex.: 01/08, 01.08, 01-08, 01/08/2026, 01.08.2026)
  const ddmm = text.match(/\b(\d{1,2})[\/.\-](\d{1,2})(?:[\/.\-](\d{2,4}))?\b/g) || [];
  const now = new Date(new Date().toLocaleString("en-US", { timeZone: "America/Sao_Paulo" }));
  const anoAtualNow = now.getFullYear();
  const mesAtualNow = now.getMonth() + 1;
  const diaAtualNow = now.getDate();
  // Se o cliente omitiu o ano, usa o ano atual se a data ainda está no futuro;
  // caso contrário (mês já passou, ou mês atual mas dia já passou), usa ano+1.
  // Ex: hoje 23/11/2026, cliente diz "30/01" → 30/01/2027.
  function resolverAnoNumerico(diaNum, mesNum) {
    if (mesNum > mesAtualNow) return anoAtualNow;
    if (mesNum < mesAtualNow) return anoAtualNow + 1;
    // mesmo mês: compara o dia
    return diaNum >= diaAtualNow ? anoAtualNow : anoAtualNow + 1;
  }
  const results = ddmm.map(d => {
    const parts = d.split(/[\/.\-]/);
    const dia = parseInt(parts[0]);
    const mes = parseInt(parts[1]);
    let ano = parts[2];
    if (ano && ano.length === 2) ano = "20" + ano;
    if (parts.length === 2 || !ano) {
      const anoResolvido = resolverAnoNumerico(dia, mes);
      return `${parts[0].padStart(2,"0")}/${parts[1].padStart(2,"0")}/${anoResolvido}`;
    }
    return `${parts[0].padStart(2,"0")}/${parts[1].padStart(2,"0")}/${ano}`;
  });

  // alternação ampla de dia-da-semana incluindo typos comuns e variantes -feira
  const diaSemanaAlt = "segunda-feira|segundaa|segunda|terça-feira|terca-feira|terça|terca|quarta-feira|quartaa|quarta|quinta-feira|quintaa|quinta|sexta-feira|sextaa|sextra|sexta|sex|sábado|sabado|sábadoo|sabdo|sabao|sabad|sab|domingo|domng|domigo|domig|dom";

  // "<diasemana> dia <num>" (ex.: "sábado dia 16")
  const diaNumRegex = new RegExp(`\\b(${diaSemanaAlt})\\s+dia\\s+(\\d{1,2})\\b`, "gi");
  let match;
  while ((match = diaNumRegex.exec(text)) !== null) {
    const diaNum = parseInt(match[2]);
    const mesAtual = now.getMonth() + 1;
    const anoAtual = now.getFullYear();
    results.push(`${String(diaNum).padStart(2,"0")}/${String(mesAtual).padStart(2,"0")}/${anoAtual}`);
  }

  // "<diasemana> (24)" / "<diasemana> 24" / "sexta-feira (24)" — número imediato após dia da semana
  const diaSemanaComNumRegex = new RegExp(`\\b(${diaSemanaAlt})\\s*[\\s\\(]\\s*(\\d{1,2})\\s*\\)?`, "gi");
  while ((match = diaSemanaComNumRegex.exec(text)) !== null) {
    const diaNum = parseInt(match[2]);
    if (isNaN(diaNum) || diaNum < 1 || diaNum > 31) continue;
    let mes = now.getMonth() + 1;
    let ano = now.getFullYear();
    if (diaNum < now.getDate()) {
      mes += 1;
      if (mes > 12) { mes = 1; ano += 1; }
    }
    results.push(`${String(diaNum).padStart(2,"0")}/${String(mes).padStart(2,"0")}/${ano}`);
  }

  // mapa de meses por nome (com variações)
  const mesesMap = {
    "janeiro": 1, "fevereiro": 2, "março": 3, "marco": 3, "abril": 4, "maio": 5,
    "junho": 6, "julho": 7, "agosto": 8, "setembro": 9, "outubro": 10,
    "novembro": 11, "dezembro": 12
  };
  const mesesAlt = Object.keys(mesesMap).join("|");

  function resolverAnoParaMes(diaNum, mes) {
    let ano = now.getFullYear();
    if (mes < now.getMonth() + 1 || (mes === now.getMonth() + 1 && diaNum < now.getDate())) {
      ano += 1;
    }
    return ano;
  }

  // "dia 01 ou 02 de agosto" / "dias 01 e 02 de agosto" / "01, 02 e 03 de agosto"
  // captura vários dias antecedendo "de <mês>" e aplica o mês a TODOS
  const multiDiasMesRegex = new RegExp(`\\b(?:dias?\\s+)?(\\d{1,2}(?:\\s*(?:,|e|ou|\\/|-)\\s*\\d{1,2})+)\\s+de\\s+(${mesesAlt})\\b`, "gi");
  while ((match = multiDiasMesRegex.exec(text)) !== null) {
    const mes = mesesMap[match[2].toLowerCase()];
    const numeros = match[1].split(/\s*(?:,|e|ou|\/|-)\s*/).map(s => parseInt(s)).filter(n => !isNaN(n));
    for (const diaNum of numeros) {
      const ano = resolverAnoParaMes(diaNum, mes);
      results.push(`${String(diaNum).padStart(2,"0")}/${String(mes).padStart(2,"0")}/${ano}`);
    }
  }

  // "dia 16" / "dia 16 de maio" / "no dia 16"
  // Extras: se o texto contém explicitamente "de <MES>" em algum lugar, aplicar esse mês
  // a "dia N" que não tenham mês próprio (evita bug "dia 01 ou 02 de agosto" virar 01/mês-atual)
  const mesGlobalMatch = text.match(new RegExp(`\\bde\\s+(${mesesAlt})\\b`, "i"));
  const mesGlobalInferido = mesGlobalMatch ? mesesMap[mesGlobalMatch[1].toLowerCase()] : null;

  const diaSoltoRegex = new RegExp(`\\bdias?\\s+(\\d{1,2})(?:\\s+de\\s+(${mesesAlt}))?\\b`, "gi");
  while ((match = diaSoltoRegex.exec(text)) !== null) {
    const diaNum = parseInt(match[1]);
    if (match[2]) {
      const mes = mesesMap[match[2].toLowerCase()];
      const ano = resolverAnoParaMes(diaNum, mes);
      results.push(`${String(diaNum).padStart(2,"0")}/${String(mes).padStart(2,"0")}/${ano}`);
    } else if (mesGlobalInferido) {
      const ano = resolverAnoParaMes(diaNum, mesGlobalInferido);
      results.push(`${String(diaNum).padStart(2,"0")}/${String(mesGlobalInferido).padStart(2,"0")}/${ano}`);
    } else {
      // sem mês explícito: usar mês atual; se o dia já passou, assumir próximo mês
      let mes = now.getMonth() + 1;
      let ano = now.getFullYear();
      if (diaNum < now.getDate()) {
        mes += 1;
        if (mes > 12) { mes = 1; ano += 1; }
      }
      results.push(`${String(diaNum).padStart(2,"0")}/${String(mes).padStart(2,"0")}/${ano}`);
    }
  }

  // "16 de maio" / "16 de junho de 2026"
  const numMesRegex = new RegExp(`\\b(\\d{1,2})\\s+de\\s+(${mesesAlt})(?:\\s+de\\s+(\\d{4}))?\\b`, "gi");
  while ((match = numMesRegex.exec(text)) !== null) {
    const diaNum = parseInt(match[1]);
    const mes = mesesMap[match[2].toLowerCase()];
    let ano = match[3] ? parseInt(match[3]) : now.getFullYear();
    if (!match[3] && (mes < now.getMonth() + 1 || (mes === now.getMonth() + 1 && diaNum < now.getDate()))) {
      ano += 1;
    }
    results.push(`${String(diaNum).padStart(2,"0")}/${String(mes).padStart(2,"0")}/${ano}`);
  }

  // extrai "hoje" e "amanhã" — usar indexOf em vez de \b para evitar problema com acentos
  const t = text.toLowerCase();
  if (t.includes("hoje")) {
    results.push(dateToBR(now));
  }
  if (t.includes("amanhã") || t.includes("amanha") || t.includes("amnha") || t.includes("amanhã")) {
    const amanha = new Date(now);
    amanha.setDate(now.getDate() + 1);
    results.push(dateToBR(amanha));
  }

  // mapa de aliases de dia-da-semana (typos -> nome padrão)
  const diaSemanaCanon = {
    "segunda": "segunda", "segundaa": "segunda", "segunda-feira": "segunda",
    "terça": "terça", "terca": "terça", "terça-feira": "terça", "terca-feira": "terça",
    "quarta": "quarta", "quartaa": "quarta", "quarta-feira": "quarta",
    "quinta": "quinta", "quintaa": "quinta", "quinta-feira": "quinta",
    "sexta": "sexta", "sextaa": "sexta", "sextra": "sexta", "sex": "sexta", "sexta-feira": "sexta",
    "sábado": "sábado", "sabado": "sábado", "sábadoo": "sábado", "sabdo": "sábado",
    "sabao": "sábado", "sabad": "sábado", "sab": "sábado",
    "domingo": "domingo", "domng": "domingo", "domigo": "domingo", "domig": "domingo", "dom": "domingo"
  };

  // "esse sábado", "essa sexta", "próximo domingo", "neste sábado" etc
  const diaSemanaPrefRegex = new RegExp(`(esse|essa|este|esta|neste|nesta|próximo|proxima|próxima|proxima)\\s+(${diaSemanaAlt})`, "gi");
  while ((match = diaSemanaPrefRegex.exec(text)) !== null) {
    const canon = diaSemanaCanon[match[2].toLowerCase()];
    if (canon) {
      const data = proximoDiaSemana(canon);
      if (data) results.push(data);
    }
  }

  // dia-da-semana isolado em qualquer posição do texto
  const diaIsoladoRegex = new RegExp(`(^|\\s)(${diaSemanaAlt})($|\\s|[!?,.])`, "gi");
  while ((match = diaIsoladoRegex.exec(text)) !== null) {
    const canon = diaSemanaCanon[match[2].toLowerCase()];
    if (canon) {
      const data = proximoDiaSemana(canon);
      if (data) results.push(data);
    }
  }

  return [...new Set(results)];
}

function extractDatesFromConversation(currentMessage, history) {
  const allText = [currentMessage, ...history.map(h => h.content || "")].join("\n");
  return extractExplicitDates(allText);
}

// ─── Estado da conversa ───────────────────────────────────────────────────────

async function wasMessageProcessed(messageId) {
  return !!(await redisGet(`msg_processed:${messageId}`));
}

async function markMessageProcessed(messageId) {
  await redisSet(`msg_processed:${messageId}`, "1", 86400);
}

async function shouldSkipDuplicateReply(userId, replyText) {
  const lastReply = await redisGet(`last_reply:${userId}`);
  return lastReply === replyText;
}

async function markLastReply(userId, replyText) {
  await redisSet(`last_reply:${userId}`, replyText, 15);
}

async function salvarUltimaRespostaBot(userId, text) {
  await redisSet(`ultima_resposta_bot:${userId}`, text, 86400 * 7);
}

async function getUltimaRespostaBot(userId) {
  return await redisGet(`ultima_resposta_bot:${userId}`);
}

async function getHistory(userId) {
  const raw = await redisGet(`hist:${userId}`);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function saveHistory(userId, history) {
  await redisSet(`hist:${userId}`, JSON.stringify(history), 86400 * 7);
}

// salva uma mensagem isolada no histórico (mesmo sem processar pelo bot)
async function addToHistory(userId, role, content) {
  if (!content) return;
  const hist = await getHistory(userId);
  hist.push({ role, content });
  if (hist.length > 40) hist.splice(0, 2);
  await saveHistory(userId, hist);
}

async function isPaused(userId) {
  return !!(await redisGet(`paused:${userId}`));
}

async function isGloballyPaused() {
  return !!(await redisGet("global:paused"));
}

async function pauseConversation(userId) {
  // pausa permanente após intervenção humana. Só o comando /start (Telegram)
  // reativa. TTL de 30 dias é só salvaguarda pra chave não ficar eterna no Redis.
  const ttl = 60 * 60 * 24 * 30; // 30 dias

  await redisSet(`paused:${userId}`, "1", ttl);

  console.log(`Conversa com ${userId} pausada (aguardando /start para reativar)`);
}

async function getPendingMessages(userId) {
  const raw = await redisGet(`pending:${userId}`);
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

async function addPendingMessage(userId, message) {
  const messages = await getPendingMessages(userId);
  messages.push(message);
  await redisSet(`pending:${userId}`, JSON.stringify(messages), 86400 * 2);
  // renova TTL do histórico para que conversas que voltam no dia seguinte não percam contexto
  const hist = await redisGet(`hist:${userId}`);
  if (hist) await redisSet(`hist:${userId}`, hist, 86400 * 7);
}

async function clearPendingMessages(userId) {
  await redisDel(`pending:${userId}`);
}

async function getDebounceToken(userId) {
  return await redisGet(`debounce:${userId}`);
}

async function setDebounceToken(userId, token) {
  await redisSet(`debounce:${userId}`, token, 600);
}

async function marcarConversaEscalada(userId, motivo = "") {
  await redisSet(`conversa_escalada:${userId}`, motivo || "1", 86400 * 2);
}

async function isConversaEscalada(userId) {
  return !!(await redisGet(`conversa_escalada:${userId}`));
}

async function limparConversaEscalada(userId) {
  await redisDel(`conversa_escalada:${userId}`);
}

// PONTO 11: follow-up salvo no Redis como fonte de verdade; setTimeout é fallback
async function agendarFollowUp(userId) {
  await redisSet(`followup:${userId}`, Date.now().toString(), Math.ceil(FOLLOWUP_MS / 1000) + 600);

  setTimeout(async () => {
    try {
      const token = await redisGet(`followup:${userId}`);
      if (!token) return;

      if (await isPaused(userId)) return;
      if (await isGloballyPaused()) return;
      if (!(await isHorarioComercial())) return;
      if (await redisGet(`reserva_confirmada:${userId}`)) return;
      if (await redisGet(`humano_encerrou:${userId}`)) return;

      // não envia follow-up se houve intervenção humana nos últimos 5 minutos
      const ultimaIntervencao = await redisGet(`ultima_intervencao:${userId}`);
      if (ultimaIntervencao && Date.now() - parseInt(ultimaIntervencao) < 5 * 60 * 1000) {
        console.log(`Follow-up cancelado para ${userId} — intervenção humana recente`);
        await redisDel(`followup:${userId}`);
        return;
      }

      await redisDel(`followup:${userId}`);

      let mensagem = "Oi! Ficou alguma dúvida? Se quiser, a gente segue por aqui 😊";
      if (await redisGet(`humano_informou:${userId}`)) {
        mensagem = "Oi! Só passando pra saber se ficou alguma dúvida 😊 Se quiser, a gente segue por aqui.";
      }

      // registra abandono ANTES de enviar o follow-up
      try {
        const hist = await getHistory(userId);
        const ultimaClienteMsg = [...(hist || [])].reverse().find(h => h.role === "user")?.content || null;
        await registrarInteracao("abandono_detectado", {
          senderId: userId,
          mensagemCliente: ultimaClienteMsg,
          motivo: "cliente não respondeu em 6h após condições/última resposta (setTimeout)"
        });
      } catch {}

      await redisSet(`echo_bot:${userId}`, "1", 180);
      await sendInstagramMessage(userId, mensagem);
      await salvarUltimaRespostaBot(userId, mensagem);
      console.log(`Follow-up (setTimeout) enviado para ${userId}`);
    } catch (err) {
      console.error(`Erro no follow-up de ${userId}:`, err);
    }
  }, FOLLOWUP_MS);
}

async function cancelarFollowUp(userId) {
  await redisDel(`followup:${userId}`);
}

// ─── Telegram ─────────────────────────────────────────────────────────────────

async function notifyOwner(message) {
  try {
    await fetch(`https://api.telegram.org/bot${TELEGRAM_TOKEN}/sendMessage`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ chat_id: TELEGRAM_CHAT_ID, text: message })
    });
    console.log("Notificado no Telegram!");
  } catch (err) {
    console.error("Erro ao notificar no Telegram:", err);
  }
}

async function handleTelegramCommand(text) {
  const raw = text.trim();
  const cmd = raw.toLowerCase();

  // /Ex DD/MM → força área externa
 
  
  if (cmd === "/pausar") {
    await redisSet("global:paused", "1", 86400 * 7);
    await notifyOwner("⏸️ Bot pausado globalmente. Nenhuma conversa será respondida até você enviar /reativar.");
    return;
  }
       
  // Re-envia a última resposta do bot pra um cliente — útil pra recuperar
  // mensagens que não chegaram (ex: token expirado, API fora do ar).
  // Uso: /reenviar @usuario  OU  /reenviar <id numerico>
  if (cmd.startsWith("/reenviar ") || cmd.startsWith("/reenvio ")) {
    const rest = raw.split(" ").slice(1).join(" ").trim();
    if (!rest) { await notifyOwner("⚠️ Use: /reenviar @usuario  OU  /reenviar <id>"); return; }
    let targetId = rest;
    if (targetId.startsWith("@")) {
      const username = targetId.slice(1).toLowerCase();
      const res = await fetch(`${UPSTASH_URL}/keys/ig_username:*`, {
        headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` }
      });
      const data = await res.json();
      const keys = data.result || [];
      let found = null;
      for (const key of keys) {
        const val = await redisGet(key);
        if (val && val.toLowerCase() === username) {
          found = key.replace("ig_username:", "");
          break;
        }
      }
      if (!found) { await notifyOwner(`⚠️ Usuário ${targetId} não encontrado no cache.`); return; }
      targetId = found;
    }
    const ultima = await redisGet(`ultima_resposta_bot:${targetId}`);
    if (!ultima) { await notifyOwner(`⚠️ Nenhuma última resposta armazenada para ${targetId} (expirou após 7 dias).`); return; }
    try {
      await redisSet(`echo_bot:${targetId}`, "1", 180);
      await sendInstagramMessage(targetId, ultima);
      const uname = await redisGet(`ig_username:${targetId}`);
      await notifyOwner(`✅ Última resposta reenviada para ${targetId}${uname ? ` (@${uname})` : ""}:\n\n"${ultima.substring(0, 200)}${ultima.length > 200 ? "..." : ""}"`);
    } catch (err) {
      await notifyOwner(`⚠️ Falha ao reenviar para ${targetId}: ${err.message}`);
    }
    return;
  }

 if (cmd.startsWith("/start") || cmd.startsWith("/reativar")) {
    // /reativar é alias de /start pra retrocompatibilidade
    const parts = raw.split(" ");
    if (parts.length > 1) {
      let userId = parts[1].trim();
      if (userId.startsWith("@")) {
        const username = userId.slice(1).toLowerCase();
        const res = await fetch(`${UPSTASH_URL}/keys/ig_username:*`, {
          headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` }
        });
        const data = await res.json();
        const keys = data.result || [];
        let found = null;
        for (const key of keys) {
          const val = await redisGet(key);
          if (val && val.toLowerCase() === username) {
            found = key.replace("ig_username:", "");
            break;
          }
        }
        if (!found) { await notifyOwner(`⚠️ Usuário ${userId} não encontrado no cache.`); return; }
        userId = found;
      }
      await limparConversaEscalada(userId);
      await redisDel(`paused:${userId}`);
      await redisDel(`humano_encerrou:${userId}`);
      await redisDel(`humano_informou:${userId}`);
      await redisDel(`followup:${userId}`);
      await redisDel(`debounce:${userId}`);
      await enableForceOutsideHours(3600);
      const pending = await getPendingMessages(userId);
      if (pending.length > 0) {
        const newToken = `${userId}_${Date.now()}`;
        await setDebounceToken(userId, newToken);
        processMessages(userId, newToken);
      }
      const igUsername = await redisGet(`ig_username:${userId}`);
      await notifyOwner(`▶️ ${userId}${igUsername ? ` (@${igUsername})` : ""} reativado e liberado fora do horário por 1h.`);
      return;
    }
    await redisDel("global:paused");
    await enableForceOutsideHours(3600);
    processarFilaAcumulada().catch(err => console.error("Erro ao processar fila no /start:", err));
    await notifyOwner("▶️ Bot reativado globalmente e liberado fora do horário por 1h.");
    return;
  }
 
  if (cmd === "/status") {
    const paused = await isGloballyPaused();
    const comercial = await isHorarioComercial();
    const forceOutside = await isForceOutsideHoursEnabled();
    await notifyOwner(
      paused
        ? "⏸ Bot está PAUSADO globalmente."
        : `▶️ Bot está ATIVO. Agora: ${comercial ? "dentro do horário ✅" : "fora do horário 🌙"}${forceOutside ? " | modo forçado fora do horário ligado 🔓" : ""}`
    );
    return;
  }


  if (cmd === "/limpar") {
    await notifyOwner("🗑 Iniciando limpeza manual de reservas antigas...");
    try {
      const n = await limparReservasAntigas();
      await notifyOwner(`✅ Limpeza concluída: ${n} reserva(s) antiga(s) removida(s).`);
    } catch (err) {
      await notifyOwner(`⚠️ Erro na limpeza: ${err.message}`);
    }
    return;
  }

  if (cmd.startsWith("/status ")) {
    const dataISO = parseDateFromCommand(cmd.slice(8));
    if (!dataISO) { await notifyOwner("⚠️ Data inválida. Use: /status 11/04"); return; }
    const override = await getOverride(dataISO);
    const disp = await verificarDisponibilidade(
      formatDateBR(dataISO).replace(/\/(\d{4})$/, "").split("/").map((v, i) => i === 2 ? v : v).join("/") + "/" + dataISO.split("-")[0]
    );
    let msg = `📅 Status ${formatDateBR(dataISO)}:\n`;
    if (override) msg += `Override manual: ${override === "esg" ? "🔴 ESGOTADO" : "🟡 APENAS EXTERNA"}\n`;
    msg += `Notion: ${disp.tipo} (${disp.count ?? "?"} reservas)`;
    await notifyOwner(msg);
    return;
  }
  
if (cmd.startsWith("/ajustar ")) {
    const partes = raw.slice(9).trim().split(/\s+/);
    const dataISO = parseDateFromCommand(partes[0]);
    if (!dataISO) {
      await notifyOwner("⚠️ Data inválida. Use: /ajustar DD/MM lugares=X horario=HH:MM | /ajustar DD/MM limpar");
      return;
    }

    // /ajustar DD/MM limpar → remove o ajuste
    if (partes[1]?.toLowerCase() === "limpar") {
      await redisDel(`ajuste:${dataISO}`);
      await notifyOwner(`✅ Ajuste removido para ${formatDateBR(dataISO)}`);
      return;
    }

    // parseia pares chave=valor
    const ajuste = {};
    for (let i = 1; i < partes.length; i++) {
      const eq = partes[i].indexOf("=");
      if (eq <= 0) continue;
      const chave = partes[i].slice(0, eq).toLowerCase();
      const valor = partes[i].slice(eq + 1).trim();
      if (!valor) continue;
      if (chave === "lugares") {
        const num = parseInt(valor);
        if (!isNaN(num) && num > 0) ajuste.lugares = num;
      } else if (chave === "horario" || chave === "horário") {
        if (/^\d{1,2}(:\d{2})?$/.test(valor)) ajuste.horario = valor;
      }
    }

    if (Object.keys(ajuste).length === 0) {
      await notifyOwner(
        "⚠️ Nenhum ajuste reconhecido. Use lugares=X e/ou horario=HH:MM\n" +
        "Exemplo: /ajustar 20/06 lugares=10 horario=16:00"
      );
      return;
    }

    // mescla com ajuste existente (permite atualizar campos parciais)
    const atualRaw = await redisGet(`ajuste:${dataISO}`);
    let atual = {};
    if (atualRaw) {
      try { atual = JSON.parse(atualRaw); } catch {}
    }
    const novo = { ...atual, ...ajuste };
    await redisSet(`ajuste:${dataISO}`, JSON.stringify(novo), 86400 * 60);

    const linhas = [`✅ Ajuste salvo para ${formatDateBR(dataISO)}:`];
    if (novo.lugares) linhas.push(`- Lugares: ${novo.lugares}`);
    if (novo.horario) linhas.push(`- Horário limite: ${novo.horario}`);
    await notifyOwner(linhas.join("\n"));
    return;
  }

  if (cmd === "/escalar" || cmd.startsWith("/escalar ")) {
    const partes = raw.slice("/escalar".length).trim().split(/\s+/).filter(Boolean);

    // sem args: lista todas as datas marcadas
    if (partes.length === 0) {
      try {
        const res = await fetch(`${UPSTASH_URL}/keys/escalar_data:*`, {
          headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` }
        });
        const data = await res.json();
        const keys = data.result || [];
        if (keys.length === 0) {
          await notifyOwner("📋 Nenhuma data marcada para escalar.");
          return;
        }
        const datas = keys
          .map(k => k.replace("escalar_data:", ""))
          .sort()
          .map(iso => `• ${formatDateBR(iso)}`)
          .join("\n");
        await notifyOwner(`📋 Datas marcadas para escalar:\n${datas}`);
      } catch (err) {
        await notifyOwner(`⚠️ Erro ao listar datas: ${err.message}`);
      }
      return;
    }

    const dataISO = parseDateFromCommand(partes[0]);
    if (!dataISO) {
      await notifyOwner("⚠️ Data inválida. Use: /escalar DD/MM | /escalar DD/MM/AAAA | /escalar DD/MM limpar");
      return;
    }

    if (partes[1]?.toLowerCase() === "limpar") {
      await redisDel(`escalar_data:${dataISO}`);
      await notifyOwner(`✅ Marcador removido para ${formatDateBR(dataISO)}.`);
      return;
    }

    await redisSet(`escalar_data:${dataISO}`, "1", 86400 * 60);
    await notifyOwner(
      `✅ Data ${formatDateBR(dataISO)} marcada para escalar\n` +
      `Qualquer cliente que mencionar essa data será escalado silenciosamente.`
    );
    return;
  }

  if (cmd.startsWith("/data ")) {
    const parts = raw.slice(6).trim().split(" ");
    const dataISO = parseDateFromCommand(parts[0]);
    if (!dataISO) { await notifyOwner("⚠️ Data inválida. Use: /data DD/MM esg | ext | limpar | (ou só /data DD/MM para briefing)"); return; }
    const acao = parts[1]?.toLowerCase();

    if (acao === "esg") {
      await setOverride(dataISO, "esg");
      await notifyOwner(`🔴 Override setado: ${formatDateBR(dataISO)} → ESGOTADO`);
      return;
    }
    if (acao === "ext") {
      await setOverride(dataISO, "ext");
      await notifyOwner(`🟡 Override setado: ${formatDateBR(dataISO)} → apenas área EXTERNA`);
      return;
    }
    if (acao === "limpar") {
      await clearOverride(dataISO);
      await redisDel(`regra_dia:${dataISO}`);
      await redisDel(`ajuste:${dataISO}`);
      await redisDel(`escalar_data:${dataISO}`);
      await notifyOwner(`✅ Override, briefing, ajuste e marcador de escalada removidos para ${formatDateBR(dataISO)}.`);
      return;
    }

    // sem ação = briefing
    const regraAtual = await getRegraDia(dataISO);
    let msgAtual = "";
    if (regraAtual?.briefing) {
      msgAtual = `\n\n⚙️ Briefing atual:\n"${regraAtual.briefing}"`;
    }
    await redisSet("telegram:aguardando_dia", dataISO, 300);
    await notifyOwner(
      `📅 Briefing para ${formatDateBR(dataISO)}${msgAtual}\n\n` +
      `Responda com texto livre descrevendo o que for diferente neste dia.\n` +
      `Exemplo: "Aniversário do bar. Programação especial a partir das 15h. Reservas seguradas até as 17h."`
    );
    return;
  }

  if (cmd.startsWith("/reservar ") || cmd.startsWith("/reserva ")) {
    let userId = raw.split(" ")[1]?.trim();
    if (!userId) { await notifyOwner("⚠️ Use: /reservar @username"); return; }

    // resolve @username para ID
    if (userId.startsWith("@")) {
      const username = userId.slice(1).toLowerCase();
      const res = await fetch(`${UPSTASH_URL}/keys/ig_username:*`, {
        headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` }
      });
      const data = await res.json();
      const keys = data.result || [];
      let found = null;
      for (const key of keys) {
        const val = await redisGet(key);
        if (val && val.toLowerCase() === username) {
          found = key.replace("ig_username:", "");
          break;
        }
      }
      if (!found) {
        await notifyOwner(`⚠️ Usuário ${userId} não encontrado no cache. Use o ID numérico.`);
        return;
      }
      userId = found;
    }

    // busca histórico e extrai dados de reserva via Claude
    const hist = await getHistory(userId);
    if (hist.length === 0) {
      await notifyOwner(`⚠️ Nenhum histórico encontrado para ${userId}.`);
      return;
    }

    const igUsername = await redisGet(`ig_username:${userId}`);
    await notifyOwner(`🔍 Buscando dados de reserva no histórico de ${userId}${igUsername ? ` (@${igUsername})` : ""}...`);

    try {
      const hojeRef = getDataBrasilia();
      const anoAtual = hojeRef.getFullYear();
      const dataAtualFmt = `${String(hojeRef.getDate()).padStart(2,"0")}/${String(hojeRef.getMonth()+1).padStart(2,"0")}/${anoAtual}`;

      const claudeRes = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": CLAUDE_API_KEY,
          "anthropic-version": "2023-06-01"
        },
        body: JSON.stringify({
          model: "claude-sonnet-4-6",
          max_tokens: 512,
          system: `Você vai extrair, do histórico de conversa de um cliente do Candiá Bar, todos os dados de reserva que estiverem disponíveis.

Data de hoje no fuso de Brasília: ${getDataBrasiliaCompleta()} (numérico: ${dataAtualFmt}).
"Amanhã" = dia seguinte a essa data.
"Essa semana" = semana atual nesse fuso.
Qualquer data sem ano explícito = 2026.
NUNCA usar 2025.
Ao interpretar datas sem ano explícito, sempre usar ${anoAtual}. Se o mês mencionado já passou neste ano (mês menor que o atual), usar ${anoAtual + 1}. NUNCA usar ano de anos anteriores nem fixar manualmente um ano (ex.: 2025) — sempre derivar com base na data acima.

SEMPRE retorne JSON com TODOS os campos abaixo. Se um campo não estiver presente no histórico, retorne string vazia "" (ou 0 para números).

Campos:
- data: "DD/MM/AAAA" (converter 2 dígitos de ano para 20XX; sem ano explícito usar ${anoAtual} ou ${anoAtual + 1} conforme regra acima)
- dia: nome do dia da semana em maiúsculas (SEGUNDA, TERÇA, QUARTA, QUINTA, SEXTA, SÁBADO, DOMINGO) — se houver data e o dia não estiver explícito, derive da data já com o ano correto
- aniversariante: nome completo
- contato: telefone apenas dígitos (ex.: "31984717364")
- total_esperado: número total de pessoas do grupo
- lugares: número de lugares (se só houver um número de pessoas, repetir total_esperado)
- observacao: observações pontuais (string, vazia se nada)
- local: Fundos, Corredor ou Frente (string vazia se sem preferência)

NÃO use o campo "encontrou". Sempre retorne o JSON com os campos preenchidos onde possível.

Responda APENAS o JSON válido, começando com '{' e terminando com '}'. NUNCA escreva texto antes ou depois (sem "Para finalizar", "Aqui estão os dados", explicações, markdown ou comentários). A primeira caractere da sua resposta deve ser '{'.`,
          messages: [
            { role: "user", content: "Histórico da conversa:\n" + hist.map(h => h.role + ": " + h.content).join("\n") }
          ]
        })
      });

      const claudeData = await claudeRes.json();
      const rawText = claudeData.content?.[0]?.text || "";
      const semMarkdown = rawText.replace(/```json|```/g, "").trim();
      // Claude as vezes escreve preamble tipo "Para finalizar, aqui estão os dados:" antes do JSON.
      // Extrai apenas o primeiro bloco {...} balanceado.
      function extrairPrimeiroJson(texto) {
        const start = texto.indexOf("{");
        if (start === -1) return null;
        let depth = 0;
        for (let i = start; i < texto.length; i++) {
          if (texto[i] === "{") depth++;
          else if (texto[i] === "}") {
            depth--;
            if (depth === 0) return texto.substring(start, i + 1);
          }
        }
        return null;
      }
      const jsonStr = extrairPrimeiroJson(semMarkdown) || semMarkdown;
      let dados;
      try {
        dados = JSON.parse(jsonStr);
      } catch (parseErr) {
        console.error(`Falha ao parsear JSON da /reservar para ${userId}. Resposta bruta:`, rawText);
        await notifyOwner(`⚠️ Erro ao extrair dados de reserva: Claude devolveu resposta não-JSON. Trecho: "${rawText.substring(0, 200)}..."\n\nTente gravar manualmente ou refaça o /reservar.`);
        return;
      }

      // corrige ano se Claude inferiu ano anterior ao atual
      if (dados.data) {
        const partes = String(dados.data).split("/");
        if (partes.length === 3) {
          const anoDoc = parseInt(partes[2]);
          if (!isNaN(anoDoc) && anoDoc < anoAtual) {
            // se o mês/dia já passou neste ano, usar o ano seguinte; senão, ano atual
            const mes = parseInt(partes[1]);
            const dia = parseInt(partes[0]);
            const candidata = new Date(anoAtual, mes - 1, dia);
            const novoAno = candidata < hojeRef ? anoAtual + 1 : anoAtual;
            dados.data = `${partes[0].padStart(2,"0")}/${partes[1].padStart(2,"0")}/${novoAno}`;
            console.log(`Ano corrigido na /reservar: ${anoDoc} → ${novoAno}`);
          }
        }
      }

      // sempre recalcula o dia da semana a partir da data corrigida (ignora o que o Claude disse)
      if (dados.data) {
        try { dados.dia = getDiaSemana(dados.data).toUpperCase(); } catch {}
      }
      // se total_esperado vier mas lugares não, usa total
      if (dados.total_esperado && !dados.lugares) dados.lugares = dados.total_esperado;

      const camposObrigatorios = ["aniversariante", "data", "total_esperado", "contato"];
      const labelsCampo = {
        aniversariante: "nome completo do aniversariante",
        data: "data da reserva (DD/MM/AAAA)",
        total_esperado: "número total de pessoas",
        contato: "telefone de contato"
      };
      // trata data no formato DD/MM/AAAA como obrigatória de verdade — "a confirmar", "TBD", etc. contam como ausente
      if (dados.data && !/^\d{1,2}\/\d{1,2}\/\d{4}$/.test(String(dados.data).trim())) {
        console.warn(`Bot emitiu data inválida "${dados.data}" no bloco [RESERVA:] — tratando como ausente`);
        dados.data = null;
      }
      // Datas bloqueadas (bar fechado para evento particular). Se o bot emitiu
      // [RESERVA:] para uma delas, não grava — escala para o atendente humano.
      const DATAS_BLOQUEADAS = ["18/12/2026"];
      if (dados.data) {
        const dataTrim = String(dados.data).trim();
        const dataNormalizada = dataTrim.replace(/^(\d)\//, "0$1/").replace(/\/(\d)\//, "/0$1/");
        if (DATAS_BLOQUEADAS.includes(dataTrim) || DATAS_BLOQUEADAS.includes(dataNormalizada)) {
          console.warn(`Bot tentou gravar reserva em data bloqueada: ${dataTrim}`);
          await notifyOwner(`⚠️ Bot tentou reservar em data bloqueada (${dataTrim}) para cliente ${userId}${igUsername ? ` (@${igUsername})` : ""}. Reserva BLOQUEADA — conversa escalada.`);
          await escalarConversa(userId, `Tentativa de reserva em data bloqueada ${dataTrim}`);
          return;
        }
      }
      const faltam = camposObrigatorios.filter(c => !dados[c] || String(dados[c]).trim() === "" || dados[c] === 0);

      function montarResumo() {
        const linhas = [`🔍 Dados encontrados para ${userId}${igUsername ? ` (@${igUsername})` : ""}:`];
        const renderField = (label, valor) =>
          (valor && String(valor).trim() !== "" && valor !== 0)
            ? `✅ ${label}: ${valor}`
            : `❌ ${label} não encontrado`;
        linhas.push(renderField("Nome", dados.aniversariante));
        linhas.push(renderField("Data", dados.data));
        linhas.push(renderField("Pessoas", dados.total_esperado));
        linhas.push(renderField("Telefone", dados.contato));
        return linhas.join("\n");
      }

      if (faltam.length === 0) {
        const salvou = await salvarReservaNaNotion(dados, userId);
        if (salvou) {
          await redisSet(`reserva_confirmada:${userId}`, "1", 86400 * 30);
          if (dados.data) await redisSet(`reserva_data:${userId}`, dados.data, 86400 * 30);
          await notifyOwner(
            `✅ Reserva gravada!\n📋 ${dados.aniversariante} | ${dados.data} | ${dados.total_esperado} pessoas | ${dados.contato}`
          );
        }
      } else {
        const state = { userId, igUsername: igUsername || "", dados, faltam };
        await redisSet("telegram:aguardando_reserva", JSON.stringify(state), 1800);
        await notifyOwner(`${montarResumo()}\n\nQual o ${labelsCampo[faltam[0]]}?`);
      }
    } catch (err) {
      await notifyOwner(`⚠️ Erro ao extrair dados de reserva: ${err.message}`);
    }
    return;
  }

  if (cmd.startsWith("/marcarreserva ")) {
    let userId = raw.split(" ")[1]?.trim();
    if (!userId) { await notifyOwner("⚠️ Use: /marcarreserva @username ou ID"); return; }
    if (userId.startsWith("@")) {
      const username = userId.slice(1).toLowerCase();
      const res = await fetch(`${UPSTASH_URL}/keys/ig_username:*`, {
        headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` }
      });
      const data = await res.json();
      const keys = data.result || [];
      let found = null;
      for (const key of keys) {
        const val = await redisGet(key);
        if (val && val.toLowerCase() === username) {
          found = key.replace("ig_username:", "");
          break;
        }
      }
      if (!found) { await notifyOwner(`⚠️ Usuário ${userId} não encontrado no cache.`); return; }
      userId = found;
    }
    await redisSet(`reserva_confirmada:${userId}`, "1", 86400 * 30);
    await notifyOwner(`✅ Reserva marcada manualmente para ${userId}`);
    return;
  }

if (cmd === "/desescalar-todos" || cmd === "/desescalar_todos") {
    try {
      const res = await fetch(`${UPSTASH_URL}/keys/conversa_escalada:*`, {
        headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` }
      });
      const data = await res.json();
      const keys = data.result || [];
      if (keys.length === 0) {
        await notifyOwner("✅ Nenhuma conversa escalada no momento.");
        return;
      }
      let reprocessadas = 0;
      const detalhes = [];
      for (const key of keys) {
        const userId = key.replace("conversa_escalada:", "");
        await limparConversaEscalada(userId);
        const username = await redisGet(`ig_username:${userId}`);
        detalhes.push(`• ${username ? `@${username}` : `ID:${userId}`}`);
        const pending = await getPendingMessages(userId);
        if (pending.length > 0) {
          const newToken = `${userId}_${Date.now()}`;
          await setDebounceToken(userId, newToken);
          processMessages(userId, newToken);
          reprocessadas++;
        }
      }
      await notifyOwner(
        `✅ ${keys.length} conversa(s) desescalada(s). ${reprocessadas} com mensagens na fila reprocessadas.\n\n` +
        detalhes.join("\n")
      );
    } catch (err) {
      await notifyOwner(`⚠️ Erro em /desescalar-todos: ${err.message}`);
    }
    return;
  }

  if (cmd === "/retomar" || cmd.startsWith("/retomar ")) {
    const parts = raw.split(" ");
    
    // sem argumento = retoma todos
    if (parts.length === 1) {
      const res = await fetch(`${UPSTASH_URL}/keys/paused:*`, {
        headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` }
      });
      const data = await res.json();
      const keys = data.result || [];
      if (keys.length === 0) {
        await notifyOwner("✅ Nenhuma conversa pausada no momento.");
        return;
      }
      let retomadas = 0;
      for (const key of keys) {
        const userId = key.replace("paused:", "");
        await redisDel(`paused:${userId}`);
        await redisDel(`humano_encerrou:${userId}`);
        await redisDel(`humano_informou:${userId}`);
        await limparConversaEscalada(userId);
        const pending = await getPendingMessages(userId);
        if (pending.length > 0) {
          const newToken = `${userId}_${Date.now()}`;
          await setDebounceToken(userId, newToken);
          processMessages(userId, newToken);
          retomadas++;
        }
      }
      await notifyOwner(`▶️ ${keys.length} conversa(s) despausada(s). ${retomadas} com mensagens na fila processadas.`);
      return;
    }

    // com argumento = retoma específico
    let userId = parts[1].trim();
    if (userId.startsWith("@")) {
      const username = userId.slice(1).toLowerCase();
      const res = await fetch(`${UPSTASH_URL}/keys/ig_username:*`, {
        headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` }
      });
      const data = await res.json();
      const keys = data.result || [];
      let found = null;
      for (const key of keys) {
        const val = await redisGet(key);
        if (val && val.toLowerCase() === username) {
          found = key.replace("ig_username:", "");
          break;
        }
      }
      if (!found) { await notifyOwner(`⚠️ Usuário ${userId} não encontrado no cache.`); return; }
      userId = found;
    }

    await redisDel(`paused:${userId}`);
    await redisDel(`humano_encerrou:${userId}`);
    await redisDel(`humano_informou:${userId}`);
    await redisDel(`followup:${userId}`);
    await limparConversaEscalada(userId);

    const hist = await getHistory(userId);
    if (hist.length === 0) {
      const pending = await getPendingMessages(userId);
      if (pending.length > 0) {
        const newToken = `${userId}_${Date.now()}`;
        await setDebounceToken(userId, newToken);
        processMessages(userId, newToken);
        await notifyOwner(`▶️ Retomando conversa com ${userId} via fila pendente`);
      } else {
        await notifyOwner(`⚠️ Nenhuma mensagem encontrada para ${userId} — peça ao cliente para enviar uma nova mensagem`);
      }
      return;
    }

    const ultimas10 = hist.slice(-10);
    const ultimaMensagemCliente = [...ultimas10].reverse().find(h => h.role === "user");
    if (!ultimaMensagemCliente) {
      const pending = await getPendingMessages(userId);
      if (pending.length > 0) {
        const newToken = `${userId}_${Date.now()}`;
        await setDebounceToken(userId, newToken);
        processMessages(userId, newToken);
        await notifyOwner(`▶️ Retomando conversa com ${userId} via fila pendente`);
      } else {
        await notifyOwner(`⚠️ Nenhuma mensagem encontrada para ${userId} — peça ao cliente para enviar uma nova mensagem`);
      }
      return;
    }

    await addPendingMessage(userId, ultimaMensagemCliente.content);
    const newToken = `${userId}_${Date.now()}`;
    await setDebounceToken(userId, newToken);
    processMessages(userId, newToken);
    await notifyOwner(`▶️ Retomando conversa com ${userId}`);
    return;
  }
  
  if (cmd.startsWith("/relatorio")) {
    const parts = raw.split(/\s+/);
    let diaISO;
    if (parts[1]) {
      const iso = parseDateFromCommand(parts[1]);
      if (!iso) { await notifyOwner("⚠️ Data inválida. Use: /relatorio DD/MM ou /relatorio (sem arg = ontem)"); return; }
      diaISO = iso;
    }
    await notifyOwner(diaISO ? `📊 Gerando relatório de ${formatDateBR(diaISO)}...` : `📊 Gerando relatório de ontem...`);
    gerarRelatorioDiario(diaISO).catch(err => notifyOwner(`⚠️ Erro no relatório: ${err.message}`));
    return;
  }

  if (cmd.startsWith("/interacoes") || cmd === "/interacoes") {
    const parts = raw.split(/\s+/);
    let diaISO;
    if (parts[1]) {
      diaISO = parseDateFromCommand(parts[1]);
      if (!diaISO) { await notifyOwner("⚠️ Data inválida. Use: /interacoes DD/MM ou /interacoes (sem arg = hoje)"); return; }
    } else {
      diaISO = dataBRToISOShort(getDataBrasilia());
    }
    const key = `interacoes:${diaISO}`;
    const raw2 = await redisLRange(key, 0, -1);
    const total = (raw2 || []).length;
    if (total === 0) {
      await notifyOwner(`📊 Interações em ${diaISO}: 0 registros na chave ${key}.\nSe deveria ter eventos, verifique se os pontos-chave estão sendo atingidos (reserva_gravada, escalada, sem_disponibilidade, etc).`);
      return;
    }
    // conta por evento
    const contagem = {};
    const amostra = [];
    for (const s of raw2) {
      try {
        const o = JSON.parse(s);
        contagem[o.evento] = (contagem[o.evento] || 0) + 1;
        if (amostra.length < 8) {
          amostra.push(`${o.ts?.substring(11, 16) || "?"} · ${o.evento}${o.motivo ? ` (${o.motivo})` : ""} · ${o.username || "?"}`);
        }
      } catch {}
    }
    const contagemStr = Object.entries(contagem).map(([k, v]) => `• ${k}: ${v}`).join("\n");
    await notifyOwner(
      `📊 Interações em ${diaISO}: ${total} registros\n\n` +
      `Por evento:\n${contagemStr}\n\n` +
      `Amostra (últimos 8):\n${amostra.join("\n")}`
    );
    return;
  }

  if (cmd.startsWith("/caso ")) {
    let alvo = raw.split(" ").slice(1).join(" ").trim();
    if (!alvo) { await notifyOwner("⚠️ Use: /caso ID ou /caso @username"); return; }
    if (alvo.startsWith("@")) {
      const username = alvo.slice(1).toLowerCase();
      const res = await fetch(`${UPSTASH_URL}/keys/ig_username:*`, {
        headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` }
      });
      const data = await res.json();
      const keys = data.result || [];
      let found = null;
      for (const key of keys) {
        const val = await redisGet(key);
        if (val && val.toLowerCase() === username) {
          found = key.replace("ig_username:", "");
          break;
        }
      }
      if (!found) { await notifyOwner(`⚠️ Usuário ${alvo} não encontrado no cache.`); return; }
      alvo = found;
    }
    const hist = await getHistory(alvo);
    if (!hist || hist.length === 0) {
      await notifyOwner(`⚠️ Sem histórico para ${alvo}.`);
      return;
    }
    const username = await redisGet(`ig_username:${alvo}`);
    const linhas = hist.slice(-30).map(h => {
      const role = h.role === "user" ? "👤" : (h.content && h.content.startsWith("[atendente]") ? "🧑‍💼" : "🤖");
      return `${role} ${String(h.content || "").substring(0, 300)}`;
    });
    // busca eventos do dia atual e do anterior para esse senderId
    const dias = [dataBRToISOShort(getDataBrasilia())];
    const ontem = getDataBrasilia(); ontem.setDate(ontem.getDate() - 1);
    dias.push(dataBRToISOShort(ontem));
    let eventos = [];
    for (const d of dias) {
      const raw2 = await redisLRange(`interacoes:${d}`, 0, -1);
      for (const s of (raw2 || [])) {
        try {
          const o = JSON.parse(s);
          if (o.senderId === alvo) eventos.push(`${o.ts.substring(11,16)} · ${o.evento}${o.motivo ? ` (${o.motivo})` : ""}`);
        } catch {}
      }
    }
    const header = `📋 Conversa — ${username ? `@${username}` : `ID:${alvo}`}\n`;
    const eventosStr = eventos.length ? `\nEventos:\n${eventos.join("\n")}\n` : "";
    await notifyOwner(header + eventosStr + `\n` + linhas.join("\n"));
    return;
  }

  if (cmd === "/help") {
    await notifyOwner(
`📋 Comandos disponíveis:

▶️ ATIVAÇÃO / PAUSA
/start — Reativa bot globalmente e libera fora do horário por 1h
/start ID|@user — Reativa usuário específico (limpa pausa/escalada/follow-up) e libera fora do horário 1h
/reativar ID|@user — Alias de /start (retrocompatibilidade)
/reenviar ID|@user — Re-envia a última resposta do bot (útil quando token expirado deixou msg sem entregar)
/pausar — Pausa o bot globalmente (até 7 dias)
/retomar — Despausa TODAS conversas pausadas e reprocessa filas
/retomar ID|@user — Reinjeta a última mensagem do cliente e reprocessa (use quando o cliente já mandou mas o bot ignorou)
/desescalar-todos — Limpa flag de escalada em TODAS as conversas escaladas e reprocessa filas pendentes

📅 CONFIGURAÇÃO POR DATA
/data DD/MM — Configura briefing livre para uma data (responda em seguida com o texto)
/data DD/MM esg — Marca data como ESGOTADA
/data DD/MM ext — Apenas área EXTERNA disponível
/data DD/MM limpar — Remove override, briefing e ajuste da data

/ajustar DD/MM lugares=X horario=HH:MM — Sobrescreve limite de lugares e/ou horário só para essa data
/ajustar DD/MM lugares=X — Só lugares
/ajustar DD/MM horario=HH:MM — Só horário
/ajustar DD/MM limpar — Remove ajuste

/escalar DD/MM[/AAAA] — Marca uma data: qualquer cliente que mencionar é escalado silenciosamente
/escalar DD/MM limpar — Remove o marcador
/escalar — Lista datas atualmente marcadas

📈 ANÁLISE DE ATENDIMENTO
/relatorio — Gera relatório do dia anterior (Claude Sonnet)
/relatorio DD/MM — Gera relatório de uma data específica
/interacoes — Contagem bruta de eventos do dia atual (debug)
/interacoes DD/MM — Contagem bruta de eventos de uma data
/caso ID|@user — Mostra histórico da conversa + eventos registrados (últimos 2 dias)

📊 STATUS / LIMPEZA
/status — Mostra se o bot está ativo ou pausado
/status DD/MM — Disponibilidade de uma data
/limpar — Arquiva reservas antigas do Notion

📒 RESERVAS
/reservar @user|ID — Extrai reserva do histórico e grava no Notion (pergunta dados faltantes por aqui)
/marcarreserva @user|ID — Marca flag reserva_confirmada manualmente (sem gravar no Notion)

/help — Mostra esta lista`
    );
    return;
  }
}

// ─── Regras especiais por dia ────────────────────────────────────────────────

async function getRegraDia(dataISO) {
  const raw = await redisGet(`regra_dia:${dataISO}`);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

async function setRegraDia(dataISO, regras) {
  await redisSet(`regra_dia:${dataISO}`, JSON.stringify(regras), 86400 * 60);
}

async function processarRespostaDia(dataISO, texto) {
  const briefing = texto.trim();
  if (!briefing) {
    await notifyOwner(`⚠️ Briefing vazio. Escreva as informações do dia livremente.`);
    return;
  }
  await setRegraDia(dataISO, { briefing });
  await notifyOwner(`✅ Briefing salvo para ${formatDateBR(dataISO)}:\n\n"${briefing}"`);
}

// Recebe respostas do atendente para preencher campos faltantes da /reservar interativa
async function processarRespostaReserva(stateRaw, texto) {
  const labelsCampo = {
    aniversariante: "nome completo do aniversariante",
    data: "data da reserva (DD/MM/AAAA)",
    total_esperado: "número total de pessoas",
    contato: "telefone de contato"
  };

  let state;
  try { state = JSON.parse(stateRaw); }
  catch {
    await redisDel("telegram:aguardando_reserva");
    await notifyOwner("⚠️ Estado de reserva corrompido. Use /reservar novamente.");
    return;
  }

  const campo = state.faltam[0];
  const valor = texto.trim();
  if (!valor) {
    await notifyOwner(`⚠️ Resposta vazia. Qual o ${labelsCampo[campo]}?`);
    return;
  }

  if (campo === "contato") {
    state.dados.contato = valor.replace(/\D/g, "");
  } else if (campo === "data") {
    const m = valor.match(/(\d{1,2})[\/-](\d{1,2})(?:[\/-](\d{2,4}))?/);
    if (!m) {
      await notifyOwner(`⚠️ Data inválida. Envie no formato DD/MM ou DD/MM/AAAA.`);
      return;
    }
    const dia = m[1].padStart(2, "0");
    const mes = m[2].padStart(2, "0");
    let ano = m[3] || String(new Date().getFullYear());
    if (ano.length === 2) ano = "20" + ano;
    state.dados.data = `${dia}/${mes}/${ano}`;
    try { state.dados.dia = getDiaSemana(state.dados.data).toUpperCase(); } catch {}
  } else if (campo === "total_esperado") {
    const num = parseInt(valor.replace(/\D/g, ""));
    if (!num || isNaN(num)) {
      await notifyOwner(`⚠️ Número inválido. Quantas pessoas?`);
      return;
    }
    state.dados.total_esperado = num;
    if (!state.dados.lugares) state.dados.lugares = num;
  } else {
    state.dados[campo] = valor;
  }

  state.faltam.shift();

  if (state.faltam.length > 0) {
    await redisSet("telegram:aguardando_reserva", JSON.stringify(state), 1800);
    await notifyOwner(`Qual o ${labelsCampo[state.faltam[0]]}?`);
    return;
  }

  // todos os campos preenchidos — grava no Notion
  await redisDel("telegram:aguardando_reserva");
  const salvou = await salvarReservaNaNotion(state.dados, state.userId);
  if (salvou) {
    await redisSet(`reserva_confirmada:${state.userId}`, "1", 86400 * 30);
    if (state.dados.data) await redisSet(`reserva_data:${state.userId}`, state.dados.data, 86400 * 30);
    const contatoFmt = state.dados.contato.length === 11
      ? `(${state.dados.contato.slice(0,2)}) ${state.dados.contato.slice(2,7)}-${state.dados.contato.slice(7)}`
      : state.dados.contato;
    await notifyOwner(
      `✅ Reserva gravada!\n📋 ${state.dados.aniversariante} | ${state.dados.data} | ${state.dados.total_esperado} pessoas | ${contatoFmt}`
    );
  } else {
    await notifyOwner(`⚠️ Falha ao gravar reserva para ${state.userId}.`);
  }
}

// ─── Instagram ────────────────────────────────────────────────────────────────

async function buscarUsernameInstagram(userId) {
  try {
    const cached = await redisGet(`ig_username:${userId}`);
    if (cached) return cached;
    const res = await fetch(`https://graph.facebook.com/v25.0/${userId}?fields=username&access_token=${IG_TOKEN}`);
    const data = await res.json();
    const username = data.username || null;
    if (username) await redisSet(`ig_username:${userId}`, username, 86400 * 90);
    return username;
  } catch (err) {
    console.error(`Erro ao buscar username de ${userId}:`, err);
    return null;
  }
}

// remove blocos internos antes de enviar ao cliente (defesa em todos os call sites)
function limparBlocosInternos(texto) {
  if (!texto) return texto;
  return texto
    // blocos [COMANDO: ...]
    .replace(/\[(?:CONSULTAR|RESERVA|ESCALAR|BRIEFING)[^\]]*\]/gs, "")
    // blocos [SISTEMA...] ... [/SISTEMA] (safety net — Claude não deveria reproduzir)
    .replace(/\[SISTEMA[^\]]*\][\s\S]*?\[\/SISTEMA\]/gi, "")
    // marcadores isolados de abertura ou fechamento, caso apareçam sozinhos
    .replace(/\[SISTEMA[^\]]*\]/gi, "")
    .replace(/\[\/SISTEMA\]/gi, "")
    // legacy: tags XML antigas
    .replace(/<instrucao_interna>[\s\S]*?<\/instrucao_interna>/gi, "")
    .replace(/<\/?instrucao_interna>/gi, "")
    .trim();
}

// divide mensagens longas em partes preservando parágrafos
function dividirMensagem(texto, limite = 900) {
  if (!texto || texto.length <= limite) return [texto];
  const paragrafos = texto.split("\n\n");
  const mensagens = [];
  let atual = "";
  for (const p of paragrafos) {
    if ((atual + "\n\n" + p).length > limite) {
      if (atual) mensagens.push(atual.trim());
      atual = p;
    } else {
      atual = atual ? atual + "\n\n" + p : p;
    }
  }
  if (atual) mensagens.push(atual.trim());
  return mensagens.filter(m => m && m.length > 0);
}

async function sendInstagramMessage(userId, text) {
  const limpo = limparBlocosInternos(text);
  if (!limpo) return;
  const partes = dividirMensagem(limpo, 900);
  for (let i = 0; i < partes.length; i++) {
    const parte = partes[i];
    const igRes = await fetch(`https://graph.facebook.com/v25.0/${IG_ACCOUNT_ID}/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "Authorization": `Bearer ${IG_TOKEN}`
      },
      body: JSON.stringify({
        recipient: { id: userId },
        message: { text: parte }
      })
    });
    const igData = await igRes.json();
    console.log(`Resposta Graph API (parte ${i+1}/${partes.length}):`, JSON.stringify(igData));
    if (i < partes.length - 1) await sleep(500);
  }
}

// escalada silenciosa: notifica owner, marca como escalada e limpa estado
async function escalarConversa(userId, motivo) {
  const username = await redisGet(`ig_username:${userId}`);
  await notifyOwner(
    `⚠️ Escalonar conversa com ${userId}${username ? ` (@${username})` : ""}\nMotivo: ${motivo}\nUse: /reativar ${userId}`
  );
  await marcarConversaEscalada(userId, motivo);
  await clearPendingMessages(userId);
  await setDebounceToken(userId, `cancelled_${Date.now()}`);
  await cancelarFollowUp(userId);
  console.log(`Conversa ${userId} marcada como escalada (silenciosa). Motivo: ${motivo}`);
  registrarInteracao("escalada", { senderId: userId, motivo }).catch(() => {});
}

// atualiza o campo Local da última reserva do cliente no Notion (sem criar nova entrada)
async function atualizarLocalReservaNoNotion(userId, novoLocal) {
  try {
    const pageId = await buscarPageIdPorInstagram(userId);
    if (!pageId) {
      console.log(`Sem pageId no Notion para ${userId} — não foi possível atualizar local`);
      return false;
    }
    const props = {};
    if (novoLocal && novoLocal !== "Sem preferência") {
      props["Local"] = { select: { name: novoLocal } };
    } else {
      props["Local"] = { select: null };
    }
    const res = await fetch(`https://api.notion.com/v1/pages/${pageId}`, {
      method: "PATCH",
      headers: {
        "Authorization": `Bearer ${NOTION_TOKEN}`,
        "Content-Type": "application/json",
        "Notion-Version": "2022-06-28"
      },
      body: JSON.stringify({ properties: props })
    });
    const result = await res.json();
    if (result.object === "error") {
      console.error(`Erro ao atualizar local no Notion para ${userId}:`, JSON.stringify(result));
      return false;
    }
    console.log(`Local atualizado no Notion para ${userId} → ${novoLocal}`);
    return true;
  } catch (err) {
    console.error(`Exceção ao atualizar local no Notion para ${userId}:`, err);
    return false;
  }
}

// ─── Processamento de mensagens ───────────────────────────────────────────────

async function processMessages(userId, myToken) {
  // PONTO 5: verifica token ANTES do sleep para evitar trabalho desnecessário
  const tokenAntes = await getDebounceToken(userId);
  if (tokenAntes !== myToken) {
    console.log(`Token cancelado para ${userId} antes do debounce — abortando`);
    return;
  }

  await sleep(DEBOUNCE_MS);

  const currentToken = await getDebounceToken(userId);
  if (currentToken !== myToken) {
    console.log(`Token cancelado para ${userId} — outra mensagem chegou`);
    return;
  }

 let paused = await isPaused(userId);
if (paused) {
  console.log(`Conversa com ${userId} pausada (intervenção humana) — aguardando /start para reativar`);
  return;
}

if (await isGloballyPaused()) {
  console.log(`Bot pausado globalmente — mensagens de ${userId} aguardam na fila`);
  return;
}

  const pendingMessages = await getPendingMessages(userId);
  if (pendingMessages.length === 0) {
    console.log(`Nenhuma mensagem pendente para ${userId}`);
    return;
  }

  await clearPendingMessages(userId);

  const mensagensFiltradas = pendingMessages.filter(m => !detectAtraso(m));
  if (mensagensFiltradas.length === 0) {
    console.log(`Todas as mensagens de ${userId} eram de atraso — ignorando`);
    return;
  }
  const combinedMessage = mensagensFiltradas.join(" | ");
  const mensagemEhSoContato = isOnlyPhoneNumber(combinedMessage);

  console.log(`Processando ${pendingMessages.length} mensagem(ns) de ${userId}: ${combinedMessage}`);
  // CRM: garante que cliente existe no Notion
  (async () => {
    try {
      const username = await redisGet(`ig_username:${userId}`);
      await criarOuAtualizarCliente(userId, {
        username: username || "",
        origem: "Orgânico",
        motivo: await detectarMotivoContato(combinedMessage)
      });
    } catch (e) { console.error("Erro CRM processMessages:", e); }
  })();

  await cancelarFollowUp(userId);

  const history = await getHistory(userId);
 const explicitDates = extractExplicitDates(combinedMessage);

const jaTemReserva = await redisGet(`reserva_confirmada:${userId}`);

const textoLower = combinedMessage.toLowerCase();

// PRIORIDADE MÁXIMA: se alguma data mencionada está marcada para escalar via /escalar
// (usa extractExplicitDates que já resolve "amanhã", "essa sexta", "próximo sábado", etc.)
for (const data of explicitDates) {
  const iso = convertDateToISO(data);
  if (await redisGet(`escalar_data:${iso}`)) {
    console.log(`Data ${data} marcada para escalar — escalando ${userId} silenciosamente`);
    await escalarConversa(userId, `Data marcada para escalar: ${data}`);
    return;
  }
}

// Fallback: cliente menciona um dia da semana (sem data específica) e existe
// uma data marcada para escalar nesse mesmo dia da semana nos próximos 60 dias
// → escala silenciosamente. Cobre casos como "abre segunda?" quando há /escalar 29/06.
try {
  const resEsc = await fetch(`${UPSTASH_URL}/keys/escalar_data:*`, {
    headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` }
  });
  const dataEsc = await resEsc.json();
  const keysEsc = dataEsc.result || [];
  if (keysEsc.length > 0) {
    const diasMencionados = {
      segunda: /\b(segunda|seg)\b/.test(textoLower),
      terça:   /\b(terça|terca|ter)\b/.test(textoLower),
      quarta:  /\b(quarta|qua)\b/.test(textoLower),
      quinta:  /\b(quinta|qui)\b/.test(textoLower),
      sexta:   /\b(sexta|sex)\b/.test(textoLower),
      sábado:  /\b(sábado|sabado|sab)\b/.test(textoLower),
      domingo: /\b(domingo|dom)\b/.test(textoLower),
    };
    const algumMencionado = Object.values(diasMencionados).some(v => v);
    if (algumMencionado) {
      const hojeRef = getDataBrasilia();
      for (const key of keysEsc) {
        const iso = key.replace("escalar_data:", "");
        const dataEscBR = formatDateBR(iso);
        const diaEsc = getDiaSemana(dataEscBR);
        if (!diasMencionados[diaEsc]) continue;
        const [diaN, mesN, anoN] = dataEscBR.split("/");
        const dt = new Date(`${anoN}-${mesN}-${diaN}T00:00:00-03:00`);
        const dias = (dt - hojeRef) / (1000 * 60 * 60 * 24);
        if (dias < 0 || dias > 60) continue;
        console.log(`Cliente mencionou "${diaEsc}" e existe escalar_data para ${dataEscBR} — escalando ${userId} silenciosamente`);
        await escalarConversa(userId, `Cliente mencionou ${diaEsc}; data marcada para escalar: ${dataEscBR}`);
        return;
      }
    }
  }
} catch (err) {
  console.error("Erro ao consultar escalar_data:* para fallback por dia-da-semana:", err);
}

// PRIORIDADE ABSOLUTA: cliente pedindo confirmação de reserva existente
// Se tiver reserva no Notion, responde com dados; se não tiver, escala silencioso
{
  // padrões que denotam EXPLICITAMENTE pedido de confirmação de reserva já feita
  const padroesConfirmacaoReserva = [
    /\bconfirm(ar|ando|a|o|e|em|ada|ado)\s+(a\s+)?(minha\s+)?reserva\b/i,
    /\btudo\s+certo\s+(com\s+minha\s+reserva|com\s+minha\s+mesa|pra\s+(hoje|amanh[ãa]|manh[ãa]))\b/i,
    /\bs[óo]\s+confirmando\b/i,
    /\bs[óo]\s+passando\s+pra\s+confirmar\b/i,
    /\bconfirmando\s+(minha\s+)?(presen[çc]a|reserva|mesa)\b/i,
    /\breserva\s+t[áa]\s+(de\s+p[ée]|confirmada|ok|certa)\b/i,
    /\bminha\s+reserva\s+(t[áa]|est[áa]|foi)\b/i
  ];
  // guarda: NÃO é confirmação se cliente usou verbos de INTENÇÃO NOVA
  const verbosNovaReserva = [
    /\bgostaria\s+de\s+(reserv|fazer\s+(uma\s+)?reserva|verific)/i,
    /\bquero\s+(reservar|fazer\s+(uma\s+)?reserva)/i,
    /\bposso\s+(reservar|fazer\s+(uma\s+)?reserva)/i,
    /\bconsigo\s+(reservar|fazer\s+(uma\s+)?reserva)/i,
    /\btem\s+como\s+(reservar|fazer\s+reserva)/i,
    /\bverificar\s+(a\s+)?(possibilidade|disponibilidade)/i,
    /\breservar\s+(uma|mesa|lugar)/i
  ];
  const pareceIntencaoNova = verbosNovaReserva.some(r => r.test(textoLower));
  const pareceConfirmacaoReserva = !pareceIntencaoNova && padroesConfirmacaoReserva.some(r => r.test(textoLower));
  if (pareceConfirmacaoReserva) {
    // busca reserva no Notion por Instagram ID (só futuras)
    const reserva = await buscarReservaCompletaPorInstagram(userId);
    if (reserva && reserva.dataBR) {
      const lugaresInfo = reserva.total_esperado ? `\n👥 ${reserva.total_esperado} pessoas` : "";
      const nomeInfo = reserva.aniversariante ? `\n📋 Nome: ${reserva.aniversariante}` : "";
      const resposta =
        `Sim, sua reserva está confirmada! 🎉\n\n` +
        `📅 ${reserva.dataBR}${reserva.dia ? ` (${reserva.dia})` : ""}${lugaresInfo}${nomeInfo}\n\n` +
        `A gente te espera lá! 🧡`;
      await redisSet(`echo_bot:${userId}`, "1", 180);
      await sendInstagramMessage(userId, resposta);
      await salvarUltimaRespostaBot(userId, resposta);
      console.log(`Cliente ${userId} pediu confirmação — reserva encontrada e confirmada automaticamente`);
      return;
    }
    // sem reserva futura no Notion → escala silencioso
    console.log(`Cliente ${userId} pediu confirmação mas não há reserva futura no Notion — escalando silencioso`);
    await escalarConversa(userId, "Cliente perguntou sobre reserva mas não há registro futuro no Notion");
    return;
  }
}

// PRIORIDADE ABSOLUTA: se cliente quer reserva para hoje, escalar silenciosamente
// antes de consultar disponibilidade, antes de mensagem exata, antes de qualquer outra lógica
if (!jaTemReserva) {
  const hojeBRAtual = dateToBR(getDataBrasilia());
  const algumaDataEhHoje = explicitDates.some(d => d === hojeBRAtual);

  // guard: se cliente mencionou EXPLICITAMENTE alguma data futura, ele não quer "hoje"
  // (expressões como "sabado agora" = próximo sábado, não "hoje")
  const hojeDate = getDataBrasilia();
  const temDataFuturaExplicita = explicitDates.some(d => {
    if (d === hojeBRAtual) return false;
    const [dia, mes, ano] = d.split("/");
    const dt = new Date(`${ano}-${mes}-${dia}T00:00:00-03:00`);
    return !isNaN(dt.getTime()) && dt > hojeDate;
  });

  const temContextoReserva =
    textoLower.includes("reserva") ||
    textoLower.includes("reservar") ||
    textoLower.includes("mesa") ||
    textoLower.includes("aniversário") ||
    textoLower.includes("aniversario");

  // "agora" isolado é ambíguo ("sabado agora", "sexta agora" = próximo X, não hoje)
  // Só considerar "agora" quando aparece nas formas compostas explícitas ("agora mesmo").
  const mencionaHoje =
    /\bhoje\b/.test(textoLower) ||
    /\bhj\b/.test(textoLower) ||
    textoLower.includes("agora mesmo") ||
    textoLower.includes("essa noite") ||
    textoLower.includes("esta noite") ||
    textoLower.includes("hoje à noite") ||
    textoLower.includes("hoje a noite") ||
    textoLower.includes("hoje de noite") ||
    textoLower.includes("essa tarde") ||
    textoLower.includes("esta tarde") ||
    textoLower.includes("hoje de tarde") ||
    textoLower.includes("hoje à tarde") ||
    textoLower.includes("hoje a tarde") ||
    textoLower.includes("hoje cedo");

  const querReservaHoje =
    temContextoReserva &&
    (algumaDataEhHoje || mencionaHoje) &&
    !temDataFuturaExplicita;

  if (querReservaHoje) {
    console.log(`Reserva para hoje detectada de ${userId} — escalada silenciosa antes de qualquer fluxo`);
    await escalarConversa(userId, "Cliente quer reserva para hoje");
    return;
  }
}

const querAlterarReserva =
  textoLower.includes("alterar") ||
  textoLower.includes("mudar") ||
  textoLower.includes("trocar") ||
  textoLower.includes("remarcar") ||
  textoLower.includes("cancelar") ||
  textoLower.includes("cancelamento") ||
  textoLower.includes("aumentar") ||
  textoLower.includes("diminuir") ||
  textoLower.includes("mais pessoas") ||
  textoLower.includes("menos pessoas");

  // só consulta disponibilidade se a mensagem tiver contexto de reserva
  const textoTemContextoReserva =
    textoLower.includes("reserva") ||
    textoLower.includes("mesa") ||
    textoLower.includes("reservar") ||
    textoLower.includes("lugar") ||
    textoLower.includes("lugares") ||
    textoLower.includes("aniversário") ||
    textoLower.includes("aniversario") ||
    textoLower.includes("tem vaga") ||
    textoLower.includes("disponib") ||
    querAlterarReserva ||
    (await redisGet(`aguardando_contato:${userId}`)) !== null ||
    history.some(h => h.role === "assistant" && h.content?.includes("[RESERVA:"));

  let disponibilidadeInfo = "";
  // basta ter uma data explícita + não ter reserva (ou querer alterar) para checar disponibilidade.
  // o filtro textoTemContextoReserva era muito restritivo — "chá de casa nova dia 17/10", "pensando sábado"
  // etc. não disparavam, deixando o bot sem a info padrão de sábado (coberto/descoberto).
  const deveChecarDisp = (!jaTemReserva || querAlterarReserva) &&
    (explicitDates.length > 0 || textoTemContextoReserva);
  if (deveChecarDisp) {
    const hojeStr = dateToBR(getDataBrasilia());
    for (const data of explicitDates) {
      const disp = await verificarDisponibilidade(data);
      // bloqueia reserva no mesmo dia após horário limite
      if (data === hojeStr) {
        const horaAtual = getHoraBrasilia();
        const diaSemana = getDiaSemana(data);
        const horariosLimite = { "sexta": 19, "sábado": 15, "domingo": 14, "terça": 19, "quarta": 19, "quinta": 19, "segunda": 19 };
        const limiteHora = horariosLimite[diaSemana] || 19;
        if (horaAtual >= limiteHora) {
          disponibilidadeInfo += `Data ${data}: reservas encerradas para hoje — horário limite já passou.\n`;
          continue;
        }
      }
      console.log(`Disponibilidade para ${data}:`, disp);
      // ambas condições precisam bater: disponivel=false E tipo=esgotado (defesa em profundidade)
      if (disp && disp.disponivel === false && disp.tipo === "esgotado") {
        disponibilidadeInfo += `⚠️ ATENÇÃO: As reservas para ${data} (${disp.diaSemana}) estão ESGOTADAS. NÃO confirme nem prometa reserva para essa data. Informe ao cliente que não há mais vagas e sugira outra data.\n`;
        // Se for data de fim-de-semana (sex/sáb/dom), checa as outras 2 e sugere
        const alternativas = await listarAlternativasFimDeSemana(data);
        if (alternativas.length > 0) {
          disponibilidadeInfo += `ALTERNATIVAS NO MESMO FIM DE SEMANA (oferecer ao cliente perguntando se tem interesse): ${alternativas.map(a => `${a.data} (${a.dia}) ${a.tipo === "descoberto" ? "— provavelmente área externa" : ""}`).join("; ")}\n`;
        }
        registrarInteracao("sem_disponibilidade", { senderId: userId, motivo: `${data} (${disp.diaSemana}) esgotada`, dadosReserva: { data, dia: disp.diaSemana } }).catch(() => {});
      } else if (disp.tipo === "descoberto") {
        disponibilidadeInfo += `Data ${data} (${disp.diaSemana}): disponível. Área coberta praticamente esgotada — provavelmente a reserva ficará na área externa (calçada), mas NUNCA garantir isso ao cliente. Usar a mensagem exata do dia (variante descoberta) que já contém a redação correta ("provavelmente sua reserva ficará na área externa..."). ${disp.vagasDescoberto} vagas de descoberto restantes.\n`;
      } else if (disp.tipo === "coberto") {
        disponibilidadeInfo += `Data ${data} (${disp.diaSemana}): disponível (${disp.vagasCoberto} vagas restantes).\n`;
      } else {
        disponibilidadeInfo += `Data ${data} (${disp.diaSemana}): disponível, sem limite de reservas.\n`;
      }
    }
  }

  history.push({ role: "user", content: combinedMessage });
  if (history.length > 40) history.splice(0, 2);

  paused = await isPaused(userId);
  if (paused) {
    console.log(`Conversa com ${userId} pausada antes do Claude — cancelando`);
    return;
  }

  // busca regras especiais do dia atual
function getPrimaryDate(explicitDates, currentMessage, history = []) {
  if (!explicitDates || explicitDates.length === 0) return null;
  // prioriza datas da mensagem atual
  const datesInCurrent = extractExplicitDates(currentMessage);
  if (datesInCurrent.length > 0) return datesInCurrent[0];
  // segunda prioridade: últimas 3 mensagens do histórico
  const ultimas3 = history.slice(-3).map(h => h.content || "").join(" ");
  const datesInRecent = extractExplicitDates(ultimas3);
  if (datesInRecent.length > 0) {
    const hoje = getDataBrasilia();
    const futuras = datesInRecent
      .map(d => { const [dia,mes,ano] = d.split("/"); return { d, dt: new Date(`${ano}-${mes}-${dia}`) }; })
      .filter(x => !isNaN(x.dt.getTime()) && x.dt >= hoje)
      .sort((a,b) => b.dt - a.dt);
    if (futuras.length > 0) return futuras[0].d;
  }
  // fallback: mais recente no histórico que seja futura
  const hoje = getDataBrasilia();
  const futuras = explicitDates
    .map(d => { const [dia,mes,ano] = d.split("/"); return { d, dt: new Date(`${ano}-${mes}-${dia}`) }; })
    .filter(x => {
      // ignora datas inválidas como 25/30
      return !isNaN(x.dt.getTime()) && x.dt >= hoje;
    })
    .sort((a,b) => b.dt - a.dt);
  return futuras.length > 0 ? futuras[0].d : null;
}
let dataPrincipal = getPrimaryDate(explicitDates, combinedMessage, history);

// Se cliente já tem reserva confirmada e nenhuma data foi extraída,
// usar a data da reserva para consultar briefing/programação automaticamente.
if (!dataPrincipal && jaTemReserva) {
  const dataReservaCliente = await getDataReservaCliente(userId);
  if (dataReservaCliente) {
    dataPrincipal = dataReservaCliente;
    console.log(`Sem data na msg — usando data da reserva confirmada (${dataPrincipal}) para ${userId}`);
  }
}

// 3ª fonte: data da última mensagem exata enviada (sábado/sexta/domingo) — útil para follow-ups
if (!dataPrincipal) {
  const dataMsgExata = await redisGet(`msg_exata_data:${userId}`);
  if (dataMsgExata) {
    dataPrincipal = dataMsgExata;
    console.log(`Sem data na msg — usando data da mensagem exata recente (${dataMsgExata}) para ${userId}`);
  }
}

// 4ª fonte: data resolvida em rodadas anteriores desta mesma conversa (persistida por 1h)
if (!dataPrincipal) {
  const dataContexto = await redisGet(`data_contexto:${userId}`);
  if (dataContexto) {
    dataPrincipal = dataContexto;
    console.log(`Sem data na msg — usando data_contexto persistido (${dataContexto}) para ${userId}`);
  }
}

// se resolvemos uma dataPrincipal (por qualquer fonte), persistir para as próximas rodadas
if (dataPrincipal) {
  await redisSet(`data_contexto:${userId}`, dataPrincipal, 3600);
}

let dataISOConsulta = dataPrincipal ? convertDateToISO(dataPrincipal) : null;

// detecta se dataPrincipal está no passado (cliente provavelmente errou ano/mês)
let dataPrincipalNoPassado = false;
if (dataPrincipal) {
  try {
    const [diaDP, mesDP, anoDP] = dataPrincipal.split("/");
    const dtDP = new Date(`${anoDP}-${mesDP.padStart(2,"0")}-${diaDP.padStart(2,"0")}T00:00:00-03:00`);
    const hojeDP = getDataBrasilia();
    dataPrincipalNoPassado = !isNaN(dtDP.getTime()) && dtDP < hojeDP;
  } catch {}
}

const regrasDiaConsulta = dataISOConsulta
  ? await getRegraDia(dataISOConsulta)
  : null;
console.log(`Briefing para ${dataISOConsulta}:`, regrasDiaConsulta);
// busca programação musical para TODAS as datas mencionadas na mensagem
// (não só a dataPrincipal — cliente pode perguntar sobre "quarta e quinta" ao mesmo tempo)
let programacaoConsulta = null;
let programacoesExtras = [];
if (dataPrincipal) {
  programacaoConsulta = await buscarProgramacaoPorData(dataISOConsulta);
  console.log(`Programação conteúdo:`, programacaoConsulta);
  console.log(`Programação para ${dataISOConsulta}: ${programacaoConsulta ? `encontrada${programacaoConsulta.especial ? " (especial)" : ""}` : "não encontrada"}`);

  // Persiste programação especial no Redis para sobreviver a rodadas onde dataPrincipal fica null.
  // TTL curto o suficiente para não vazar entre eventos diferentes, longo o suficiente para
  // cobrir o resto da conversa (1 semana).
  if (programacaoConsulta && programacaoConsulta.especial) {
    try {
      await redisSet(`programacao_especial:${userId}`, JSON.stringify({
        dataBR: dataPrincipal,
        mensagemExata: programacaoConsulta.mensagemExata || null,
        instrucoes: programacaoConsulta.instrucoes || null,
        linhas: programacaoConsulta.linhas || null
      }), 60 * 60 * 24 * 7);
    } catch {}
  }

  // busca programação das demais datas explícitas (evitando duplicar dataPrincipal)
  const datasParaConsultar = (explicitDates || []).filter(d => d !== dataPrincipal);
  for (const dataBR of datasParaConsultar) {
    try {
      const iso = convertDateToISO(dataBR);
      const progExtra = await buscarProgramacaoPorData(iso);
      if (progExtra) {
        programacoesExtras.push({ dataBR, iso, prog: progExtra });
        console.log(`Programação extra para ${iso}: encontrada`);
      } else {
        console.log(`Programação extra para ${iso}: não encontrada`);
      }
    } catch (err) {
      console.error(`Erro ao buscar programação extra para ${dataBR}:`, err);
    }
  }
}

// Se a data veio de fallback (reserva/msg exata/data_contexto) e não foi consultada no loop acima,
// verificar disponibilidade e injetar o aviso adequado (esgotado/descoberto/coberto).
if (dataPrincipal && !explicitDates.includes(dataPrincipal) && !jaTemReserva) {
  try {
    const dispFallback = await verificarDisponibilidade(dataPrincipal);
    console.log(`Disponibilidade fallback para ${dataPrincipal}:`, JSON.stringify(dispFallback));
    if (dispFallback && dispFallback.disponivel === false && dispFallback.tipo === "esgotado") {
      disponibilidadeInfo += `\n⚠️ ATENÇÃO: As reservas para ${dataPrincipal} estão ESGOTADAS. NÃO confirme nem prometa reserva para essa data. Informe ao cliente que não há mais vagas e sugira outra data.\n`;
      const alternativasFb = await listarAlternativasFimDeSemana(dataPrincipal);
      if (alternativasFb.length > 0) {
        disponibilidadeInfo += `ALTERNATIVAS NO MESMO FIM DE SEMANA (oferecer ao cliente perguntando se tem interesse): ${alternativasFb.map(a => `${a.data} (${a.dia}) ${a.tipo === "descoberto" ? "— provavelmente área externa" : ""}`).join("; ")}\n`;
      }
    } else if (dispFallback && dispFallback.tipo === "descoberto") {
      disponibilidadeInfo += `\nData ${dataPrincipal} (${dispFallback.diaSemana}): disponível. Área coberta praticamente esgotada — provavelmente a reserva ficará na área externa (calçada), mas NUNCA garantir isso ao cliente. Usar a mensagem exata do dia (variante descoberta) que já contém a redação correta ("provavelmente sua reserva ficará na área externa..."). ${dispFallback.vagasDescoberto} vagas de descoberto restantes.\n`;
    } else if (dispFallback && dispFallback.tipo === "coberto") {
      disponibilidadeInfo += `\nData ${dataPrincipal} (${dispFallback.diaSemana}): disponível (${dispFallback.vagasCoberto} vagas restantes).\n`;
    }
  } catch (err) {
    console.error(`Erro ao verificar disponibilidade fallback para ${dataPrincipal}:`, err);
  }
}

// Fallback: se nenhuma programação foi consultada nesta rodada mas há programação
// especial persistida para este userId (de rodadas anteriores), re-usar para manter
// as INSTRUÇÕES ESPECIAIS DO DIA vigentes durante toda a conversa sobre esse evento.
if (!programacaoConsulta) {
  try {
    const progPersistRaw = await redisGet(`programacao_especial:${userId}`);
    if (progPersistRaw) {
      const progPersist = JSON.parse(progPersistRaw);
      if (progPersist && (progPersist.mensagemExata || progPersist.instrucoes)) {
        programacaoConsulta = {
          linhas: progPersist.linhas || "",
          especial: true,
          mensagemExata: progPersist.mensagemExata || null,
          instrucoes: progPersist.instrucoes || null
        };
        if (!dataPrincipal && progPersist.dataBR) {
          dataPrincipal = progPersist.dataBR;
          dataISOConsulta = convertDateToISO(progPersist.dataBR);
          console.log(`Sem data na msg — usando dataBR da programação especial persistida (${progPersist.dataBR}) para ${userId}`);
        }
        console.log(`Programação especial persistida reinjetada para ${userId} (${progPersist.dataBR})`);
      }
    }
  } catch (err) {
    console.error(`Erro ao ler programação especial persistida para ${userId}:`, err);
  }
}

// não injeta esgotado se cliente já tem reserva
if (jaTemReserva && disponibilidadeInfo.includes("ESGOTADA")) {
  disponibilidadeInfo = disponibilidadeInfo.replace(/.*ESGOTADA.*\n/g, "");
}

// busca ajuste manual de lugares/horário para a data
let ajusteDia = null;
if (dataISOConsulta) {
  const ajusteRaw = await redisGet(`ajuste:${dataISOConsulta}`);
  if (ajusteRaw) {
    try { ajusteDia = JSON.parse(ajusteRaw); }
    catch { ajusteDia = null; }
  }
}

let systemPrompt = getSystemPrompt(
  disponibilidadeInfo || null,
  regrasDiaConsulta
);

// Injeta o dia da semana REAL da dataPrincipal como fato autoritativo.
// LLMs errarm cálculo de data o tempo todo — então em vez de deixar o Claude
// "calcular" se 29/12/2026 é sábado, informamos direto.
if (dataPrincipal) {
  try {
    const diaSemanaReal = getDiaSemana(dataPrincipal);
    if (diaSemanaReal) {
      // Capitaliza para exibição no modelo de confirmação ("Sábado" em vez de "sábado")
      const diaCap = diaSemanaReal.charAt(0).toUpperCase() + diaSemanaReal.slice(1);
      systemPrompt += `\n\n[SISTEMA — NÃO REPRODUZIR]FATO AUTORITATIVO — DIA DA SEMANA DA DATA PRINCIPAL:\nA data ${dataPrincipal} cai numa **${diaSemanaReal.toUpperCase()}** (não calcule nem adivinhe — use este valor).\n- No bloco [RESERVA: ...], o campo "dia=" DEVE ser "${diaSemanaReal}".\n- No modelo de confirmação "Reserva confirmada!", o campo "Dia:" DEVE ser "${diaCap}".\n- Os limites (horário-limite da mesa, lugares garantidos, etc.) devem seguir as regras de "${diaSemanaReal}", não inferir de outra forma.\n[/SISTEMA]\n`;
    }
  } catch (err) {
    console.error(`Erro ao calcular diaSemana para ${dataPrincipal}:`, err);
  }
}

// Renderiza a mensagem exata do dia (sáb/sex/dom) no código e injeta como bloco pronto.
// Evita o Claude parafrasear/errar o template. Programação especial sobrepõe (ver abaixo).
// IMPORTANTE: NÃO injetar se a data estiver ESGOTADA — o Claude precisa ver só o aviso
// de esgotado em disponibilidadeInfo e NÃO oferecer reserva.
// Datas com horário de funcionamento especial — aviso adicional na msg exata
// Formato: "DD/MM/AAAA": "linha a acrescentar no final da msg exata, antes do 'Bora fazer a reserva?'"
const HORARIOS_ESPECIAIS_MSG = {
  "20/12/2026": "Ahh, só um detalhe importante pra esse domingo: nesse dia específico funcionaremos das 12h às 17h (horário especial), tá? 😊"
};

if (dataPrincipal && !jaTemReserva) {
  try {
    const dispPraMsg = await verificarDisponibilidade(dataPrincipal);
    const diaMsg = dispPraMsg?.diaSemana;
    const esgotado = dispPraMsg?.disponivel === false && dispPraMsg?.tipo === "esgotado";
    if (MSG_EXATA_CONFIG[diaMsg] && !esgotado) {
      const tipoMsg = dispPraMsg.tipo === "descoberto" ? "descoberto" : "coberto";
      let msgRenderizada = renderMsgExata(diaMsg, tipoMsg, ajusteDia);
      // Se houver aviso de horário especial para essa data, insere a linha antes
      // do fecho "Bora fazer a reserva?" (ou no final, se não encontrar o fecho).
      const avisoHorario = HORARIOS_ESPECIAIS_MSG[dataPrincipal];
      if (msgRenderizada && avisoHorario) {
        if (msgRenderizada.includes("Bora fazer a reserva?")) {
          msgRenderizada = msgRenderizada.replace(
            "Bora fazer a reserva?",
            `${avisoHorario}\n\nBora fazer a reserva?`
          );
        } else {
          msgRenderizada = `${msgRenderizada}\n\n${avisoHorario}`;
        }
      }
      if (msgRenderizada) {
        systemPrompt += `\n\n[SISTEMA — NÃO REPRODUZIR]MENSAGEM EXATA DO DIA (${dataPrincipal} — ${diaMsg} — ${tipoMsg}) — se o fluxo pedir para enviar a mensagem exata do dia, use APENAS o texto entre as linhas ===INICIO=== e ===FIM===, palavra por palavra, sem acrescentar ou remover nada. REGRA CRÍTICA: jamais incluir as próprias linhas "===INICIO===" ou "===FIM===" na resposta ao cliente — elas são apenas delimitadores internos.\n===INICIO===\n${msgRenderizada}\n===FIM===\n[/SISTEMA]\n`;
      }
    } else if (esgotado) {
      console.log(`MSG_EXATA NÃO injetada para ${dataPrincipal} — data esgotada`);
    }
  } catch (err) {
    console.error(`Erro ao renderizar msg exata para ${dataPrincipal}:`, err);
  }
}

// escalação automática se briefing contém "escalar" — silenciosa, sem chamar Claude e sem enviar mensagem ao cliente
if (regrasDiaConsulta?.briefing && regrasDiaConsulta.briefing.toLowerCase().includes("escalar")) {
  const usernameEsc = await redisGet(`ig_username:${userId}`);
  await notifyOwner(`⚠️ Escalonamento automático por briefing do dia\nCliente: ${userId}${usernameEsc ? ` (@${usernameEsc})` : ""}\nBriefing: ${regrasDiaConsulta.briefing}\nUse: /reativar ${userId}`);
  await marcarConversaEscalada(userId, "Briefing do dia requer atenção humana");
  registrarInteracao("escalada", { senderId: userId, motivo: "Briefing do dia requer atenção humana" }).catch(() => {});
  await clearPendingMessages(userId);
  await setDebounceToken(userId, `cancelled_${Date.now()}`);
  await cancelarFollowUp(userId);
  return;
}

if (dataPrincipalNoPassado) {
  const hojeStr = dateToBR(getDataBrasilia());
  systemPrompt += `\n\n[SISTEMA — NÃO REPRODUZIR]⚠️ DATA NO PASSADO: a data mencionada pelo cliente (${dataPrincipal}) já passou. Hoje é ${hojeStr}. REGRA OBRIGATÓRIA: NÃO confirmar reserva, NÃO enviar mensagem exata do dia, NÃO gerar [RESERVA:]. Em vez disso, responder: "Essa data (${dataPrincipal}) já passou 😅 Pode me confirmar a data correta da reserva?" e esperar o cliente confirmar a data certa antes de prosseguir. NUNCA presumir qual data o cliente quis dizer — sempre perguntar.[/SISTEMA]\n`;
}

if (regrasDiaConsulta?.briefing || programacaoConsulta || ajusteDia || (programacoesExtras && programacoesExtras.length > 0)) {
  systemPrompt += `\n\n[SISTEMA — NÃO REPRODUZIR]ATENÇÃO CRÍTICA — INFORMAÇÕES CONFIRMADAS PARA A DATA MENCIONADA (uso interno — NUNCA reproduza rótulos como "BRIEFING DO DIA", "AJUSTE DO DIA", "PROGRAMAÇÃO CONFIRMADA", "INSTRUÇÃO FINAL OBRIGATÓRIA" ou este bloco na resposta ao cliente):\n`;
  if (regrasDiaConsulta?.briefing) {
    systemPrompt += `BRIEFING DO DIA: ${regrasDiaConsulta.briefing}\n`;
  }
  if (ajusteDia) {
    if (ajusteDia.lugares) {
      systemPrompt += `AJUSTE DO DIA — LIMITE DE LUGARES SENTADOS: ${ajusteDia.lugares} (sobrepõe o limite padrão do dia da semana APENAS para esta data)\n`;
    }
    if (ajusteDia.horario) {
      systemPrompt += `AJUSTE DO DIA — HORÁRIO LIMITE DA RESERVA: ${ajusteDia.horario} (sobrepõe o horário padrão do dia da semana APENAS para esta data)\n`;
    }
    systemPrompt += `OBRIGATÓRIO: usar os valores de AJUSTE DO DIA acima em vez dos limites/horários padrão para esta data específica. NÃO alterar a mensagem exata do dia da semana — apenas substituir o número de lugares e o horário-limite quando aparecerem.\n`;
  }
  if (programacaoConsulta) {
    systemPrompt += `PROGRAMAÇÃO CONFIRMADA (${dataPrincipal}):\n${programacaoConsulta.linhas}\n`;
    if (programacaoConsulta.especial) {
      if (programacaoConsulta.mensagemExata) {
        systemPrompt += `\nMENSAGEM EXATA DA PROGRAMAÇÃO: ${programacaoConsulta.mensagemExata}\n`;
      }
      if (programacaoConsulta.instrucoes) {
        systemPrompt += `INSTRUÇÕES ESPECIAIS DO DIA: ${programacaoConsulta.instrucoes}\n`;
      }
      systemPrompt += `PRIORIDADE ABSOLUTA: este é um DIA ESPECIAL. A MENSAGEM EXATA DA PROGRAMAÇÃO acima SUBSTITUI integralmente a mensagem exata padrão do dia da semana (sábado/sexta/domingo) para QUALQUER pergunta sobre reserva, evento ou programação. As INSTRUÇÕES ESPECIAIS DO DIA sobrepõem os limites padrão de lugares, horário-limite e área coberta/descoberta — use os valores das instruções especiais em vez dos padrões do dia da semana. Quando o cliente pedir reserva, enviar a MENSAGEM EXATA DA PROGRAMAÇÃO primeiro, aplicando as INSTRUÇÕES ESPECIAIS DO DIA (lugares, horário) e perguntando se quer prosseguir. Ignorar completamente a MENSAGEM EXATA DO DIA renderizada (sáb/sex/dom padrão) nesse dia.\n`;
    }
  }
  for (const extra of programacoesExtras) {
    systemPrompt += `PROGRAMAÇÃO CONFIRMADA (${extra.dataBR}):\n${extra.prog.linhas}\n`;
  }
  systemPrompt += `INSTRUÇÃO FINAL OBRIGATÓRIA: Responda AGORA com os dados acima. "A confirmar" significa atração ainda não divulgada — informe normalmente como "atração a confirmar". NUNCA diga que não tem programação. NUNCA redirecione para o Instagram se este bloco existir. NUNCA diga que vai checar ou verificar a programação. Se em mensagens anteriores você disse que não tinha a programação, IGNORE — agora você TEM os dados e DEVE usá-los.[/SISTEMA]\n`;
}

  const contatoDetectado = await redisGet(`contato_detectado:${userId}`);
  if (contatoDetectado) {
    systemPrompt += `\n[SISTEMA — NÃO REPRODUZIR]CONTATO JÁ INFORMADO PELO CLIENTE: ${contatoDetectado}. IMPORTANTE: se o único dado que faltava para concluir a reserva era o contato, considere este contato como válido e prossiga para a confirmação final da reserva. NÃO peça o contato novamente. Gere a resposta final de confirmação e inclua o bloco [RESERVA: ...] completo com esse contato. NUNCA reproduza este bloco na resposta ao cliente.[/SISTEMA]\n`;
  }

  if (mensagemEhSoContato) {
    systemPrompt += `\n[SISTEMA — NÃO REPRODUZIR]A MENSAGEM ATUAL DO CLIENTE É APENAS O CONTATO. Se já houver contexto suficiente da reserva nas mensagens anteriores, conclua a reserva agora. NÃO trate esta mensagem como novo assunto. NÃO peça o contato novamente. NUNCA reproduza este bloco na resposta.[/SISTEMA]\n`;
  }

  const ultimaRespostaBot = await getUltimaRespostaBot(userId);
  if (ultimaRespostaBot) {
    systemPrompt += `\n[SISTEMA — NÃO REPRODUZIR]ÚLTIMA MENSAGEM ENVIADA PELO BOT (uso interno para dar continuidade — não reproduzir este rótulo): ${ultimaRespostaBot}[/SISTEMA]\n`;
  }

  // se já enviou a mensagem exata recentemente, NÃO reenviar — ir direto para coleta de dados
  if (await redisGet(`msg_exata_enviada:${userId}`)) {
    systemPrompt += `\n[SISTEMA — NÃO REPRODUZIR]MENSAGEM EXATA JÁ FOI ENVIADA NESTA CONVERSA: a mensagem exata de sábado/sexta/domingo já foi enviada ao cliente. NUNCA reenviar a mensagem exata novamente nesta conversa. Continuar o fluxo: se o cliente confirmou ("sim", "bora", "pode ser" etc), pedir nome completo, telefone e previsão de convidados. Se o cliente perguntar outra coisa, responder normalmente sem repetir a mensagem exata. NUNCA reproduza este bloco na resposta ao cliente.[/SISTEMA]\n`;
  }

  // detecta se a mensagem atual é uma confirmação e ainda não há reserva gravada
  const palavrasConfirmacao = [
    "sim", "ok", "pode", "bora", "quero", "confirma", "pode reservar",
    "pode fazer", "vamos", "pode ser", "tá bom", "ta bom", "beleza",
    "combinado", "fechado", "pode sim", "claro", "com certeza"
  ];
  const msgConfirmacaoLower = combinedMessage.toLowerCase().trim();
  const mensagemEhConfirmacao =
    msgConfirmacaoLower.length > 0 &&
    (
      palavrasConfirmacao.some(p => msgConfirmacaoLower === p) ||
      (msgConfirmacaoLower.length <= 40 && palavrasConfirmacao.some(p => msgConfirmacaoLower.includes(p)))
    );
  if (mensagemEhConfirmacao && !jaTemReserva) {
    systemPrompt += `\n\n[SISTEMA — NÃO REPRODUZIR]ATENÇÃO CRÍTICA — TENTATIVA DE FECHAMENTO DE RESERVA (uso interno — NUNCA reproduza este bloco na resposta ao cliente):
O cliente acabou de enviar uma mensagem de confirmação e ainda não há reserva gravada. Analise o histórico COMPLETO desta conversa (incluindo mensagens marcadas como [atendente] e o RESUMO DA CONVERSA se existir) e verifique se todos os dados obrigatórios da reserva estão presentes:
- Nome completo do aniversariante
- Telefone (com DDD, apenas dígitos)
- Data (DD/MM/AAAA)
- Número de pessoas (total_esperado)

Regras OBRIGATÓRIAS:
1. Se TODOS os 4 dados obrigatórios estiverem no histórico, gere IMEDIATAMENTE a mensagem de confirmação padrão + o bloco [RESERVA: ...] com esses dados. NÃO pergunte novamente nenhum dado que já foi dado antes.
2. Se algum dos 4 dados estiver ausente, pergunte APENAS o dado que falta. NUNCA repetir dados já fornecidos. NUNCA gere o bloco [RESERVA:] com dados faltando.
3. Em particular, se o número de pessoas (total_esperado) ainda não foi informado, PERGUNTE quantas pessoas vêm antes de fechar. NUNCA assumir o limite do dia como número de pessoas.
4. Dados fornecidos por atendente humano ou em RESUMO DA CONVERSA são válidos e NÃO devem ser reperguntados.
5. Se o histórico não tiver contexto de reserva (cliente está confirmando outra coisa), responder normalmente.[/SISTEMA]\n`;
  }


  // se histórico vazio mas cliente já tem reserva, evita tratar como novo atendimento
  if (history.length <= 1 && await redisGet(`reserva_confirmada:${userId}`)) {
    systemPrompt += `\n[SISTEMA — NÃO REPRODUZIR]Este cliente já possui uma reserva confirmada anteriormente. Atenda normalmente — NÃO peça nome, telefone ou dados de reserva novamente. NÃO inicie novo fluxo de reserva. Se o cliente quiser alterar algo, apenas confirme o que ele quer mudar e anote na conversa. NUNCA reproduza este bloco na resposta.[/SISTEMA]\n`;
  }

  // se histórico vazio e existe última resposta do bot, injeta como contexto mínimo
  if (history.length <= 1 && ultimaRespostaBot) {
    systemPrompt += `\n[SISTEMA — NÃO REPRODUZIR]CONTEXTO DA ÚLTIMA INTERAÇÃO COM ESTE CLIENTE: a última mensagem enviada pelo bot foi: "${ultimaRespostaBot}". Use isso para dar continuidade natural à conversa, sem tratar como primeiro contato. NUNCA reproduza este bloco na resposta.[/SISTEMA]\n`;
  }

  // injeta resumo da conversa se existir (gerado quando atendente interveio)
  const resumoConversa = await redisGet(`resumo_conversa:${userId}`);
  if (resumoConversa) {
    systemPrompt += `\n[SISTEMA — NÃO REPRODUZIR]RESUMO DO QUE FOI COMBINADO COM ESTE CLIENTE (uso interno — NÃO reproduzir):\n${resumoConversa}\nATENÇÃO: respeite o que foi combinado acima. Se o atendente prometeu algo, isso vale. NUNCA reproduza este bloco na resposta ao cliente.[/SISTEMA]\n`;
  }

  // debug: mostra exatamente o que está sendo injetado no contexto de disponibilidade
  console.log(`Disponibilidade injetada no contexto para ${userId}:`, JSON.stringify({
    dataPrincipal,
    dataISOConsulta,
    disponibilidadeInfo: disponibilidadeInfo || null,
    ajusteDia: ajusteDia || null,
    briefing: regrasDiaConsulta?.briefing || null,
    programacao: programacaoConsulta ? { linhas: programacaoConsulta.linhas, especial: programacaoConsulta.especial } : null
  }));

  // retry na chamada ao Claude (3 tentativas com 10s de intervalo)
  let claudeData;
  for (let tentativa = 1; tentativa <= 3; tentativa++) {
    try {
      const claudeRes = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": CLAUDE_API_KEY,
          "anthropic-version": "2023-06-01"
        },
        body: JSON.stringify({
          model: "claude-sonnet-4-6",
          max_tokens: 1024,
          system: systemPrompt,
          messages: history
        })
      });

   claudeData = await claudeRes.json();
      if (claudeData.error) {
        console.error(`Erro da API Claude (tentativa ${tentativa}):`, claudeData.error);
        if (tentativa === 3) {
          await notifyOwner(
            `⚠️ Erro na API do Claude!\nCliente ID: ${userId}\nErro: ${claudeData.error.type} — ${claudeData.error.message}\nVerifique os créditos em console.anthropic.com`
          );
          return;
        }
        await sleep(10000);
        continue;
      }
      break; // sucesso
    } catch (err) {
      console.error(`Exceção ao chamar a API Claude (tentativa ${tentativa}):`, err);
      if (tentativa === 3) {
        await notifyOwner(`⚠️ Erro ao chamar a API Claude.\nCliente ID: ${userId}\nErro: ${err.message || err}`);
        return;
      }
      await sleep(10000);
    }
  }
  let reply = claudeData.content?.[0]?.text;

  if (!reply) {
    console.error("Resposta vazia do Claude");
    await notifyOwner(`⚠️ Resposta vazia do Claude para cliente ${userId}. Verifique os créditos.`);
    return;
  }

  // Escalação embutida na resposta
  const escalarMatch = reply.match(/\[ESCALAR:\s*motivo=(.*?)\]/i);
  if (escalarMatch) {
    const motivoEscalada = escalarMatch[1]?.trim() || "Sem motivo informado";
    const usernameEscalado = await redisGet(`ig_username:${userId}`);
    await notifyOwner(`⚠️ Escalonar conversa com ${userId}${usernameEscalado ? ` (@${usernameEscalado})` : ""}\nMotivo: ${motivoEscalada}\nUse: /reativar ${userId}`);
    await marcarConversaEscalada(userId, motivoEscalada);
    registrarInteracao("escalada", { senderId: userId, motivo: motivoEscalada }).catch(() => {});
    await clearPendingMessages(userId);
    await setDebounceToken(userId, `cancelled_${Date.now()}`);
    await cancelarFollowUp(userId);
    console.log(`Conversa ${userId} marcada como escalada. Motivo: ${motivoEscalada}. Reply original: ${reply.substring(0, 400)}`);
    reply = reply.replace(/\[ESCALAR:\s*motivo=.*?\]/i, "").trim();
  }

  console.log("Resposta Claude:", reply);

  // O processamento de [RESERVA:] e [ESCALAR:] ocorre INDEPENDENTE de cancelamento de token —
  // a gravação no Notion precisa ser garantida mesmo se uma nova mensagem chegar antes do envio.
  history.push({ role: "assistant", content: reply });
  await saveHistory(userId, history);

  const reservation = extractReservation(reply);

  // guard: se bot disse "combinado/confirmada/anotado" mas NÃO emitiu [RESERVA:], falseou confirmação
  if (!reservation) {
    const replyBaixo = String(reply || "").toLowerCase();
    // padrões específicos — "combinado" sozinho é muito benigno, exige contexto de encerramento
    const padroesConfirmacaoFalsa = [
      /\bcombinad[oa][!.]*\s+(te\s+)?(esperam?|aguardam?|vemos)\b/i,
      /\bcombinad[oa][!.]*\s+a\s+gente\s+(te\s+)?(espera|aguarda|v[êe])\b/i,
      /\breserva\s+(confirmada|feita|anotada|garantida|registrada)\b/i,
      /\btudo\s+certo\s+com\s+(a\s+)?(sua\s+)?reserva\b/i,
      /\bperfeito[!,.\s]+(sua|a)\s+reserva\s+(est[áa]|foi|t[áa])\b/i,
      /\best[áa]\s+reservad[oa](?!\s+(aqui|at[ée]))/i, // "está reservada" mas não "está reservada até as 15h" (que é da msg exata)
      /\bfeito!?\s+(sua\s+)?reserva\s+(est[áa]|foi)\b/i,
      /\bent[ãa]o\s+t[áa]\s+(reservad|marcad)/i,
      /\breserva\s+t[áa]\s+(garantida|confirmada|feita)/i
    ];
    let padraoConfFalsa = null;
    for (const r of padroesConfirmacaoFalsa) {
      if (r.test(replyBaixo)) { padraoConfFalsa = r.toString(); break; }
    }
    if (padraoConfFalsa) {
      console.error(`Bot falseou confirmação para ${userId}. Padrão: ${padraoConfFalsa}. Trecho: "${String(reply).substring(0, 200)}"`);
      registrarInteracao("bot_inventou", { senderId: userId, motivo: `bot disse variante de 'reserva feita' sem gerar [RESERVA:] (padrão ${padraoConfFalsa})`, extras: { trecho: String(reply).substring(0, 300) } }).catch(() => {});
      await escalarConversa(userId, "Bot falseou confirmação de reserva sem gerar [RESERVA:]");
      return;
    }

    // guard: bot NUNCA pode dizer "vou verificar disponibilidade" — já foi consultada
    // (padrões específicos, com contexto de disponibilidade — evita falso positivo em
    //  frases legítimas como "deixa eu ver se entendi")
    const padroesVerificar = [
      /\bdeixa\s+eu\s+(verificar|checar|conferir)\s+(a\s+)?(disponibilidade|dispon|reserva|data|dia|hor[áa]rio)/i,
      /\bvou\s+(verificar|checar|conferir)\s+(a\s+)?(disponibilidade|dispon|reserva|data|dia|hor[áa]rio|se\s+tem)/i,
      /\bverifico\s+(a\s+)?(disponibilidade|dispon)/i,
      /\bem\s+breve\s+(retorn|respond)/i,
      /\baguarda?\s+(s[óo]|um)\s+(um\s+)?(momento|momentinho|minutinho|instante|segundo)\b/i,
      /\bj[áa]\s+(te|lhe)\s+respond[oe]\b/i
    ];
    let padraoDisparou = null;
    for (const r of padroesVerificar) {
      if (r.test(replyBaixo)) { padraoDisparou = r.toString(); break; }
    }
    if (padraoDisparou) {
      console.error(`Bot falou 'deixa eu verificar' para ${userId} — interceptando. Padrão: ${padraoDisparou}. Trecho: "${String(reply).substring(0, 200)}"`);
      registrarInteracao("bot_inventou", { senderId: userId, motivo: `bot disse variante de 'deixa eu verificar' (padrão ${padraoDisparou})`, extras: { trecho: String(reply).substring(0, 300) } }).catch(() => {});
      await escalarConversa(userId, "Bot disse 'deixa eu verificar' em vez de responder direto");
      return;
    }
  }

  if (reservation) {
  const dispFinal = await verificarDisponibilidade(reservation.data);

  if (!dispFinal.disponivel) {
    const msgEsgotado =
      "Poxa, enquanto a gente confirmava os dados, as reservas para esse dia esgotaram 😕\n" +
      "Mas a casa funciona por ordem de chegada também, então vocês ainda podem vir curtir com a gente.";

    await notifyOwner(
      `⚠️ Reserva bloqueada por falta de disponibilidade\n` +
      `Cliente: ${userId}\n` +
      `Data: ${reservation.data}\n` +
      `Nome: ${reservation.aniversariante}\n` +
      `Lugares: ${reservation.lugares} | Total: ${reservation.total_esperado}`
    );

    await redisSet(`echo_bot:${userId}`, "1", 180);
    await sendInstagramMessage(userId, msgEsgotado);
    await salvarUltimaRespostaBot(userId, msgEsgotado);

    await clearPendingMessages(userId);
    await redisDel(`aguardando_contato:${userId}`);
    await redisDel(`contato_detectado:${userId}`);
    await cancelarFollowUp(userId);

    return;
  }

  if (dispFinal.tipo === "descoberto") {
    // Confia no Claude: se ele emitiu [RESERVA:], é porque já enviou a msg exata
    // descoberta antes (prompt obriga) e o cliente confirmou. Não re-perguntar.
    // Apenas anotar na observação para registro interno.
    const obs = (reservation.observacao || "").toLowerCase();
    const jaMencionaExterna = obs.includes("externa") || obs.includes("descoberta");
    if (!jaMencionaExterna) {
      reservation.observacao = reservation.observacao
        ? `${reservation.observacao} | Área externa (descoberta)`
        : "Área externa (descoberta)";
    }
  }

  // verifica disponibilidade do local solicitado (Fundos/Corredor/Frente)
  if (reservation.local && reservation.local.trim() && reservation.local !== "Sem preferência") {
    const localSolicitado = reservation.local;
    const dispLocal = await verificarDisponibilidadeLocal(reservation.data, localSolicitado);
    if (!dispLocal.disponivel) {
      console.log(`Local ${localSolicitado} esgotado para ${reservation.data} — alterando para Sem preferência`);
      reservation.local = "Sem preferência";
      reservation.observacao = reservation.observacao
        ? `${reservation.observacao} | Cliente pediu ${localSolicitado} (esgotado)`
        : `Cliente pediu ${localSolicitado} (esgotado)`;

      const msgLocalIndisponivel =
        `Conseguimos confirmar a reserva, mas não foi possível garantir o local ${localSolicitado} que você pediu — ele já está com a lotação fechada pra essa data 🥲 Vamos fazer o possível pra te acomodar bem no dia 😊`;

      await redisSet(`echo_bot:${userId}`, "1", 180);
      await sendInstagramMessage(userId, msgLocalIndisponivel);
      await salvarUltimaRespostaBot(userId, msgLocalIndisponivel);
    }
  }

  // se o cliente já tem reserva confirmada, NÃO cria nova entrada no Notion — apenas atualiza o local
  const jaConfirmadaAntes = await redisGet(`reserva_confirmada:${userId}`);
  if (jaConfirmadaAntes) {
    console.log(`Reserva já confirmada para ${userId} — ignorando segundo bloco [RESERVA:]`);
    if (reservation.local && reservation.local.trim() && reservation.local !== "Sem preferência") {
      const ok = await atualizarLocalReservaNoNotion(userId, reservation.local);
      if (!ok) console.log(`Não foi possível atualizar local da reserva existente para ${userId}`);
    }
    await clearPendingMessages(userId);
    await redisDel(`aguardando_contato:${userId}`);
    await redisDel(`contato_detectado:${userId}`);
    await cancelarFollowUp(userId);
  } else {
  // guard: não gravar reserva sem data válida (evita reserva sem data ou com placeholder)
  const dataStr = String(reservation.data || "").trim();
  const partesData = dataStr.split("/");
  const dataValida =
    dataStr &&
    partesData.length === 3 &&
    partesData.every(p => /^\d+$/.test(p)) &&
    !/[A-Za-z]/.test(dataStr); // rejeita DD/MM/AAAA literal
  if (!dataValida) {
    console.error(`Reserva bloqueada por data ausente/inválida para ${userId}:`, reservation.data);
    const usernameBlock = await redisGet(`ig_username:${userId}`);
    await notifyOwner(
      `⚠️ Reserva BLOQUEADA — data ausente ou inválida!\n` +
      `👤 Cliente: ${userId}${usernameBlock ? ` (@${usernameBlock})` : ""}\n` +
      `📋 Aniversariante: ${reservation.aniversariante || "—"}\n` +
      `📅 Data recebida: ${reservation.data || "(vazia)"}\n` +
      `👥 Pessoas: ${reservation.total_esperado || "—"}\n` +
      `📞 Contato: ${reservation.contato || "—"}\n\n` +
      `Bot tentou fechar sem data válida. Conversa escalada.`
    );
    registrarInteracao("data_invalida", { senderId: userId, motivo: "data ausente ou mal formada no [RESERVA:]", dadosReserva: reservation }).catch(() => {});
    await escalarConversa(userId, "Bot tentou gravar reserva sem data válida");
    return;
  }

  // guard: não gravar reserva sem número de pessoas (evita reserva com total_esperado=0)
  const totalPessoas = parseInt(reservation.total_esperado);
  if (!totalPessoas || isNaN(totalPessoas) || totalPessoas <= 0) {
    console.error(`Reserva bloqueada por total_esperado inválido para ${userId}:`, reservation.total_esperado);
    const usernameBlock = await redisGet(`ig_username:${userId}`);
    await notifyOwner(
      `⚠️ Reserva BLOQUEADA — total de pessoas não informado!\n` +
      `👤 Cliente: ${userId}${usernameBlock ? ` (@${usernameBlock})` : ""}\n` +
      `📋 Aniversariante: ${reservation.aniversariante || "—"}\n` +
      `📅 Data: ${reservation.data || "—"}\n` +
      `📞 Contato: ${reservation.contato || "—"}\n\n` +
      `Bot tentou fechar sem perguntar quantas pessoas. Conversa escalada.`
    );
    registrarInteracao("data_invalida", { senderId: userId, motivo: "total_esperado ausente ou 0", dadosReserva: reservation }).catch(() => {});
    await escalarConversa(userId, "Bot tentou gravar reserva sem número de pessoas");
    return;
  }

  let salvou = false;
  try {
    salvou = await salvarReservaNaNotion(reservation, userId);
  } catch (err) {
    console.error(`Falha ao gravar reserva de ${userId}:`, err);
    await notifyOwner(
      `⚠️ Reserva NÃO gravada no Notion!\n` +
      `👤 Cliente: ${userId}\n` +
      `📋 Aniversariante: ${reservation.aniversariante || "—"}\n` +
      `📅 Data: ${reservation.data || "—"}${reservation.dia ? ` (${reservation.dia})` : ""}\n` +
      `👥 Pessoas: ${reservation.total_esperado || "—"}\n` +
      `📞 Contato: ${reservation.contato || "—"}\n` +
      `📍 Local: ${reservation.local || "—"}\n\n` +
      `Grave manualmente ou use /reservar @username`
    );
  }

  if (salvou) {
    await redisSet(`reserva_confirmada:${userId}`, "1", 86400 * 30);
    if (reservation.data) await redisSet(`reserva_data:${userId}`, reservation.data, 86400 * 30);
    await clearPendingMessages(userId);
    await redisDel(`aguardando_contato:${userId}`);
    await redisDel(`contato_detectado:${userId}`);
    await cancelarFollowUp(userId);
    console.log(`Reserva concluída e estados limpos para ${userId}`);
    // CRM: atualiza reserva do cliente
    (async () => {
      try {
        const username = await redisGet(`ig_username:${userId}`);
        await criarOuAtualizarCliente(userId, {
          nome: reservation.aniversariante,
          telefone: reservation.contato,
          username: username || "",
          atualizarReserva: true
        });
      } catch (e) { console.error("Erro CRM reserva:", e); }
    })();
  } else {
    console.log(`⚠️ Falha ao salvar reserva para ${userId} — owner notificado`);
  }
  }
}

  const escalation = extractEscalation(reply);

if (escalation) {
  await notifyOwner(
    `⚠️ Escalonar conversa com ${userId}\nMotivo: ${escalation.motivo || "Sem motivo"}`
  );

  await marcarConversaEscalada(userId, escalation.motivo || "");
  registrarInteracao("escalada", { senderId: userId, motivo: escalation.motivo || "sem motivo" }).catch(() => {});
  await clearPendingMessages(userId);
  await setDebounceToken(userId, `cancelled_${Date.now()}`);
  await cancelarFollowUp(userId);

  console.log(`Conversa ${userId} marcada como escalada.`);

  return; // 🔥 NÃO RESPONDE AO CLIENTE
}

  // detecta se Claude vazou instruções internas na resposta (antes de filtrar)
  const vazou = /\[SISTEMA[^\]]*\]|\[\/SISTEMA\]|<instrucao_interna>|\[CONSULTAR_DISPONIBILIDADE\]/i.test(reply);
  if (vazou) {
    registrarInteracao("bot_inventou", { senderId: userId, motivo: "vazou marcador interno na resposta", extras: { trecho: String(reply).substring(0, 300) } }).catch(() => {});
  }

  let cleanReply = reply
    .replace(/\[(?:CONSULTAR|RESERVA|ESCALAR|BRIEFING)[^\]]*\]/gs, "")
    // remove marcadores internos que delimitam a mensagem exata no system prompt
    // (o Claude não deve copiá-los, mas se escorregar, strip aqui garante)
    .replace(/<<<\s*MSG_EXATA\s*/g, "")
    .replace(/\s*MSG_EXATA\s*>>>/g, "")
    .replace(/={3,}\s*INICIO\s*={3,}/g, "")
    .replace(/={3,}\s*FIM\s*={3,}/g, "")
    .replace(/\[SISTEMA[^\]]*\]/g, "")
    .replace(/\[\/SISTEMA\]/g, "")
    .trim();

  // Pós-correção: Claude às vezes erra o dia da semana no modelo de confirmação
  // ("Data: 29/12/2026 | Dia: Sábado" quando 29/12/2026 é terça). Se o texto
  // da resposta contém ambos "Data: DD/MM/AAAA" e "Dia: X", recalcular o dia
  // a partir da data e substituir.
  try {
    const matchData = cleanReply.match(/Data:\s*(\d{1,2}\/\d{1,2}\/\d{2,4})/i);
    const matchDia = cleanReply.match(/Dia:\s*([A-Za-zÀ-ÿ-]+)/i);
    if (matchData && matchDia) {
      let dataRef = matchData[1];
      const parts = dataRef.split("/");
      if (parts[2] && parts[2].length === 2) parts[2] = "20" + parts[2];
      dataRef = `${parts[0].padStart(2,"0")}/${parts[1].padStart(2,"0")}/${parts[2]}`;
      const diaReal = getDiaSemana(dataRef);
      if (diaReal) {
        const diaCap = diaReal.charAt(0).toUpperCase() + diaReal.slice(1);
        const diaDito = matchDia[1].toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
        const diaRealNorm = diaReal.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "");
        if (!diaDito.includes(diaRealNorm) && !diaRealNorm.includes(diaDito)) {
          console.warn(`Bot errou dia da semana para ${dataRef}: disse "${matchDia[1]}" mas é "${diaReal}". Corrigindo.`);
          cleanReply = cleanReply.replace(/Dia:\s*[A-Za-zÀ-ÿ-]+/i, `Dia: ${diaCap}`);
        }
      }
    }
  } catch (err) {
    console.error("Erro na pos-correcao de dia da semana:", err);
  }

  if (await shouldSkipDuplicateReply(userId, cleanReply)) {
    console.log(`Resposta duplicada ignorada para ${userId}`);
    return;
  }

  // Detecta chain-of-thought vazando na resposta (ex: "o cliente quer...",
  // "preciso seguir o fluxo", "disponibilidade não foi injetada", etc.).
  // Se detectar, NÃO envia a mensagem — escala silenciosamente pra humano.
  const padroesReasoning = [
    /\bo\s+cliente\s+(quer|mencionou|informou|perguntou|pediu)\b/i,
    /\ba\s+(ultima|última)\s+mensagem\s+do\s+bot\b/i,
    /\bdisponibilidade\s+n[ãa]o\s+foi\s+injetada\b/i,
    /\bn[ãa]o\s+tenho\s+o\s+bloco\b/i,
    /\bpreciso\s+seguir\s+o\s+fluxo\b/i,
    /\blimite\s+do\s+(s[áa]bado|sexta|domingo|dia)\s*=/i,
    /\best[áa]\s+dentro\s+do\s+hor[áa]rio\s+limite,?\s+ent[ãa]o\s+tudo\s+bem\b/i,
    /\baguarda\s+[—-]\s+o\s+cliente\b/i,
    /\bo\s+fluxo\s+de\s+(s[áa]bado|sexta|domingo)\s+exige\b/i,
    /\binjet[ae]d[oa]\s+pelo\s+sistema\b/i,
    /\bfluxo\s+padr[ãa]o\s+de\s+(s[áa]bado|sexta|domingo)\s+informando\b/i
  ];
  const padraoReasoning = padroesReasoning.find(r => r.test(cleanReply));
  if (padraoReasoning) {
    console.error(`Bot vazou raciocínio interno para ${userId}. Padrão: ${padraoReasoning.toString()}. Trecho: "${String(cleanReply).substring(0, 300)}"`);
    registrarInteracao("bot_inventou", { senderId: userId, motivo: `chain-of-thought vazou na resposta (padrão ${padraoReasoning.toString()})`, extras: { trecho: String(cleanReply).substring(0, 500) } }).catch(() => {});
    await escalarConversa(userId, "Bot vazou raciocínio interno na resposta");
    return;
  }

  const replyLower = cleanReply.toLowerCase();
  const pedindoDadosReserva =
    (replyLower.includes("telefone") || replyLower.includes("contato")) &&
    (
      replyLower.includes("previsão total") || replyLower.includes("previsao total") ||
      replyLower.includes("total de pessoas") || replyLower.includes("quantas pessoas") ||
      replyLower.includes("previsão de pessoas") || replyLower.includes("previsao de pessoas")
    );

  if (pedindoDadosReserva) {
    await redisSet(`aguardando_contato:${userId}`, "1", 600);
    console.log(`Bot está aguardando telefone/previsão de pessoas de ${userId}`);
  }

  // Gating de envio: reserva já foi gravada acima; só bloqueia a resposta ao cliente.
  const pausedFinal = await isPaused(userId);
  if (pausedFinal) {
    console.log(`Conversa com ${userId} pausada após Claude — cancelando envio (reserva já tratada acima)`);
    return;
  }
  const finalToken = await getDebounceToken(userId);
  if (finalToken !== myToken) {
    console.log(`Token cancelado para ${userId} durante chamada ao Claude — cancelando envio (reserva já tratada acima)`);
    return;
  }

  await markLastReply(userId, cleanReply);
  await redisSet(`echo_bot:${userId}`, "1", 180);
  // se a resposta é uma das mensagens exatas (sábado/sexta/domingo), marca para não reenviar nas próximas trocas
  if (cleanReply.includes("Será um prazer recebê-los aqui")) {
    await redisSet(`msg_exata_enviada:${userId}`, "1", 3600);
    // guarda a data que disparou a mensagem exata para usar como fallback em follow-ups
    if (dataPrincipal) {
      await redisSet(`msg_exata_data:${userId}`, dataPrincipal, 3600);
    }
  }
  const replyParaLog = cleanReply.replace(/\n+/g, " | ").substring(0, 800);
  console.log(`Bot responde para ${userId} (${cleanReply.length} chars): ${replyParaLog}${cleanReply.length > 800 ? "..." : ""}`);
  await sendInstagramMessage(userId, cleanReply);
  await salvarUltimaRespostaBot(userId, cleanReply);

  const isConfirmacao = !!reservation;
  const isEscalacao = !!escalation;

  const jaTemReservaFinal = !!(await redisGet(`reserva_confirmada:${userId}`));
  if (!isConfirmacao && !isEscalacao && !jaTemReservaFinal && respostaContemInfoReserva(cleanReply)) {
    await agendarFollowUp(userId);
    console.log(`Follow-up agendado para ${userId} em 6h`);
  }
}

// ─── Rotas Express ────────────────────────────────────────────────────────────

// Endpoint público: programação da próxima semana (consumida pelo site ocandia.com.br)
// Cache in-memory de 10min pra reduzir carga no Notion
const _progCache = { data: null, exp: 0 };
const PROG_CACHE_TTL_MS = 10 * 60 * 1000;
const PROG_ALLOWED_ORIGINS = [
  "https://ocandia.com.br",
  "https://www.ocandia.com.br",
  "https://candia-site.vercel.app"
];

app.get("/api/programacao-semana", async (req, res) => {
  // CORS — libera pros domínios conhecidos + preview urls do vercel
  const origin = req.headers.origin || "";
  const allowed = PROG_ALLOWED_ORIGINS.includes(origin) || /\.vercel\.app$/.test(origin);
  if (allowed) res.set("Access-Control-Allow-Origin", origin);
  res.set("Access-Control-Allow-Methods", "GET");
  res.set("Cache-Control", "public, max-age=300"); // CDN/browser cache 5min

  try {
    const agora = Date.now();
    if (_progCache.data && agora < _progCache.exp) {
      return res.json({ ...( _progCache.data), cached: true });
    }

    const hoje = getDataBrasilia();
    const diasOut = [];
    for (let i = 0; i < 7; i++) {
      const d = new Date(hoje.getTime());
      d.setDate(hoje.getDate() + i);
      const iso = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")}`;
      const dataBR = `${String(d.getDate()).padStart(2,"0")}/${String(d.getMonth()+1).padStart(2,"0")}/${d.getFullYear()}`;
      const diaSemanaLabel = getDiaSemana(dataBR);
      let eventos = [];
      try {
        const prog = await buscarProgramacaoPorData(iso);
        if (prog) {
          if (Array.isArray(prog.eventos)) {
            // Novo formato: usa objetos estruturados com nome + instagram separados
            eventos = prog.eventos.map(ev => ({
              horario: (ev.horario || "").substring(0, 5),
              nome: ev.nome || "",
              instagram: ev.instagram || "",
              quem: ev.instagram || ev.nome || "",
              estilo: ev.estilo || ""
            })).sort((a, b) => (a.horario || "").localeCompare(b.horario || ""));
          } else if (prog.linhas) {
            // Fallback: formato antigo (string "linhas")
            eventos = prog.linhas.split("\n").map(linha => {
              const clean = linha.replace(/^- /, "").trim();
              const partes = clean.split(" — ");
              const horario = partes[0] ? partes[0].substring(0, 5) : "";
              const quem = partes[1] || "";
              const estilo = partes[2] || "";
              return { horario, nome: "", instagram: "", quem, estilo };
            }).sort((a, b) => a.horario.localeCompare(b.horario));
          }
        }
      } catch (err) {
        console.error(`Erro ao buscar programação do dia ${iso} no endpoint:`, err);
      }
      diasOut.push({ iso, dataBR, diaSemana: diaSemanaLabel, eventos });
    }

    const payload = {
      geradoEm: new Date().toISOString(),
      dias: diasOut
    };
    _progCache.data = payload;
    _progCache.exp = agora + PROG_CACHE_TTL_MS;
    return res.json(payload);
  } catch (err) {
    console.error("Erro no endpoint /api/programacao-semana:", err);
    return res.status(500).json({ error: "interno" });
  }
});

// Preflight CORS
app.options("/api/programacao-semana", (req, res) => {
  const origin = req.headers.origin || "";
  const allowed = PROG_ALLOWED_ORIGINS.includes(origin) || /\.vercel\.app$/.test(origin);
  if (allowed) res.set("Access-Control-Allow-Origin", origin);
  res.set("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type");
  res.status(204).end();
});

// Endpoint público: toda a programação de hoje em diante (até ~90 dias)
// Usado pela página /programacao do site
const _progCompletaCache = { data: null, exp: 0 };
async function buscarProgramacaoFutura() {
  try {
    const hoje = getDataBrasilia();
    const hojeISO = `${hoje.getFullYear()}-${String(hoje.getMonth()+1).padStart(2,"0")}-${String(hoje.getDate()).padStart(2,"0")}`;
    const resultados = [];
    let hasMore = true;
    let cursor = undefined;
    while (hasMore) {
      const body = {
        filter: { property: "Data", date: { on_or_after: hojeISO } },
        sorts: [{ property: "Data", direction: "ascending" }],
        page_size: 100
      };
      if (cursor) body.start_cursor = cursor;
      const res = await fetch(`https://api.notion.com/v1/databases/${NOTION_PROGRAMACAO_DB_ID}/query`, {
        method: "POST",
        headers: {
          "Authorization": `Bearer ${NOTION_TOKEN}`,
          "Content-Type": "application/json",
          "Notion-Version": "2022-06-28"
        },
        body: JSON.stringify(body)
      });
      const data = await res.json();
      if (!data || !Array.isArray(data.results)) break;
      resultados.push(...data.results);
      hasMore = !!data.has_more;
      cursor = data.next_cursor;
      if (resultados.length > 500) break; // salvaguarda
    }
    // mapeia pros campos que o site precisa
    const porDia = {};
    for (const p of resultados) {
      const dataProp = p.properties?.Data?.date?.start;
      if (!dataProp) continue;
      const iso = dataProp.substring(0, 10);
      const artista = p.properties?.Artista?.title?.[0]?.plain_text || "A confirmar";
      const horarioProp = p.properties?.Horario;
      const horario = (
        horarioProp?.select?.name ||
        horarioProp?.rich_text?.[0]?.plain_text ||
        horarioProp?.date?.start ||
        ""
      ).trim();
      const estilo = (p.properties?.Estilo?.rich_text?.[0]?.plain_text || "").trim();
      const igRaw = (p.properties?.Instagram?.rich_text?.[0]?.plain_text || "").trim();
      const instagram = igRaw ? (igRaw.startsWith("@") ? igRaw : `@${igRaw}`) : "";
      if (!porDia[iso]) porDia[iso] = [];
      porDia[iso].push({
        horario: horario ? horario.substring(0, 5) : "",
        quem: instagram || artista,
        estilo
      });
    }
    const dias = Object.keys(porDia).sort().map(iso => {
      const [y, m, d] = iso.split("-");
      return {
        iso,
        dataBR: `${d}/${m}/${y}`,
        diaSemana: getDiaSemana(`${d}/${m}/${y}`),
        eventos: porDia[iso].sort((a, b) => a.horario.localeCompare(b.horario))
      };
    });
    return { geradoEm: new Date().toISOString(), dias };
  } catch (err) {
    console.error("Erro em buscarProgramacaoFutura:", err);
    return { geradoEm: new Date().toISOString(), dias: [] };
  }
}

app.get("/api/programacao-completa", async (req, res) => {
  const origin = req.headers.origin || "";
  const allowed = PROG_ALLOWED_ORIGINS.includes(origin) || /\.vercel\.app$/.test(origin);
  if (allowed) res.set("Access-Control-Allow-Origin", origin);
  res.set("Access-Control-Allow-Methods", "GET");
  res.set("Cache-Control", "public, max-age=300");

  const agora = Date.now();
  if (_progCompletaCache.data && agora < _progCompletaCache.exp) {
    return res.json({ ..._progCompletaCache.data, cached: true });
  }
  const payload = await buscarProgramacaoFutura();
  _progCompletaCache.data = payload;
  _progCompletaCache.exp = agora + PROG_CACHE_TTL_MS;
  res.json(payload);
});

app.options("/api/programacao-completa", (req, res) => {
  const origin = req.headers.origin || "";
  const allowed = PROG_ALLOWED_ORIGINS.includes(origin) || /\.vercel\.app$/.test(origin);
  if (allowed) res.set("Access-Control-Allow-Origin", origin);
  res.set("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type");
  res.status(204).end();
});

// ─── Endpoint /api/chat — widget "Fale Conosco" do site ocandia.com.br ────
// Rate limit simples por IP: 30 msg / 10 min
const _chatRateLimit = new Map(); // ip -> { count, reset }
function chatSetCors(req, res) {
  const origin = req.headers.origin || "";
  const allowed = PROG_ALLOWED_ORIGINS.includes(origin) || /\.vercel\.app$/.test(origin);
  if (allowed) res.set("Access-Control-Allow-Origin", origin);
}

app.options("/api/chat", (req, res) => {
  chatSetCors(req, res);
  res.set("Access-Control-Allow-Methods", "POST, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type");
  res.status(204).end();
});

// Healthcheck pra o widget do site confirmar que o backend está vivo
app.get("/api/health", (req, res) => {
  chatSetCors(req, res);
  res.set("Cache-Control", "no-store");
  res.json({ ok: true, time: Date.now() });
});
app.options("/api/health", (req, res) => {
  chatSetCors(req, res);
  res.set("Access-Control-Allow-Methods", "GET, OPTIONS");
  res.set("Access-Control-Allow-Headers", "Content-Type");
  res.status(204).end();
});

app.post("/api/chat", async (req, res) => {
  chatSetCors(req, res);
  try {
    const { sessionId, message } = req.body || {};
    if (!sessionId || typeof sessionId !== "string" || sessionId.length < 8 || sessionId.length > 80) {
      return res.status(400).json({ error: "sessionId inválido" });
    }
    if (!message || typeof message !== "string") {
      return res.status(400).json({ error: "mensagem vazia" });
    }
    const msg = message.trim().slice(0, 1200);
    if (!msg) return res.status(400).json({ error: "mensagem vazia" });

    // Rate limit por IP
    const ip = (req.headers["x-forwarded-for"] || req.ip || "unknown").split(",")[0].trim();
    const now = Date.now();
    const bucket = _chatRateLimit.get(ip);
    if (bucket && now < bucket.reset) {
      if (bucket.count >= 30) {
        return res.status(429).json({ error: "muitas mensagens em pouco tempo, tenta de novo daqui a pouco" });
      }
      bucket.count++;
    } else {
      _chatRateLimit.set(ip, { count: 1, reset: now + 10 * 60 * 1000 });
    }

    // Histórico por sessão
    const key = `web_chat:${sessionId}`;
    let history = [];
    try {
      const raw = await redisGet(key);
      if (raw) history = JSON.parse(raw);
    } catch {}
    if (!Array.isArray(history)) history = [];

    history.push({ role: "user", content: msg });
    if (history.length > 40) history.splice(0, history.length - 40);

    // Resolve a data principal:
    // 1. Data explícita na mensagem atual (mais recente ganha)
    // 2. Senão, última data explícita das últimas 3 mensagens do histórico
    let dataPrincipal = null;
    const explicitDatesMsg = extractExplicitDates(msg);
    if (explicitDatesMsg.length > 0) {
      dataPrincipal = explicitDatesMsg[explicitDatesMsg.length - 1];
    } else {
      const ultimasMsgs = history.slice(-4).map(h => h.content || "").join(" ");
      const datasRecentes = extractExplicitDates(ultimasMsgs);
      if (datasRecentes.length > 0) dataPrincipal = datasRecentes[datasRecentes.length - 1];
    }

    // Verifica se a data está no passado
    let dataNoPassado = false;
    if (dataPrincipal) {
      try {
        const [d, m, a] = dataPrincipal.split("/");
        const dtP = new Date(`${a}-${m.padStart(2,"0")}-${d.padStart(2,"0")}T00:00:00-03:00`);
        const hoje = getDataBrasilia();
        dataNoPassado = !isNaN(dtP.getTime()) && dtP < hoje;
      } catch {}
    }

    let disponibilidadeInfo = null;
    try {
      if (dataPrincipal && !dataNoPassado) {
        const disp = await verificarDisponibilidade(dataPrincipal);
        if (disp) {
          if (disp.disponivel === false && disp.tipo === "esgotado") {
            disponibilidadeInfo = `Data ${dataPrincipal} (${disp.diaSemana}) está esgotada.\n`;
          } else if (disp.tipo === "descoberto") {
            disponibilidadeInfo = `Data ${dataPrincipal} (${disp.diaSemana}): disponível — provavelmente área externa.\n`;
          } else if (disp.tipo === "coberto" || disp.tipo === "sem_limite") {
            disponibilidadeInfo = `Data ${dataPrincipal} (${disp.diaSemana}): disponível.\n`;
          }
        }
      }
    } catch {}

    let systemPrompt = getSystemPrompt(disponibilidadeInfo, null);

    // Canal
    systemPrompt += `\n\n[SISTEMA — NÃO REPRODUZIR]CANAL DE ATENDIMENTO: o cliente NÃO está no Instagram Direct — está conversando pelo nosso SITE (ocandia.com.br). Jamais mande ele pro Instagram. Siga TODO o resto do fluxo normal de reserva: peça nome completo, telefone, data, quantidade de pessoas, e gere o bloco [RESERVA:] quando tiver os 4 dados. Se o cliente quiser ver fotos ou vídeos, aí sim pode direcionar pros stories do @ocandiabar.[/SISTEMA]\n`;

    // Data no passado → BLOQUEIA reserva, pede confirmação
    if (dataPrincipal && dataNoPassado) {
      const hojeStr = dateToBR(getDataBrasilia());
      systemPrompt += `\n\n[SISTEMA — NÃO REPRODUZIR]⚠️ DATA NO PASSADO: a data ${dataPrincipal} JÁ PASSOU. Hoje é ${hojeStr}. REGRA OBRIGATÓRIA: NÃO confirmar reserva, NÃO enviar mensagem exata do dia, NÃO gerar [RESERVA:]. Responder: "Essa data (${dataPrincipal}) já passou 😅 Pode me confirmar a data correta da reserva?" e aguardar o cliente responder.[/SISTEMA]\n`;
    }

    // FATO AUTORITATIVO — dia da semana real da data
    if (dataPrincipal && !dataNoPassado) {
      try {
        const diaReal = getDiaSemana(dataPrincipal);
        if (diaReal) {
          const diaCap = diaReal.charAt(0).toUpperCase() + diaReal.slice(1);
          systemPrompt += `\n\n[SISTEMA — NÃO REPRODUZIR]FATO AUTORITATIVO — DIA DA SEMANA DA DATA PRINCIPAL:\nA data ${dataPrincipal} cai numa **${diaReal.toUpperCase()}** (não calcule nem adivinhe — use este valor).\n- No bloco [RESERVA:], o campo "dia=" DEVE ser "${diaReal}".\n- No modelo de confirmação, "Dia:" DEVE ser "${diaCap}".\n- Os limites (horário-limite, lugares garantidos) devem seguir as regras de "${diaReal}".\n[/SISTEMA]\n`;
        }
      } catch {}
    }

    // MSG_EXATA pra sex/sáb/dom
    if (dataPrincipal && !dataNoPassado) {
      try {
        const disp = await verificarDisponibilidade(dataPrincipal);
        const diaMsg = disp?.diaSemana;
        const esgotado = disp?.disponivel === false && disp?.tipo === "esgotado";
        if (MSG_EXATA_CONFIG[diaMsg] && !esgotado) {
          const tipoMsg = disp.tipo === "descoberto" ? "descoberto" : "coberto";
          const msgRenderizada = renderMsgExata(diaMsg, tipoMsg, null);
          if (msgRenderizada) {
            systemPrompt += `\n\n[SISTEMA — NÃO REPRODUZIR]MENSAGEM EXATA DO DIA (${dataPrincipal} — ${diaMsg} — ${tipoMsg}) — se o fluxo pedir a mensagem exata do dia, copie EXATAMENTE o texto entre ===INICIO=== e ===FIM===, palavra por palavra. JAMAIS inclua "===INICIO===" ou "===FIM===" na resposta.\n===INICIO===\n${msgRenderizada}\n===FIM===\n[/SISTEMA]\n`;
          }
        }
      } catch {}
    }

    // Chamada ao Claude
    let reply = "";
    try {
      const resClaude = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": CLAUDE_API_KEY,
          "anthropic-version": "2023-06-01"
        },
        body: JSON.stringify({
          model: "claude-sonnet-4-6",
          max_tokens: 800,
          system: systemPrompt,
          messages: history.map(h => ({ role: h.role, content: h.content }))
        })
      });
      const claudeData = await resClaude.json();
      reply = claudeData?.content?.[0]?.text || "";
    } catch (err) {
      console.error("Erro Claude no /api/chat:", err);
      return res.status(503).json({ error: "serviço temporariamente indisponível" });
    }

    // Processa reserva se Claude emitiu bloco (reserva via site)
    const reservaMatch = reply.match(/\[RESERVA:([^\]]+)\]/);
    let reservaGravada = false;
    if (reservaMatch) {
      try {
        const reserva = extractReservation(reply);
        if (reserva && reserva.data && reserva.aniversariante && reserva.contato && reserva.total_esperado) {
          reserva.observacao = (reserva.observacao || "") + " | Reserva via site ocandia.com.br";
          try { reserva.dia = getDiaSemana(reserva.data).toUpperCase(); } catch {}
          const ok = await salvarReservaNaNotion(reserva, `site_${sessionId}`);
          if (ok) {
            reservaGravada = true;
            const uname = reserva.aniversariante || "cliente";
            await notifyOwner(`✅ Reserva via site: ${uname} | ${reserva.data} | ${reserva.total_esperado} pessoas | ${reserva.contato}`);
          }
        }
      } catch (err) {
        console.error("Erro ao gravar reserva via site:", err);
      }
    }

    // Limpa marcadores internos antes de enviar ao cliente
    const cleanReply = reply
      .replace(/\[(?:CONSULTAR|RESERVA|ESCALAR|BRIEFING)[^\]]*\]/gs, "")
      .replace(/<<<\s*MSG_EXATA\s*/g, "")
      .replace(/\s*MSG_EXATA\s*>>>/g, "")
      .replace(/={3,}\s*INICIO\s*={3,}/g, "")
      .replace(/={3,}\s*FIM\s*={3,}/g, "")
      .replace(/\[SISTEMA[^\]]*\]/g, "")
      .replace(/\[\/SISTEMA\]/g, "")
      .trim();

    history.push({ role: "assistant", content: cleanReply });
    try { await redisSet(key, JSON.stringify(history), 60 * 60 * 24 * 2); } catch {}

    res.json({ reply: cleanReply, reservaGravada });
  } catch (err) {
    console.error("Erro no /api/chat:", err);
    res.status(500).json({
      error: "erro interno",
      // DEBUG temporário — vou tirar depois
      debug: {
        name: err && err.name,
        message: err && err.message && String(err.message).slice(0, 300),
        stack: err && err.stack && String(err.stack).split("\n").slice(0, 4).join(" | ")
      }
    });
  }
});

app.get("/", (req, res) => {
  const mode = req.query["hub.mode"];
  const token = req.query["hub.verify_token"];
  const challenge = req.query["hub.challenge"];
  if (mode === "subscribe" && token === VERIFY_TOKEN) {
    console.log("Webhook verificado!");
    return res.status(200).send(challenge);
  }
  return res.status(403).send("Erro de verificação");
});

app.post("/telegram", async (req, res) => {
  res.sendStatus(200);
  try {
    const message = req.body?.message;
    if (!message) return;
    const chatId = message.chat?.id?.toString();
    const text = message.text || "";
    if (chatId !== TELEGRAM_CHAT_ID) return;

    // verifica se está aguardando resposta do formulário /dia
    const aguardandoDia = await redisGet("telegram:aguardando_dia");
    if (aguardandoDia && !text.startsWith("/")) {
      await redisDel("telegram:aguardando_dia");
      await processarRespostaDia(aguardandoDia, text);
      return;
    }

    // verifica se está aguardando dado faltante da /reservar interativa
    const aguardandoReserva = await redisGet("telegram:aguardando_reserva");
    if (aguardandoReserva && !text.startsWith("/")) {
      await processarRespostaReserva(aguardandoReserva, text);
      return;
    }

    if (text.startsWith("/")) {
      await handleTelegramCommand(text);
    }
  } catch (err) {
    console.error("Erro no webhook Telegram:", err);
  }
});

app.post("/", async (req, res) => {
  res.sendStatus(200);

  try {
    const entry = req.body?.entry?.[0];
    const messaging = entry?.messaging?.[0];

    if (messaging?.read || messaging?.delivery || messaging?.message_edit) return;

  if (messaging?.message?.is_echo) {
  const recipientId = messaging?.recipient?.id;
  const echoDoBot = await redisGet(`echo_bot:${recipientId}`);
  const echoText = messaging?.message?.text;

  if (echoDoBot) {
    await redisDel(`echo_bot:${recipientId}`);
    console.log(`Echo do bot ignorado para ${recipientId}`);
    return;
  }

  if (!echoText || echoText.trim() === "") {
    console.log(`Echo sem texto ignorado para ${recipientId}`);
    return;
  }

  // Deduplicação: ignora echo duplicado do Instagram (mesmo mid)
  const echoMid = messaging?.message?.mid;
  if (echoMid) {
    if (await wasMessageProcessed(echoMid)) {
      console.log(`Echo duplicado ignorado para ${recipientId}: ${echoMid}`);
      return;
    }
    await markMessageProcessed(echoMid);
  }

  // Debounce: ignora intervenções subsequentes do mesmo atendente nos próximos 5s
  const intervencaoRecente = await redisGet(`intervencao:${recipientId}`);
  if (intervencaoRecente) {
    console.log(`Intervenção humana duplicada ignorada para ${recipientId} (debounce 5s)`);
    return;
  }
  await redisSet(`intervencao:${recipientId}`, "1", 5);

  // Intervenção humana real
  console.log(`Intervenção humana REAL detectada para ${recipientId}`);
  const usernameIntervencao = await redisGet(`ig_username:${recipientId}`);

  if (echoText) {
    const hist = await getHistory(recipientId);
    hist.push({ role: "assistant", content: `[atendente] ${echoText}` });
    if (hist.length > 40) hist.splice(0, 2);
    await saveHistory(recipientId, hist);
    console.log(`Mensagem do atendente salva no histórico de ${recipientId}`);
  }

  // registra timestamp da última intervenção humana (TTL 30 dias — serve como
  // marcador persistente de 'esta conversa foi tomada por humano, não reative sem /start')
  await redisSet(`ultima_intervencao:${recipientId}`, Date.now().toString(), 60 * 60 * 24 * 30);

  // busca @ do cliente
  buscarUsernameInstagram(recipientId).catch(() => {});

  await pauseConversation(recipientId);
  await clearPendingMessages(recipientId);
  await marcarIntervencaoHumana(recipientId, echoText);
  await setDebounceToken(recipientId, `cancelled_${Date.now()}`);
  await cancelarFollowUp(recipientId);

  // CRM: marca atendido por humano + gera resumo
  (async () => {
    try {
      const username = await redisGet(`ig_username:${recipientId}`);
      await criarOuAtualizarCliente(recipientId, {
        username: username || "",
        origem: "Orgânico",
        motivo: "Informações",
        observacao: "Primeiro contato atendido manualmente"
      });
      await marcarClienteAtendidoPorHumano(recipientId);
      const histAtual = await getHistory(recipientId);
      if (histAtual.length >= 3) {
        const resumo = await gerarResumoConversa(histAtual);
        if (resumo) {
          await redisSet(`resumo_conversa:${recipientId}`, resumo, 86400 * 30);
          console.log(`Resumo salvo para ${recipientId}: ${resumo}`);
        }
      }
      await salvarHistoricoCompleto(recipientId, `[atendente] ${echoText}`, "assistant");
    } catch (e) { console.error("Erro CRM intervenção:", e); }
  })();

  return;
}

    const senderId = messaging?.sender?.id;
    if (!senderId) return;

    if (await isConversaEscalada(senderId)) {
      console.log(`Conversa com ${senderId} está escalada — ignorando mensagem`);
      const msgEscaladaTexto = messaging?.message?.text;
      if (msgEscaladaTexto) await addToHistory(senderId, "user", msgEscaladaTexto);
      return;
    }

    if (await isGloballyPaused()) {
      const msgTextGlobal = messaging?.message?.text;
      if (msgTextGlobal) {
        await addPendingMessage(senderId, msgTextGlobal);
        console.log(`Bot pausado globalmente — mensagem de ${senderId} adicionada à fila`);
      } else {
        console.log(`Bot pausado globalmente — mensagem não-texto de ${senderId} ignorada`);
      }
      return;
    }

   if (await isPaused(senderId)) {
  {
    console.log(`Conversa com ${senderId} pausada — ignorando (aguarda /start)`);
    const msgPausadaTexto = messaging?.message?.text;
    if (msgPausadaTexto) await addToHistory(senderId, "user", msgPausadaTexto);
    return;
  }
}

    const messageId = messaging?.message?.mid;
    if (messageId) {
      // lock atômico NX: só processa se conseguir setar (evita race condition)
      const lockUrl = `${UPSTASH_URL}/set/${encodeURIComponent("msg_processed:" + messageId)}/1?NX&EX=86400`;
      let lockData;
      try {
        const lockRes = await fetch(lockUrl, {
          method: "POST",
          headers: { Authorization: `Bearer ${UPSTASH_TOKEN}` }
        });
        lockData = await lockRes.json();
      } catch (err) {
        console.error(`Erro ao fazer SET NX para msg_processed:${messageId}:`, err);
        lockData = { error: err.message };
      }
      if (lockData.result !== "OK") {
        console.log(`Mensagem duplicada/falha-NX ignorada (resposta=${JSON.stringify(lockData)}): sender=${senderId} mid=${messageId}`);
        return;
      }
      console.log(`Lock NX ok para sender=${senderId} mid=${messageId} — prosseguindo processamento`);
    }

    // Pré-busca em batch de todas as chaves cacheáveis que vamos ler nos próximos
    // passos. 1 request HTTP em vez de ~6. As chamadas redisGet seguintes pegam do cache.
    await redisMget([
      `ig_username:${senderId}`,
      `reserva_confirmada:${senderId}`,
      `aguardando_contato:${senderId}`,
      `contato_detectado:${senderId}`,
      `ultima_intervencao:${senderId}`,
      `data_contexto:${senderId}`
    ]);

    let message = messaging?.message?.text || "";

    // busca e cacheia o @ do cliente na primeira mensagem (para ter disponível na reserva)
    buscarUsernameInstagram(senderId).catch(() => {});

    // CRM: cria ou atualiza cliente no Notion
    (async () => {
      try {
        const username = await redisGet(`ig_username:${senderId}`);
        const motivo = await detectarMotivoContato(message);
        const isReferral = !!(messaging?.referral || messaging?.message?.referral);
        await criarOuAtualizarCliente(senderId, {
          username: username || "",
          origem: isReferral ? "Anúncio" : "Orgânico",
          motivo
        });
        await salvarHistoricoCompleto(senderId, message, "user");
      } catch (e) { console.error("Erro CRM:", e); }
    })();

    // PONTO 7: só grava contato se reserva ainda não estiver confirmada
    if (message && isOnlyPhoneNumber(message)) {
      if (!(await redisGet(`reserva_confirmada:${senderId}`))) {
        console.log(`Telefone detectado automaticamente de ${senderId}: ${message}`);
        await redisSet(`contato_detectado:${senderId}`, message, 86400);
      }
    }

// atualiza CRM com telefone mesmo fora de contexto de reserva
    if (message && isOnlyPhoneNumber(message)) {
      const usernameCRM = await redisGet(`ig_username:${senderId}`);
      criarOuAtualizarCliente(senderId, {
        telefone: message.replace(/\D/g, ""),
        username: usernameCRM || ""
      }).catch(err => console.error("Erro CRM telefone:", err));
    }
    
  if (await redisGet(`reserva_confirmada:${senderId}`)) {
  console.log(`Cliente ${senderId} já tem reserva — mantendo atendimento normal`);
}

const aguardandoContato = await redisGet(`aguardando_contato:${senderId}`);
const contatoDetectado = await redisGet(`contato_detectado:${senderId}`);

// story mention: ignorar silenciosamente (será repostado pelo dono)
const isStoryMention = messaging?.message?.attachments?.some(a => a.type === "story_mention");
if (isStoryMention) {
  console.log(`Story mention ignorado de ${senderId}`);
  return;
}

// lead vindo de anúncio: responder antes do bloqueio de mídia/card

const hasMedia = !message && (
  messaging?.message?.sticker_id ||
  messaging?.message?.attachments?.some(a => a.type !== "fallback")
);

if (hasMedia && !isOnlyPhoneNumber(message)) {
  if (aguardandoContato || contatoDetectado) {
    console.log(`Mídia/card recebido de ${senderId} com contexto de contato já detectado — ignorando bloqueio de mídia.`);
    return;
  }
  // NÃO escalar mais. Mandar saudação leve e agendar follow-up.
  // Se o cliente responder com texto depois, entra pelo fluxo normal.
  // Se sumir, o follow-up de 6h alerta.
  const referralMidia = messaging?.referral || messaging?.message?.referral;
  // detecta share/reel/template como sinal de resposta a anúncio mesmo sem campo referral explícito
  const anexoTipoAd = messaging?.message?.attachments?.some(a =>
    ["share", "ig_reel", "template", "story_mention"].includes(a.type)
  );
  const chegouDeAnuncio = !!(referralMidia || anexoTipoAd);
  const jaMandouSaudacaoMidia = await redisGet(`saudacao_midia_enviada:${senderId}`);
  if (jaMandouSaudacaoMidia) {
    console.log(`Mídia/card adicional recebido de ${senderId} — saudação já enviada, ignorando este evento`);
    return;
  }
  if (!(await isHorarioComercial())) {
    console.log(`Mídia/card recebido de ${senderId} fora do horário — aguardando texto ou próximo horário`);
    return;
  }
  const saudacao = chegouDeAnuncio
    ? "Oi! Seja bem-vindo ao Candiá 🎉 Como posso te ajudar?"
    : "Oi! Recebi sua mensagem 😊 Pode me contar como posso ajudar? Respondo por aqui mesmo por texto.";
  await redisSet(`echo_bot:${senderId}`, "1", 180);
  await sendInstagramMessage(senderId, saudacao);
  await salvarUltimaRespostaBot(senderId, saudacao);
  // marca que já saudamos este cliente após mídia, evita saudar 2x se vier outra mídia junto
  await redisSet(`saudacao_midia_enviada:${senderId}`, "1", 3600);
  await agendarFollowUp(senderId);
  console.log(`Mídia/card de ${senderId} — saudação enviada${chegouDeAnuncio ? " (anúncio)" : ""}, follow-up agendado`);
  return;
}

    // anúncio (referral): cliente clicou num ad sem enviar texto — responder com saudação
    if (!message) {
      const referral = messaging?.referral || messaging?.message?.referral;
      if (referral && await isHorarioComercial()) {
        console.log(`Referral/anúncio detectado de ${senderId}`);
        const saudacao = "Oi! Seja bem-vindo ao Candiá 🎉 Como posso ajudar?";
        await redisSet(`echo_bot:${senderId}`, "1", 30);
        await sendInstagramMessage(senderId, saudacao);
        await salvarUltimaRespostaBot(senderId, saudacao);
      }
      return;
    }

// gatilho "humano" — escala para atendimento humano
if (message && message.trim().toLowerCase() === "humano") {
  const username = await redisGet(`ig_username:${senderId}`);
  await notifyOwner(`⚠️ Cliente solicitou atendimento humano\nID: ${senderId}\n@${username || "sem_username"}\nUse: /reativar ${senderId}`);
  await marcarConversaEscalada(senderId, "Cliente solicitou atendimento humano");
  registrarInteracao("escalada", { senderId, motivo: "Cliente solicitou atendimento humano" }).catch(() => {});
  await redisSet(`echo_bot:${senderId}`, "1", 30);
  await sendInstagramMessage(senderId, 'Certo! Em breve alguém da equipe vai te atender por aqui 😊');
  return;
}

// só processa cancelamento se cliente já tem reserva confirmada — evita falsos positivos
const temReservaParaCancelar = await redisGet(`reserva_confirmada:${senderId}`);
if (detectCancelamento(message) && temReservaParaCancelar) {
  console.log(`Cancelamento detectado de ${senderId} — escalando silenciosamente sem responder`);
  await escalarConversa(senderId, "Cliente quer cancelar reserva");
  return;
}

// Confraternização / evento / festa de fim de ano / festa da empresa → escalar silenciosamente
// (sem responder nada ao cliente). Palavras-chave corporativas apenas, não dispara em
// "festa de aniversário" sozinho.
if (message) {
  const msgLower = message.toLowerCase();
  // regex evita falsos positivos como "evento tem?" / "eventualmente" / "evento aniversário" sem contexto corporativo
  const padroesEvento = [
    /\bconfraterniza[çc][ãa]o\b/,
    /\bconfr[ãa]\b/,
    /\bfesta\s+de\s+fim\s+de\s+ano\b/,
    /\bfim\s+de\s+ano\b/,
    /\bfesta\s+(da|de|do)\s+(empresa|trabalho|time|equipe|escrit[óo]rio)\b/,
    /\bevento\s+(corporativo|privado|de\s+empresa|particular|empresarial)\b/,
    /\bhappy\s+hour\s+(da|de|do)\s+(empresa|trabalho|time|equipe)\b/,
    /\bhappy\s+hour\s+corporativo\b/,
    /\bevento\b/  // "evento" solto já escala; se vier com contexto de aniversário comum, o Claude não seria chamado de qualquer jeito
  ];
  const padraoEvento = padroesEvento.find(r => r.test(msgLower));
  if (padraoEvento) {
    console.log(`Confraternização/evento detectado de ${senderId} — escalando silenciosamente sem responder. Padrão: ${padraoEvento.toString()}`);
    await escalarConversa(senderId, "Interesse em confraternização/evento");
    registrarInteracao("escalada", { senderId, motivo: "Confraternização/evento (escalada silenciosa)", extras: { padrao: padraoEvento.toString(), trecho: message.substring(0, 200) } }).catch(() => {});
    return;
  }
}

    // mensagens de atraso/chegada: ignorar sempre, você responde pessoalmente
    if (detectAtraso(message)) {
      console.log(`Mensagem de atraso/chegada ignorada de ${senderId}`);
      return;
    }

    await addPendingMessage(senderId, message);
    console.log(`Mensagem de ${senderId} adicionada à fila: ${message}`);

    // Se conversa foi encerrada por humano e pausa expirou: cliente reabre com nova mensagem

    if (!(await isHorarioComercial())) {
      console.log(`Fora do horário comercial — mensagem de ${senderId} aguardará até o próximo horário de atendimento`);
      return;
    }

    const newToken = `${senderId}_${Date.now()}`;
    await setDebounceToken(senderId, newToken);
    processMessages(senderId, newToken);

  } catch (err) {
    console.error("Erro:", err);
  }
});

// ─── Start ────────────────────────────────────────────────────────────────────

app.listen(PORT, async () => {
  console.log(`Servidor rodando na porta ${PORT}`);
  // Diagnóstico do IG_TOKEN (sem vazar o valor — só tamanho e prefixo/sufixo)
  if (!IG_TOKEN) {
    console.error("⚠️ IG_TOKEN NÃO está definido no ambiente!");
  } else {
    const tokenLen = IG_TOKEN.length;
    const prefix = IG_TOKEN.substring(0, 10);
    const suffix = IG_TOKEN.substring(IG_TOKEN.length - 6);
    const temEspaco = /\s/.test(IG_TOKEN);
    const temAspas = /["']/.test(IG_TOKEN);
    console.log(`IG_TOKEN carregado: tamanho=${tokenLen} prefixo="${prefix}..." sufixo="...${suffix}" temEspaco=${temEspaco} temAspas=${temAspas}`);
  }
  agendarLimpezaDiaria();
  agendarRotinasDiarias();
  agendarVerificacaoHorario();
 // notifica apenas uma vez por dia
  const ultimoOnline = await redisGet("bot:ultimo_online");
  const hoje = getTodayISO();
  if (ultimoOnline !== hoje) {
    await redisSet("bot:ultimo_online", hoje, 86400);
    notifyOwner("🟢 Bot Candiá iniciado e online!").catch(() => {});
  }
  // processa mensagens acumuladas durante downtime/restart
  if (await isHorarioComercial()) {
    console.log("Startup dentro do horário — processando fila acumulada");
    processarFilaAcumulada().catch(err => console.error("Erro na fila acumulada no startup:", err));
  }
});
