import { describe, expect, it } from "vitest";
import { checkTypedPhone, phoneValueFor } from "@/lib/phone/phone";
import { checkChangedPhone, checkSavedPhone, displayPhone, recentCountriesFrom } from "@/lib/phone/phoneServer";
import { BRAZIL_AREA_CODES, isLegacyBrazilianNumber, legacyPhoneCountry } from "@/lib/phone/rules";

// SERVIDOR (metadata "max"): a validacao rigorosa, que tem a palavra final.
const invalidBR = { ok: false, message: "Número inválido para Brasil (+55)." };
const invalidJP = { ok: false, message: "Número inválido para Japão (+81)." };

describe("checkSavedPhone: validacao rigorosa", () => {
  it("validos", () => {
    for (const value of ["+55 11 91234 5678", "+55 11 3123 4567", "+81 90 1234 5678", "+81 532 12 3456", "+81 090 1234 5678", "+1 202 555 0123"]) {
      expect(checkSavedPhone(value), value).toEqual({ ok: true });
    }
  });

  it("numeros que nao existem sao recusados", () => {
    expect(checkSavedPhone("+55 11 1234 5678")).toEqual(invalidBR); // "(11) 1234-5678"
    expect(checkSavedPhone("+55 11 81234 5678")).toEqual(invalidBR);
    expect(checkSavedPhone("+81 90 1234 567")).toEqual(invalidJP); // celular japones com um digito a menos
    expect(checkSavedPhone("+55 11 1234")).toEqual(invalidBR);
    expect(checkSavedPhone("+1 202")).toEqual({ ok: false, message: "Número inválido para Estados Unidos (+1)." });
  });

  it("sem pais identificavel ou com letras: recusado; vazio e antigo (sem +) passam como estao", () => {
    expect(checkSavedPhone("+")).toEqual({ ok: false, message: "Número de telefone inválido." });
    expect(checkSavedPhone("+55 11 9ABCD-5678").ok).toBe(false);
    expect(checkSavedPhone("")).toEqual({ ok: true });
    expect(checkSavedPhone("090-1234")).toEqual({ ok: true });
  });

  // O navegador usa o metadata "min" e so barra o claramente invalido. Cada caso abaixo PASSA na tela e e recusado aqui.
  it.each<["BR" | "JP", string, string]>([
    ["BR", "1112345678", "fixo brasileiro que nao existe (o 'min' so confere o formato geral)"],
    ["BR", "11812345678", "celular brasileiro que nao comeca com 9"],
    ["JP", "0901234567", "celular japones com um digito a menos"],
  ])("passa na tela e o servidor recusa: %s %s (%s)", (country, digits) => {
    const value = phoneValueFor(country, digits);
    expect(checkTypedPhone(value).ok).toBe(true);
    expect(checkSavedPhone(value).ok).toBe(false);
  });
});

describe("checkChangedPhone: so o que mudou e validado", () => {
  it("valor igual ao salvo passa, mesmo invalido (inclusive com espacos nas pontas)", () => {
    expect(checkChangedPhone("+55 11 1234", "+55 11 1234")).toEqual({ ok: true });
    expect(checkChangedPhone("  +55 11 1234 ", "+55 11 1234")).toEqual({ ok: true });
    expect(checkChangedPhone(undefined, null)).toEqual({ ok: true });
  });

  it("valor diferente e validado; apagar e permitido", () => {
    expect(checkChangedPhone("+55 11 1234", null)).toEqual(invalidBR);
    expect(checkChangedPhone("+55 11 1234", "+55 11 91234 5678")).toEqual(invalidBR);
    expect(checkChangedPhone("+55 11 91234 5678", "+55 11 1234")).toEqual({ ok: true });
    expect(checkChangedPhone("", "+55 11 1234")).toEqual({ ok: true });
  });
});

describe("DDDs brasileiros (lista da Anatel)", () => {
  it("67 codigos; 70, 80 e 90 nao sao DDD", () => {
    expect(BRAZIL_AREA_CODES.size).toBe(67);
    for (const code of ["11", "21", "31", "41", "51", "61", "71", "81", "91", "99"]) expect(BRAZIL_AREA_CODES.has(code), code).toBe(true);
    for (const code of ["10", "20", "23", "30", "40", "50", "60", "70", "80", "90"]) expect(BRAZIL_AREA_CODES.has(code), code).toBe(false);
  });

  it("so numero antigo, em empresa JP, com 10 ou 11 digitos sem 0 inicial e com DDD", () => {
    expect(isLegacyBrazilianNumber("(11) 91234-5678", "JP")).toBe(true);
    expect(isLegacyBrazilianNumber("1131234567", "JP")).toBe(true);
    expect(isLegacyBrazilianNumber("113123456", "JP")).toBe(false); // 9
    expect(isLegacyBrazilianNumber("113123456789", "JP")).toBe(false); // 12
    expect(isLegacyBrazilianNumber("09012345678", "JP")).toBe(false); // comeca com 0
    expect(isLegacyBrazilianNumber("9012345678", "JP")).toBe(false); // 90 nao e DDD
    expect(isLegacyBrazilianNumber("+11 91234-5678", "JP")).toBe(false); // tem +
    expect(isLegacyBrazilianNumber("11 91234-5678 ramal", "JP")).toBe(false); // letras
    expect(isLegacyBrazilianNumber("(11) 91234-5678", "US")).toBe(false);
    expect(legacyPhoneCountry("(11) 91234-5678", "JP")).toBe("BR");
    expect(legacyPhoneCountry("090-1234-5678", "JP")).toBe("JP");
  });
});

describe("displayPhone no cartao (servidor)", () => {
  it("com +: como salvo; antigo valido: formatado (DDD brasileiro inclusive); invalido: como esta", () => {
    expect(displayPhone("+55 11 91234 5678", "JP")).toBe("+55 11 91234 5678");
    expect(displayPhone("09012345678", "JP")).toBe("090-1234-5678");
    expect(displayPhone("11912345678", "JP")).toBe("(11) 91234-5678");
    expect(displayPhone("(11) 1234-5678", "JP")).toBe("(11) 1234-5678");
    expect(displayPhone("090123456789", "JP")).toBe("090123456789");
    expect(displayPhone("  ", "JP")).toBe("");
  });
});

describe("paises usados por ultimo", () => {
  it("do mais recente para o mais antigo, sem repetir, ate 5; ignora numeros sem +", () => {
    const values = ["+55 11 91234 5678", "090-1111-2222", "+81 90 1234 5678", "+55 21 91234 5678", "+1 202 555 0123", "+39 06 1234 5678", "+351 912 345 678", "+34 612 345 678"];
    expect(recentCountriesFrom(values)).toEqual(["BR", "JP", "US", "IT", "PT"]);
  });

  it("limite configuravel e lista vazia", () => {
    expect(recentCountriesFrom(["+55 11 91234 5678", "+81 90 1234 5678"], 1)).toEqual(["BR"]);
    expect(recentCountriesFrom([])).toEqual([]);
    expect(recentCountriesFrom(["090-1111-2222", "abc"])).toEqual([]);
  });
});
