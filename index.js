// 0. carregar o .env ANTES de ler qualquer process.env (senão PORT e as chaves vêm vazias)
require("dotenv").config({ quiet: true });

// 1. importar: require("express") traz o Express para o arquivo
const express = require("express");
const { createClient } = require("@supabase/supabase-js");

// 2. conectar no Supabase: as chaves vêm do ambiente, nunca escritas aqui
const { SUPABASE_URL, SUPABASE_KEY } = process.env;
if (!SUPABASE_URL || !SUPABASE_KEY) {
  console.error("Faltam SUPABASE_URL e/ou SUPABASE_KEY. Copie .env.example para .env e preencha.");
  process.exit(1);
}
const supabase = createClient(SUPABASE_URL, SUPABASE_KEY);

// 3. criar o app: express() devolve o objeto que recebe os pedidos
const app = express();
const PORT = process.env.PORT || 3000;

// 4. ligar a leitura de JSON: o app passa a entender o corpo dos pedidos
app.use(express.json());

// 5. declarar as rotas: cada uma é um endereço com uma função
app.get("/health", (req, res) => {
  res.status(200).json({ servico: "financas-claudia", versao: "1.0.0" });
});

// Nome e versão vêm do package.json: uma fonte só, sem digitar "1.0.0" de novo.
const { name: SERVICO, version: VERSAO } = require("./package.json");

app.get("/status", (req, res) => {
  // A hora é calculada a cada chamada, nunca guardada.
  res.status(200).json({ servico: SERVICO, versao: VERSAO, hora: new Date().toISOString() });
});

// Formato único do 400: todos os campos errados de uma vez, sempre nesta ordem.
const CAMPOS = [
  "usuario_id",
  "conta_id",
  "categoria_id",
  "tipo",
  "valor",
  "data_lancamento",
  "descricao",
];

function camposInvalidos(res, campos) {
  return res.status(400).json({ erro: "campos_invalidos", campos });
}

// "AAAA-MM-DD" que existe no calendário ("2026-02-30" não existe).
function dataValida(texto) {
  if (typeof texto !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(texto)) return false;
  const [ano, mes, dia] = texto.split("-").map(Number);
  const d = new Date(Date.UTC(ano, mes - 1, dia));
  return d.getUTCFullYear() === ano && d.getUTCMonth() === mes - 1 && d.getUTCDate() === dia;
}

// Id de linha do banco: número inteiro maior que zero.
function idValido(n) {
  return Number.isInteger(n) && n > 0;
}

// Limite da coluna descricao no banco: varchar(120).
const DESCRICAO_MAX = 120;

app.post("/lancamentos", async (req, res) => {
  const { usuario_id, conta_id, categoria_id, tipo, valor, data_lancamento, descricao } =
    req.body ?? {};

  // Aceita número ou texto numérico ("89.05"); qualquer outro tipo é inválido.
  const numero =
    typeof valor === "number" || typeof valor === "string" ? Number(valor) : NaN;
  const texto = typeof descricao === "string" ? descricao.trim() : "";

  const errados = {
    usuario_id: !idValido(usuario_id),
    conta_id: !idValido(conta_id),
    categoria_id: !idValido(categoria_id),
    tipo: tipo !== "entrada" && tipo !== "saida",
    valor: !Number.isFinite(numero) || numero <= 0,
    data_lancamento: !dataValida(data_lancamento),
    descricao: texto === "" || texto.length > DESCRICAO_MAX,
  };
  const campos = CAMPOS.filter((c) => errados[c]);

  if (campos.length > 0) {
    return camposInvalidos(res, campos);
  }

  try {
    // A API e a tabela usam os mesmos nomes (data_lancamento, lancamento_id).
    // O id é gerado pelo banco: não enviamos, só pedimos de volta.
    const { data: linha, error } = await supabase
      .from("lancamentos")
      .insert({
        usuario_id,
        conta_id,
        categoria_id,
        tipo,
        valor: numero,
        data_lancamento,
        descricao: texto,
      })
      .select("lancamento_id")
      .single();

    if (error) throw error;

    res.status(201).json({ lancamento_id: linha.lancamento_id });
  } catch (err) {
    // O detalhe fica só no log do servidor; quem chamou recebe um erro curto.
    console.error("Falha ao gravar lançamento:", err);
    res.status(500).json({ erro: "erro_ao_gravar_lancamento" });
  }
});

