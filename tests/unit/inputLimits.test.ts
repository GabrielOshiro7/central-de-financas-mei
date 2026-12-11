import { describe, expect, it } from "vitest";
import { LIMITS } from "@/lib/validation/limits";
import { registerSchema, loginSchema, changePasswordSchema, profileSchema } from "@/lib/validation/auth";
import { clientSchema } from "@/lib/clients/schema";
import { saleSchema } from "@/lib/sales/schema";
import { transactionSchema, categoryCreateSchema } from "@/lib/finance/schema";

// Seguranca, fase 2: nenhum campo de texto nem lista pode ser ilimitado.
const long = (n: number) => "a".repeat(n + 1);

describe("limites de tamanho da entrada", () => {
  it("senha: recusa acima do teto no cadastro, no login e na troca", () => {
    const tooLong = long(LIMITS.password);
    expect(registerSchema.safeParse({ name: "Ana", email: "a@b.com", password: tooLong, confirmPassword: tooLong }).success).toBe(false);
    expect(loginSchema.safeParse({ email: "a@b.com", password: tooLong }).success).toBe(false);
    expect(
      changePasswordSchema.safeParse({ currentPassword: "x", newPassword: tooLong, confirmNewPassword: tooLong }).success
    ).toBe(false);
  });

  it("senha no limite exato continua valida", () => {
    const ok = "a".repeat(LIMITS.password);
    expect(registerSchema.safeParse({ name: "Ana", email: "a@b.com", password: ok, confirmPassword: ok, acceptTerms: true }).success).toBe(true);
  });

  it("nome e e-mail da conta tem teto", () => {
    expect(profileSchema.safeParse({ name: long(LIMITS.personName) }).success).toBe(false);
    expect(loginSchema.safeParse({ email: `${"a".repeat(LIMITS.email)}@x.com`, password: "x" }).success).toBe(false);
  });

  it("cliente: texto livre, e-mail e observacao tem teto", () => {
    const schema = clientSchema();
    expect(schema.safeParse({ name: "Ok" }).success).toBe(true);
    expect(schema.safeParse({ name: long(LIMITS.shortText) }).success).toBe(false);
    expect(schema.safeParse({ name: "Ok", notes: long(LIMITS.longText) }).success).toBe(false);
    expect(schema.safeParse({ name: "Ok", email: `${"a".repeat(LIMITS.email)}@x.com` }).success).toBe(false);
  });

  it("lancamento e categoria: descricao, observacao e nome tem teto", () => {
    const base = { type: "REVENUE", occurredAt: "2026-01-01", categoryId: "c1", amount: 10 };
    const schema = transactionSchema("BRL");
    expect(schema.safeParse({ ...base, description: "ok" }).success).toBe(true);
    expect(schema.safeParse({ ...base, description: long(LIMITS.shortText) }).success).toBe(false);
    expect(schema.safeParse({ ...base, description: "ok", notes: long(LIMITS.longText) }).success).toBe(false);
    expect(categoryCreateSchema.safeParse({ name: long(LIMITS.shortText), type: "REVENUE" }).success).toBe(false);
  });

  it("venda: itens e parcelas tem teto de quantidade", () => {
    const item = { description: "x", quantity: 1, unitPrice: 1 };
    const sale = (items: unknown[], installments: unknown[]) =>
      saleSchema("BRL").safeParse({
        clientRequestId: "r1",
        status: "CONFIRMED",
        clientId: "c1",
        categoryId: "cat",
        saleDate: "2026-01-01",
        items,
        paymentMethod: "PIX",
        installments,
      });
    const okInstallments = [{ dueDate: "2026-01-02", amount: 1 }];

    expect(sale([item], okInstallments).success).toBe(true);
    expect(sale(Array(LIMITS.items + 1).fill(item), okInstallments).success).toBe(false);
    expect(sale([item], Array(LIMITS.installments + 1).fill(okInstallments[0])).success).toBe(false);
  });
});
