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

// POST /webhooks/tally: cada resposta do formulário do Tally vira um lançamento.
//
// O Tally manda "fields" como LISTA de perguntas { key, label, type, value, options? }.
// Duas perguntas do formulário têm label vazio, então cada uma é achada pelo type:
//   INPUT_EMAIL  -> email da pessoa (acha o usuário)
//   DROPDOWN     -> tipo: "Entrada" ou "Saida" (value = lista de ids; o texto está em options)
//   INPUT_NUMBER -> valor (número)
//   INPUT_TEXT   -> descrição
//   INPUT_DATE   -> data (opcional). Sem ela, vale o dia do envio (data.createdAt) em São Paulo.
// Se o formulário ganhar outra pergunta do mesmo type, vale a primeira da lista.
const CAMPOS_TALLY = ["submissionId", "email", "tipo", "valor", "data", "descricao"];

// Formato brasileiro: ponto separa o milhar, vírgula separa os centavos.
// "1.250,80" -> 1250.8. Aceita "R$" na frente e número puro. Zero, negativo, "12.5"
// (ponto que não é milhar) e qualquer outro formato devolvem null.
function valorBrasileiro(entrada) {
  if (typeof entrada === "number") {
    const arredondado = Math.round(entrada * 100) / 100;
    return Number.isFinite(arredondado) && arredondado > 0 ? arredondado : null;
  }
  if (typeof entrada !== "string") return null;
  const texto = entrada.trim().replace(/^R\$\s*/, "");
  if (!/^(\d{1,3}(\.\d{3})+|\d+)(,\d{1,2})?$/.test(texto)) return null;
  const numero = Number(texto.replace(/\./g, "").replace(",", "."));
  return numero > 0 ? numero : null;
}

// "05/05/2025" (dia/mês/ano) -> "2025-05-05". Aceita também "2025-05-05".
// Dia que não existe no calendário ("31/02/2025") devolve null.
function dataBrasileira(entrada) {
  if (typeof entrada !== "string") return null;
  const texto = entrada.trim();
  const br = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(texto);
  const iso = br ? `${br[3]}-${br[2]}-${br[1]}` : texto;
  return dataValida(iso) ? iso : null;
}

// Primeira pergunta da lista com esse type (ou undefined).
function perguntaDoTipo(perguntas, type) {
  return Array.isArray(perguntas) ? perguntas.find((p) => p?.type === type) : undefined;
}

// Lista suspensa: "value" traz o id da opção marcada e o texto dela está em "options".
// "Entrada" -> "entrada"; "Saida" ou "Saída" -> "saida"; qualquer outra coisa -> null.
function tipoDoDropdown(pergunta) {
  const id = Array.isArray(pergunta?.value) ? pergunta.value[0] : undefined;
  const opcao = Array.isArray(pergunta?.options)
    ? pergunta.options.find((o) => o?.id === id)
    : undefined;
  if (typeof opcao?.text !== "string") return null;
  const texto = opcao.text.normalize("NFD").replace(/\p{Diacritic}/gu, "").trim().toLowerCase();
  return texto === "entrada" || texto === "saida" ? texto : null;
}

// Data e hora ISO do Tally (sempre em UTC) -> "AAAA-MM-DD" do dia em São Paulo.
// Às 21h de 01/12 no Brasil o relógio UTC já marca 02/12: sem a conversão o lançamento
// cairia no dia (e, em 31/12, no ano) errado.
function diaEmSaoPaulo(iso) {
  if (typeof iso !== "string") return null;
  const momento = new Date(iso);
  if (Number.isNaN(momento.getTime())) return null;
  return momento.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
}