// GET /transacoes?mes=AAAA-MM: lançamentos do mês e totais por tipo.
// A consulta é sempre da Claudia (usuario_id 1 em public.usuarios).
const USUARIO_ID_CONSULTA = 1;
const TAMANHO_PAGINA = 1000; // o Supabase devolve no máximo ~1000 linhas por pedido

// "AAAA-MM" com mês de 01 a 12. Devolve o primeiro dia do mês e o primeiro dia do
// mês seguinte (o fim fica de fora, então funciona em dezembro e em qualquer tipo de data).
// Qualquer outra coisa (outro formato, outro tipo, "2025-13", lista de meses) devolve null.
function intervaloDoMes(texto) {
  const partes = typeof texto === "string" ? /^(\d{4})-(0[1-9]|1[0-2])$/.exec(texto) : null;
  if (!partes || partes[1] === "0000") return null;
  const ano = Number(partes[1]);
  const mes = Number(partes[2]);
  const anoSeguinte = mes === 12 ? ano + 1 : ano;
  const mesSeguinte = mes === 12 ? 1 : mes + 1;
  return {
    inicio: `${partes[1]}-${partes[2]}-01`,
    fim: `${String(anoSeguinte).padStart(4, "0")}-${String(mesSeguinte).padStart(2, "0")}-01`,
  };
}

// Lê todas as páginas, pedindo a próxima a partir do que realmente veio, até uma página
// vazia. Assim nenhum mês é cortado em silêncio, mesmo se o limite do projeto for menor.
async function lancamentosDoMes({ inicio, fim }) {
  const linhas = [];
  for (;;) {
    const { data, error } = await supabase
      .from("lancamentos")
      .select("lancamento_id, conta_id, categoria_id, tipo, valor, data_lancamento, descricao")
      .eq("usuario_id", USUARIO_ID_CONSULTA)
      .gte("data_lancamento", inicio)
      .lt("data_lancamento", fim)
      .order("data_lancamento")
      .order("lancamento_id")
      .range(linhas.length, linhas.length + TAMANHO_PAGINA - 1);
    if (error) throw error;
    if (data.length === 0) return linhas;
    linhas.push(...data);
  }
}

// Soma em centavos (inteiros) para o total não sair 0.30000000000000004.
// Tipo sem lançamento fica 0, nunca ausente.
function totaisPorTipo(linhas) {
  const centavos = { entrada: 0, saida: 0 };
  for (const linha of linhas) {
    if (linha.tipo in centavos) centavos[linha.tipo] += Math.round(Number(linha.valor) * 100);
  }
  return { entrada: centavos.entrada / 100, saida: centavos.saida / 100 };
}

app.get("/transacoes", async (req, res) => {
  const intervalo = intervaloDoMes(req.query.mes);
  if (!intervalo) {
    return camposInvalidos(res, ["mes"]);
  }

  try {
    const lancamentos = await lancamentosDoMes(intervalo);
    res.status(200).json({
      mes: req.query.mes,
      usuario_id: USUARIO_ID_CONSULTA,
      lancamentos,
      totais: totaisPorTipo(lancamentos),
    });
  } catch (err) {
    // O detalhe fica só no log do servidor; quem chamou recebe um erro curto.
    console.error("Falha ao consultar transações:", err);
    res.status(500).json({ erro: "erro_ao_consultar_transacoes" });
  }
});

// Rota que não existe: JSON, como o resto da API (o padrão do Express é HTML).
app.use((req, res) => {
  res.status(404).json({ erro: "rota_nao_encontrada" });
});

// Último handler: nenhum erro sai daqui com detalhe interno.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  // JSON malformado no corpo: nenhum campo pôde ser lido.
  if (err.type === "entity.parse.failed") {
    return camposInvalidos(res, CAMPOS);
  }
  // Outros erros de pedido (corpo grande demais, charset inválido...): culpa de quem chamou.
  if (err.status >= 400 && err.status < 500) {
    return res.status(err.status).json({ erro: "requisicao_invalida" });
  }
  console.error("Erro não tratado:", err);
  res.status(500).json({ erro: "erro_interno" });
});

// 6. subir o servidor: escutar a porta do ambiente, ou 3000 de reserva
app.listen(PORT, () => console.log(`API no ar na porta ${PORT}`));
