// Prova a API por uma URL, sem gravar nada no banco (só leituras e pedidos que dão 400/404).
//
//   node scripts/provar.js http://localhost:3000
//       confere se cada chamada devolve o status esperado
//   node scripts/provar.js http://localhost:3000 https://SEU-APP.up.railway.app
//       confere as duas e compara o corpo das respostas, linha a linha
//
// "/status" fica de fora de propósito: a hora muda a cada chamada.

const CASOS = [
  { nome: "health", metodo: "GET", caminho: "/health", status: 200 },
  { nome: "mês com lançamentos", metodo: "GET", caminho: "/transacoes?mes=2026-11", status: 200 },
  { nome: "mês sem lançamentos", metodo: "GET", caminho: "/transacoes?mes=2025-05", status: 200 },
  { nome: "mês 13", metodo: "GET", caminho: "/transacoes?mes=2025-13", status: 400 },
  { nome: "mês 00", metodo: "GET", caminho: "/transacoes?mes=2025-00", status: 400 },
  { nome: "mês sem zero", metodo: "GET", caminho: "/transacoes?mes=2025-5", status: 400 },
  { nome: "mês é texto", metodo: "GET", caminho: "/transacoes?mes=abc", status: 400 },
  { nome: "mês vazio", metodo: "GET", caminho: "/transacoes?mes=", status: 400 },
  { nome: "sem o parâmetro mes", metodo: "GET", caminho: "/transacoes", status: 400 },
  { nome: "mes repetido", metodo: "GET", caminho: "/transacoes?mes=2025-05&mes=2025-06", status: 400 },
  { nome: "rota inexistente", metodo: "GET", caminho: "/nao-existe", status: 404 },
  { nome: "POST sem corpo", metodo: "POST", caminho: "/lancamentos", status: 400 },
  {
    nome: "POST com JSON quebrado",
    metodo: "POST",
    caminho: "/lancamentos",
    corpo: "{quebrado",
    status: 400,
  },
];

async function chamar(base, caso) {
  const resposta = await fetch(base.replace(/\/+$/, "") + caso.caminho, {
    method: caso.metodo,
    headers: caso.corpo ? { "Content-Type": "application/json" } : {},
    body: caso.corpo,
  });
  return { status: resposta.status, corpo: await resposta.text() };
}

(async () => {
  const bases = process.argv.slice(2);
  if (bases.length === 0 || bases.length > 2) {
    console.error("Uso: node scripts/provar.js <url> [<outra-url-para-comparar>]");
    process.exit(2);
  }

  let falhas = 0;
  for (const caso of CASOS) {
    const respostas = [];
    for (const base of bases) {
      try {
        respostas.push(await chamar(base, caso));
      } catch (err) {
        respostas.push({ status: 0, corpo: `sem resposta (${err.cause?.code ?? err.message})` });
      }
    }

    const statusOk = respostas.every((r) => r.status === caso.status);
    const iguais = respostas.length < 2 || respostas[0].corpo === respostas[1].corpo;
    const ok = statusOk && iguais;
    if (!ok) falhas++;

    const resumo = respostas.map((r) => r.status).join(" / ");
    console.log(`${ok ? "OK    " : "FALHOU"} ${caso.nome}  [esperado ${caso.status}, veio ${resumo}]`);
    if (!ok) {
      respostas.forEach((r, i) => console.log(`         ${bases[i]} -> ${r.corpo.slice(0, 300)}`));
    }
  }

  console.log(falhas === 0 ? "\nTudo certo." : `\n${falhas} chamada(s) falharam.`);
  process.exit(falhas === 0 ? 0 : 1);
})();
