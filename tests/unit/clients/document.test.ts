import { describe, expect, it } from "vitest";
import {
  CLIENT_DOCUMENT_CONTEXT,
  documentColumns,
  documentSearchClause,
  normalizeClientDocument,
  readClientDocument,
  withReadableDocument,
} from "@/lib/clients/document";
import { blindIndex, decryptField, encryptField, isEncryptedField } from "@/lib/crypto/fieldCrypto";

describe("normalizeClientDocument", () => {
  it("CPF/CNPJ com e sem pontuacao viram o mesmo valor", () => {
    expect(normalizeClientDocument("123.456.789-09")).toBe("12345678909");
    expect(normalizeClientDocument(" 123 456 789 09 ")).toBe("12345678909");
    expect(normalizeClientDocument("12.345.678/0001-95")).toBe("12345678000195");
  });
  it("letras em maiusculas (CNPJ alfanumerico, passaporte)", () => {
    expect(normalizeClientDocument("12.abc.345/01de-35")).toBe("12ABC34501DE35");
    expect(normalizeClientDocument("ab-123456")).toBe("AB123456");
  });
  it("so pontuacao vira vazio", () => {
    expect(normalizeClientDocument("---")).toBe("");
    expect(normalizeClientDocument("  ")).toBe("");
  });
});

describe("documentColumns", () => {
  it("cifra o documento e grava o hash do normalizado", () => {
    const cols = documentColumns("123.456.789-09");
    expect(cols.document && isEncryptedField(cols.document)).toBe(true);
    expect(cols.document).not.toContain("123.456");
    expect(cols.document).not.toContain("12345678909");
    expect(decryptField(cols.document!, CLIENT_DOCUMENT_CONTEXT)).toBe("123.456.789-09");
    expect(cols.documentHash).toBe(blindIndex("12345678909", CLIENT_DOCUMENT_CONTEXT));
  });

  it("mesmo documento com formatos diferentes: hashes iguais (e textos cifrados diferentes, IV aleatorio)", () => {
    const a = documentColumns("123.456.789-09");
    const b = documentColumns("12345678909");
    expect(a.documentHash).toBe(b.documentHash);
    expect(a.document).not.toBe(b.document);
  });

  it("vazio, so espacos, null e undefined gravam null nos dois", () => {
    for (const value of ["", "   ", null, undefined]) {
      expect(documentColumns(value)).toEqual({ document: null, documentHash: null });
    }
  });

  it("valor sem letra nem digito e guardado cifrado, mas sem hash", () => {
    const cols = documentColumns("---");
    expect(cols.document && isEncryptedField(cols.document)).toBe(true);
    expect(cols.documentHash).toBeNull();
  });
});

describe("leitura", () => {
  it("decifra o valor cifrado", () => {
    expect(readClientDocument(documentColumns("123.456.789-09").document)).toBe("123.456.789-09");
  });
  it("texto claro antigo passa como esta e null continua null", () => {
    expect(readClientDocument("123.456.789-09")).toBe("123.456.789-09");
    expect(readClientDocument(null)).toBeNull();
  });
  it("texto cifrado que nao decifra LANCA (nao devolve vazio)", () => {
    const outroCampo = encryptField("123", "outro.campo");
    expect(() => readClientDocument(outroCampo)).toThrow();
    expect(() => readClientDocument("enc:v1:lixo")).toThrow();
  });
  it("withReadableDocument troca so o documento", () => {
    const row = { id: "x", name: "Ana", document: documentColumns("987").document };
    expect(withReadableDocument(row)).toEqual({ id: "x", name: "Ana", document: "987" });
  });
});

describe("documentSearchClause", () => {
  it("termo formatado ou nao gera o mesmo hash gravado", () => {
    const stored = documentColumns("123.456.789-09").documentHash;
    expect(documentSearchClause("12345678909")).toEqual({ documentHash: stored });
    expect(documentSearchClause("123.456.789-09")).toEqual({ documentHash: stored });
  });
  it("termo sem letra nem digito: sem condicao", () => {
    expect(documentSearchClause("...")).toBeNull();
    expect(documentSearchClause("  ")).toBeNull();
  });
});
