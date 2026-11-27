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

// usuario_id é o uuid da pessoa no Supabase Auth (auth.users), não um número.
function uuidValido(texto) {
  return (
    typeof texto === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(texto)
  );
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
    usuario_id: !usuario_id,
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
    // A API fala "data_lancamento" e "lancamento_id"; a tabela chama "data" e "id".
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
    res.status(500).json({ erro: "erro_ao_gravar_lancamento", err });
  }
});

// JSON malformado no corpo: nenhum campo pôde ser lido.
app.use((err, req, res, next) => {
  if (err.type === "entity.parse.failed") {
    return camposInvalidos(res, CAMPOS);
  }
  next(err);
});

// 6. subir o servidor: escutar a porta do ambiente, ou 3000 de reserva
app.listen(PORT, () => console.log(`API no ar na porta ${PORT}`));
