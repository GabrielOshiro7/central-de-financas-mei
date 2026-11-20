// Tetos de tamanho da entrada (seguranca, fase 2). Sem eles, qualquer campo
// de texto ou lista aceitava um corpo de megabytes: da para encher o banco,
// gastar memoria/CPU de validacao e, no caso da senha, forcar custo de bcrypt
// a toa (o bcrypt so usa os 72 primeiros bytes). Sao tetos GENEROSOS: nenhum
// uso legitimo chega perto. Quem precisar de mais que isso muda a constante
// aqui, num lugar so, em vez de espalhar numeros pelos schemas.
export const LIMITS = {
  /** uuid/cuid e clientRequestId: ids gerados pelo sistema. */
  id: 64,
  /** Datas enviadas como texto (ISO ou YYYY-MM-DD). */
  date: 40,
  /** Nome, descricao, cidade, telefone, documento... */
  shortText: 200,
  /** Observacoes e notas livres. */
  longText: 2000,
  /** RFC 5321: um endereco de e-mail tem no maximo 254 caracteres. */
  email: 254,
  /** Nome da pessoa na conta. */
  personName: 100,
  /** Senha: o bcrypt so usa 72 bytes, 128 caracteres ja cobre qualquer frase. */
  password: 128,
  /** Itens de uma venda ou de uma conclusao de atendimento. */
  items: 100,
  /** Parcelas de uma venda a prazo. */
  installments: 120,
  /** Servicos de um agendamento. */
  services: 50,
  /** Opcoes marcadas em listas curtas (ex.: modelos de receita no onboarding). */
  choices: 20,
} as const;

export function maxLengthMessage(limit: number): string {
  return `Use no máximo ${limit} caracteres.`;
}