app.post("/webhooks/tally", async (req, res) => {
  const dados = req.body?.data;
  const perguntas = dados?.fields;

  const submissionId = typeof dados?.submissionId === "string" ? dados.submissionId.trim() : "";
  const respostaEmail = perguntaDoTipo(perguntas, "INPUT_EMAIL")?.value;
  const email = typeof respostaEmail === "string" ? respostaEmail.trim().toLowerCase() : "";
  const tipo = tipoDoDropdown(perguntaDoTipo(perguntas, "DROPDOWN"));
  const valor = valorBrasileiro(perguntaDoTipo(perguntas, "INPUT_NUMBER")?.value);
  const perguntaData = perguntaDoTipo(perguntas, "INPUT_DATE");
  const dataLancamento = perguntaData
    ? dataBrasileira(perguntaData.value)
    : diaEmSaoPaulo(dados?.createdAt);
  const respostaTexto = perguntaDoTipo(perguntas, "INPUT_TEXT")?.value;
  const descricao = typeof respostaTexto === "string" ? respostaTexto.trim() : "";

  const errados = {
    submissionId: submissionId === "" || submissionId.length > 100,
    email: !/^[^\s@]+@[^\s@]+$/.test(email) || email.length > 254,
    tipo: tipo === null,
    valor: valor === null,
    data: dataLancamento === null,
    descricao: descricao === "" || descricao.length > DESCRICAO_MAX,
  };
  const invalidos = CAMPOS_TALLY.filter((c) => errados[c]);
  if (invalidos.length > 0) {
    return camposInvalidos(res, invalidos);
  }

  try {
    // Quem é: o email do formulário identifica a pessoa em public.usuarios.
    const { data: usuario, error: erroUsuario } = await supabase
      .from("usuarios")
      .select("usuario_id")
      .eq("email", email)
      .maybeSingle();
    if (erroUsuario) throw erroUsuario;
    if (!usuario) {
      return res.status(422).json({ erro: "usuario_nao_encontrado" });
    }

    // O formulário não diz conta nem categoria, e o lançamento exige as duas.
    // Regra por enquanto: primeira conta da pessoa e primeira categoria do mesmo tipo
    // (entrada ou saída) escolhido no formulário.
    const [conta, categoria] = await Promise.all([
      supabase
        .from("contas")
        .select("conta_id")
        .eq("usuario_id", usuario.usuario_id)
        .order("conta_id")
        .limit(1)
        .maybeSingle(),
      supabase
        .from("categorias")
        .select("categoria_id")
        .eq("usuario_id", usuario.usuario_id)
        .eq("tipo", tipo)
        .order("categoria_id")
        .limit(1)
        .maybeSingle(),
    ]);
    if (conta.error) throw conta.error;
    if (categoria.error) throw categoria.error;
    if (!conta.data || !categoria.data) {
      return res.status(422).json({ erro: "usuario_sem_conta_ou_categoria" });
    }

    // Sem select antes do insert: o índice único de submissao_tally decide, de forma atômica.
    // ignoreDuplicates vira "ON CONFLICT DO NOTHING": no reenvio nada é gravado e o banco
    // devolve zero linhas, é assim que sabemos que foi duplicado.
    const { data: criadas, error } = await supabase
      .from("lancamentos")
      .upsert(
        {
          usuario_id: usuario.usuario_id,
          conta_id: conta.data.conta_id,
          categoria_id: categoria.data.categoria_id,
          tipo,
          valor,
          data_lancamento: dataLancamento,
          descricao,
          submissao_tally: submissionId,
        },
        { onConflict: "submissao_tally", ignoreDuplicates: true }
      )
      .select("lancamento_id");
    if (error) throw error;

    res.status(201).json({ duplicado: criadas.length === 0 });
  } catch (err) {
    // O detalhe fica só no log do servidor; o Tally recebe um erro curto (e tenta de novo).
    console.error("Falha ao processar webhook do Tally:", err);
    res.status(500).json({ erro: "erro_ao_processar_webhook_tally" });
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
    return camposInvalidos(res, req.path === "/webhooks/tally" ? CAMPOS_TALLY : CAMPOS);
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
