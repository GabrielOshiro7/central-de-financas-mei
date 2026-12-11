import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PRIVACY_POLICY } from "@/content/legal";
import { PRIVACY_CHANGES } from "@/content/legal/changes";
import { PRIVACY_POLICY_VERSION } from "@/content/legal/meta";
import { legalDocumentStrings } from "@/content/legal/types";

// A Política de Privacidade descreve a limpeza de sessões e links vencidos. O texto tem de ser fiel ao
// código: os números saem das constantes (lidas do fonte, para não abrir conexão com o banco num teste
// de unidade) e os dois pontos que disparam a limpeza (login e pedido de recuperação) usam after().
const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");
const constant = (file: string, name: string): number => {
  const match = new RegExp(`${name}\\s*=\\s*([^;]+);`).exec(read(file));
  if (!match) throw new Error(`constante ${name} não achada em ${file}`);
  // Avalia só aritmética simples de literais (ex.: 24 * 60 * 60 * 1000).
  if (!/^[\d\s*+\-/().]+$/.test(match[1].replace(/\/\/.*$/, ""))) throw new Error(`expressão inesperada: ${match[1]}`);
  return Function(`"use strict"; return (${match[1].replace(/\/\/.*$/, "")});`)();
};

describe("Política de Privacidade: remoção de sessões e links vencidos", () => {
  const text = legalDocumentStrings(PRIVACY_POLICY).join("\n");

  it("o marcador antigo foi substituído (nada de [PREENCHER] sobre remoção do banco)", () => {
    expect(text).not.toContain("confirmar se e quando são removidos do banco");
    expect(text).toContain("Remoção do banco de dados");
  });

  it("os números do texto são os do código", () => {
    const inactivity = constant("src/lib/auth/sessionPolicy.ts", "INACTIVITY_TIMEOUT_MINUTES");
    const absolute = constant("src/lib/auth/sessionPolicy.ts", "ABSOLUTE_SESSION_DAYS_DEFAULT");
    const remembered = constant("src/lib/auth/sessionPolicy.ts", "ABSOLUTE_SESSION_DAYS_REMEMBERED");
    const resetMinutes = constant("src/lib/auth/resetToken.ts", "RESET_TOKEN_DURATION_MS") / 60000;
    const graceHours = constant("src/lib/auth/cleanup.ts", "CLEANUP_GRACE_MS") / 3600000;
    const batch = constant("src/lib/auth/cleanup.ts", "CLEANUP_BATCH_SIZE");
    expect([inactivity, absolute, remembered, resetMinutes, graceHours, batch]).toEqual([60, 7, 30, 45, 24, 500]);
    expect(text).toContain(`${inactivity} minutos sem atividade`);
    expect(text).toContain(`limite de ${absolute} dias`);
    expect(text).toContain(`(${remembered} dias se você marcou`);
    expect(text).toContain(`valem ${resetMinutes} minutos`);
    expect(text).toContain(`mais de ${graceHours} horas do vencimento`);
    expect(text).toContain(`lotes de até ${batch} registros`);
  });

  it("diz a verdade sobre a frequência: depois de login e de pedido de recuperação, sem rotina agendada", () => {
    expect(text).toContain("depois de cada login concluído e de cada pedido de recuperação de senha de um e-mail cadastrado");
    expect(text).toContain("Não há rotina agendada");
  });

  it("a limpeza roda de fato: login e recuperação de senha a disparam por after() do Next", () => {
    // Login: after() direto.
    const login = read("src/app/api/auth/login/route.ts");
    expect(login).toContain("after(() => cleanupExpiredAuthDataSafely())");
    expect(login).toMatch(/import \{[^}]*\bafter\b[^}]*\} from "next\/server"/);

    // Recuperacao de senha: todo o trabalho ja roda dentro de runAfterResponse (que usa after());
    // a limpeza e aguardada la dentro, so quando o e-mail tem cadastro (nao se aninha after()).
    const forgot = read("src/app/api/auth/forgot-password/route.ts");
    expect(forgot).toContain("runAfterResponse(");
    expect(forgot).toContain("await cleanupExpiredAuthDataSafely();");
    expect(forgot.indexOf("if (!user) return;")).toBeLessThan(forgot.indexOf("await cleanupExpiredAuthDataSafely();"));
  });

  it("a Política vigente tem resumo e a mudança sobre sessões e links vencidos tem o seu (entrada histórica 0.4)", () => {
    expect(PRIVACY_POLICY.version).toBe(PRIVACY_POLICY_VERSION);
    expect(PRIVACY_CHANGES.map((c) => c.version)).toContain(PRIVACY_POLICY_VERSION);
    const change = PRIVACY_CHANGES.find((c) => c.version === "0.4");
    expect(change?.summary.join(" ")).toMatch(/sessões e links de recuperação de senha vencidos/i);
  });
});

