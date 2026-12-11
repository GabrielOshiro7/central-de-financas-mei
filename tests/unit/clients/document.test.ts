import { describe, expect, it } from "vitest";
import {
  clientDocumentContext,
  documentColumns,
  documentSearchClause,
  normalizeClientDocument,
  readClientDocument,
  withReadableDocument,
} from "@/lib/clients/document";
import { blindIndex, decryptField, encryptField, isEncryptedField } from "@/lib/crypto/fieldCrypto";

const EMP_A = "emp-a";
const EMP_B = "emp-b";
const CTX_A = clientDocumentContext(EMP_A);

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
    const cols = documentColumns(EMP_A, "123.456.789-09");
    expect(cols.document && isEncryptedField(cols.document)).toBe(true);
    expect(cols.document).not.toContain("123.456");
    expect(cols.document).not.toContain("12345678909");
    expect(decryptField(cols.document!, CTX_A)).toBe("123.456.789-09");
    expect(cols.documentHash).toBe(blindIndex("12345678909", CTX_A));
  });

  it("mesmo documento com formatos diferentes: hashes iguais (e textos cifrados diferentes, IV aleatorio)", () => {
    const a = documentColumns(EMP_A, "123.456.789-09");
    const b = documentColumns(EMP_A, "12345678909");
    expect(a.documentHash).toBe(b.documentHash);
    expect(a.document).not.toBe(b.document);
  });

  it("vazio, so espacos, null e undefined gravam null nos dois", () => {
    for (const value of ["", "   ", null, undefined]) {
      expect(documentColumns(EMP_A, value)).toEqual({ document: null, documentHash: null });
    }
  });

  it("valor sem letra nem digito e guardado cifrado, mas sem hash", () => {
    const cols = documentColumns(EMP_A, "---");
    expect(cols.document && isEncryptedField(cols.document)).toBe(true);
    expect(cols.documentHash).toBeNull();
  });
});

describe("amarracao a empresa", () => {
  it("o mesmo documento em duas empresas gera hashes diferentes", () => {
    const a = documentColumns(EMP_A, "123.456.789-09");
    const b = documentColumns(EMP_B, "123.456.789-09");
    expect(a.documentHash).not.toBe(b.documentHash);
    expect(documentSearchClause(EMP_A, "12345678909")).not.toEqual(documentSearchClause(EMP_B, "12345678909"));
  });
  it("texto cifrado copiado da empresa A para a B nao decifra (lanca)", () => {
    const deA = documentColumns(EMP_A, "123.456.789-09").document;
    expect(readClientDocument(EMP_A, deA)).toBe("123.456.789-09");
    expect(() => readClientDocument(EMP_B, deA)).toThrow();
    expect(() => withReadableDocument(EMP_B, { document: deA })).toThrow();
  });
  it("o contexto antigo (so o nome do campo) nao decifra mais", () => {
    expect(() => readClientDocument(EMP_A, encryptField("123", "client.document"))).toThrow();
  });
});

describe("leitura", () => {
  it("decifra o valor cifrado", () => {
    expect(readClientDocument(EMP_A, documentColumns(EMP_A, "123.456.789-09").document)).toBe("123.456.789-09");
  });
  it("texto claro antigo passa como esta e null continua null", () => {
    expect(readClientDocument(EMP_A, "123.456.789-09")).toBe("123.456.789-09");
    expect(readClientDocument(EMP_A, null)).toBeNull();
  });
  it("texto cifrado que nao decifra LANCA (nao devolve vazio)", () => {
    const outroCampo = encryptField("123", "outro.campo");
    expect(() => readClientDocument(EMP_A, outroCampo)).toThrow();
    expect(() => readClientDocument(EMP_A, "enc:v1:lixo")).toThrow();
  });
  it("withReadableDocument troca so o documento", () => {
    const row = { id: "x", name: "Ana", document: documentColumns(EMP_A, "987").document };
    expect(withReadableDocument(EMP_A, row)).toEqual({ id: "x", name: "Ana", document: "987" });
  });
});

describe("documentSearchClause", () => {
  it("termo formatado ou nao gera o mesmo hash gravado", () => {
    const stored = documentColumns(EMP_A, "123.456.789-09").documentHash;
    expect(documentSearchClause(EMP_A, "12345678909")).toEqual({ documentHash: stored });
    expect(documentSearchClause(EMP_A, "123.456.789-09")).toEqual({ documentHash: stored });
  });
  it("termo sem letra nem digito: sem condicao", () => {
    expect(documentSearchClause(EMP_A, "...")).toBeNull();
    expect(documentSearchClause(EMP_A, "  ")).toBeNull();
  });
});