// O registro de auditoria (audit_logs) grava IP e user agent e é apagado depois da retenção. A Política
// (0.6) tem de dizer isso; se o código ou o prazo mudarem, o texto e a versão mudam junto.
describe("Política de Privacidade: registro de segurança (auditoria) com IP e user agent", () => {
  const text = legalDocumentStrings(PRIVACY_POLICY).join("\n");
  const DAY_MS = 24 * 60 * 60 * 1000;

  it("não volta a dizer que o IP não é gravado ou que só vive em memória", () => {
    expect(text).not.toMatch(/não é gravado no banco/i);
    expect(text).not.toMatch(/IP[^.]*usado apenas em memória/i);
    expect(text).not.toMatch(/IP[^.]*não é (gravado|armazenado|guardado)/i);
  });

  it("o texto diz que o IP e o user agent entram no registro de segurança", () => {
    expect(text).toContain("Registro de segurança (auditoria)");
    expect(text).toMatch(/endereço IP da conexão e o user agent/);
    expect(text).toMatch(/endereço IP da conexão é usado em memória[^\n]*também é gravado no banco de dados/);
  });

  it("o código ainda grava IP e user agent na auditoria (se parar, o texto muda)", () => {
    const record = read("src/lib/audit/record.ts");
    expect(record).toMatch(/ip:\s*event\.request\s*\?\s*getClientIp\(event\.request\)/);
    expect(record).toMatch(/userAgent:\s*event\.request\?\.headers\.get\("user-agent"\)/);
  });

  it("o prazo de retenção do texto é o AUDIT_LOG_RETENTION_MS", () => {
    const retentionMs = constant("src/lib/auth/cleanup.ts", "AUDIT_LOG_RETENTION_MS");
    const years = retentionMs / (365 * DAY_MS);
    // O texto fala em anos inteiros; se o prazo deixar de ser um número inteiro de anos, o texto precisa de outra redação.
    expect(Number.isInteger(years)).toBe(true);
    const label = years === 1 ? "1 ano" : `${years} anos`;
    expect(text).toContain(`Registro de segurança (item 2.5): guardado por ${label}`);
    expect(text).toContain(`até completar ${label} do evento`);
    // Nenhum outro prazo em anos pode aparecer ligado ao registro de segurança.
    const retentionItem = text.split("\n").find((line) => line.startsWith("Registro de segurança (item 2.5)")) ?? "";
    const yearsMentioned = [...retentionItem.matchAll(/(\d+) anos?/g)].map((m) => Number(m[1]));
    expect(yearsMentioned.length).toBeGreaterThan(0);
    expect(new Set(yearsMentioned)).toEqual(new Set([years]));
  });

  it("a limpeza da auditoria usa o lote e os gatilhos que o texto cita", () => {
    const batch = constant("src/lib/auth/cleanup.ts", "CLEANUP_BATCH_SIZE");
    expect(text).toMatch(new RegExp(`Registro de segurança \\(item 2\\.5\\)[^\\n]*lotes de até ${batch} registros`));
    // cleanupOldAuditLogs roda dentro de cleanupExpiredAuthDataSafely (login e pedido de recuperação).
    const cleanup = read("src/lib/auth/cleanup.ts");
    expect(cleanup).toMatch(/cleanupExpiredAuthDataSafely[\s\S]*await cleanupOldAuditLogs\(\)/);
    // Excluída a conta, o registro perde o vínculo e continua até vencer a retenção.
    expect(read("prisma/schema.prisma")).toMatch(/model AuditLog[\s\S]*?user\s+User\?\s+@relation\([^)]*onDelete: SetNull\)/);
    expect(text).toContain("perdem o vínculo com você, mas continuam guardados");
  });

  it("e-mail só como hash e sem segredos, como o código faz", () => {
    const record = read("src/lib/audit/record.ts");
    expect(record).toContain('createHash("sha256")');
    expect(text).toContain("só como hash (SHA-256)");
    expect(text).toMatch(/Senhas, links de recuperação[^.]*nunca são gravados/);
  });

  it("a finalidade de segurança consta e a base legal está marcada para o advogado", () => {
    expect(text).toMatch(/Segurança da conta: manter o registro de segurança[^\n]*\[VERIFICAR COM ADVOGADO: base legal/);
  });

  it("a versão 0.6 da Política tem resumo que cita IP e user agent", () => {
    const change = PRIVACY_CHANGES.find((c) => c.version === "0.6");
    expect(change?.summary.join(" ")).toMatch(/IP/);
    expect(change?.summary.join(" ")).toMatch(/user agent/);
  });
});

// Verificação em duas etapas (2FA): o desafio do login dura 5 minutos e some pela limpeza preguiçosa;
// o bloqueio por força bruta conta falhas no registro de segurança. O texto (itens 2.5 e 6) tem de
// bater com as constantes e com o código.
describe("Política de Privacidade: 2FA (desafio de login e bloqueio por tentativas)", () => {
  const text = legalDocumentStrings(PRIVACY_POLICY).join("\n");

  it("os 5 minutos do texto são o LOGIN_CHALLENGE_TTL_MS", () => {
    const minutes = constant("src/lib/auth/twoFactor.ts", "LOGIN_CHALLENGE_TTL_MS") / 60000;
    expect(minutes).toBe(5);
    expect(text).toMatch(new RegExp(`a escolha de manter a sessão\\) valem por ${minutes} minutos e, depois de vencidos, são apagados`));
    expect(text).toContain(`valem ${minutes} minutos e, vencidos, também são apagados por essa limpeza`);
    // O cookie do desafio vive o mesmo tempo (derivado da mesma constante).
    expect(read("src/lib/auth/twoFactor.ts")).toContain("maxAge: LOGIN_CHALLENGE_TTL_MS / 1000");
  });

  it("a limpeza apaga os desafios vencidos e roda no login concluído pelo código (after)", () => {
    const cleanup = read("src/lib/auth/cleanup.ts");
    expect(cleanup).toMatch(/prisma\.loginChallenge\.deleteMany/);
    expect(cleanup).toMatch(/challengeWhere = \{ expiresAt: \{ lt: now \} \}/);
    // Mesmo lote das sessões e dos links (o texto fala em "lotes de até 500 registros de cada tipo").
    expect(cleanup).toMatch(/prisma\.loginChallenge\.findMany\(\{ where: challengeWhere, select: \{ id: true \}, take: batchSize \}\)/);
    const second = read("src/app/api/auth/login/2fa/route.ts");
    expect(second).toContain("after(() => cleanupExpiredAuthDataSafely())");
    expect(second).toMatch(/import \{[^}]*\bafter\b[^}]*\} from "next\/server"/);
    // O texto diz que o login concluído com o código também dispara a limpeza.
    expect(text).toContain("o login concluído com o código também a dispara");
  });

  it("o texto cita o bloqueio com os mesmos números das constantes", () => {
    const threshold = constant("src/lib/auth/twoFactor.ts", "TWO_FACTOR_LOCK_THRESHOLD");
    const hours = constant("src/lib/auth/twoFactor.ts", "TWO_FACTOR_LOCK_WINDOW_MS") / 3600000;
    expect([threshold, hours]).toEqual([20, 24]);
    expect(text).toContain(`digitado errado ${threshold} vezes em ${hours} horas`);
    expect(text).toContain(`erros nas últimas ${hours} horas`);
    expect(text).toContain("os códigos de recuperação continuam valendo durante o bloqueio");
  });

  it("o bloqueio ainda poupa os códigos de recuperação (se isso mudar, o texto muda)", () => {
    const second = read("src/app/api/auth/login/2fa/route.ts");
    expect(second).toMatch(/method === "totp" && \(await isTwoFactorLocked\(/);
  });

  it("a entrada 0.6 de mudanças cita o bloqueio e a limpeza dos desafios", () => {
    const summary = PRIVACY_CHANGES.find((c) => c.version === "0.6")?.summary.join(" ") ?? "";
    expect(summary).toMatch(/20 códigos errados em 24 horas/);
    expect(summary).toMatch(/5 minutos/);
  });
});
