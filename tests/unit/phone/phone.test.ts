import { describe, expect, it } from "vitest";
import {
  allCountryOptions,
  checkTypedPhone,
  countryOption,
  displayPhone,
  formatNationalDigits,
  initialPhoneState,
  invalidPhoneMessage,
  mainCountryForCallingCode,
  phoneValueFor,
  splitInternational,
} from "@/lib/phone/phone";

describe("paises e nomes (Intl.DisplayNames, pt-BR)", () => {
  it("opcao 'Nome +codigo'", () => {
    expect(countryOption("BR").label).toBe("Brasil +55");
    expect(countryOption("JP").label).toBe("Japão +81");
    expect(countryOption("US").label).toBe("Estados Unidos +1");
  });

  it("todos os paises da biblioteca, em ordem alfabetica pt-BR e sem nome vazio", () => {
    const options = allCountryOptions();
    expect(options.length).toBeGreaterThan(200);
    const names = options.map((option) => option.name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, "pt-BR")));
    expect(options.every((option) => option.name && option.callingCode)).toBe(true);
    expect(new Set(options.map((option) => option.code)).size).toBe(options.length);
  });

  it("pais principal de um codigo compartilhado", () => {
    expect(mainCountryForCallingCode("1")).toBe("US");
    expect(mainCountryForCallingCode("55")).toBe("BR");
    expect(mainCountryForCallingCode("999")).toBeUndefined();
  });
});

describe("mascara da parte nacional (AsYouType)", () => {
  it("Brasil", () => {
    expect(formatNationalDigits("BR", "11912345678")).toBe("(11) 91234-5678");
    expect(formatNationalDigits("BR", "1131234567")).toBe("(11) 3123-4567");
  });

  it("Japao: celular e fixos (inclusive Toyohashi)", () => {
    expect(formatNationalDigits("JP", "09012345678")).toBe("090-1234-5678");
    expect(formatNationalDigits("JP", "0312345678")).toBe("03-1234-5678");
    expect(formatNationalDigits("JP", "0532123456")).toBe("0532-12-3456");
  });

  it("ignora tudo que nao e digito e limita a 15 digitos", () => {
    expect(formatNationalDigits("BR", "(11) 9abc1234-5678")).toBe("(11) 91234-5678");
    expect(formatNationalDigits("BR", "")).toBe("");
    expect(formatNationalDigits("US", "1".repeat(30)).replace(/\D/g, "").length).toBeLessThanOrEqual(15);
  });
});

describe("valor salvo (formato internacional legivel)", () => {
  it("numero valido vira +codigo com a formatacao da biblioteca", () => {
    expect(phoneValueFor("BR", "(11) 91234-5678")).toBe("+55 11 91234 5678");
    expect(phoneValueFor("JP", "090-1234-5678")).toBe("+81 90 1234 5678"); // sem o zero do tronco
    expect(phoneValueFor("JP", "0532-12-3456")).toBe("+81 532 12 3456");
    expect(phoneValueFor("US", "(202) 555-0123")).toBe("+1 202 555 0123");
  });

  it("vazio vira vazio; incompleto/invalido vira +codigo+digitos (quem salva valida)", () => {
    expect(phoneValueFor("BR", "")).toBe("");
    expect(phoneValueFor("BR", "(  )")).toBe("");
    expect(phoneValueFor("BR", "11 9123")).toBe("+55119123");
    expect(phoneValueFor("JP", "090")).toBe("+81090");
  });

  it("o prefixo de discagem internacional do pais nunca e confundido com o numero", () => {
    // "010" e o prefixo internacional do Japao: digitado como numero nacional, continua sendo +81 010...
    expect(phoneValueFor("JP", "010551191234")).toBe("+81010551191234");
  });
});

describe("numero com + digitado ou colado", () => {
  it("separa pais e parte nacional", () => {
    expect(splitInternational("+55 11 91234-5678")).toEqual({ country: "BR", national: "(11) 91234-5678" });
    expect(splitInternational("+81 90-1234-5678")).toEqual({ country: "JP", national: "090-1234-5678" });
    expect(splitInternational("+1 202 555 0123")).toEqual({ country: "US", national: "(202) 555-0123" });
  });

  it("numero incompleto: acha o pais pelo codigo", () => {
    expect(splitInternational("+5511912")).toEqual({ country: "BR", national: "(11) 912" });
  });

  it("codigo compartilhado (+1): vale o pais ja selecionado", () => {
    expect(splitInternational("+1 613", "CA")?.country).toBe("CA");
    expect(splitInternational("+1 613")?.country).toBe("US");
  });

  it("sem + ou com letras: null", () => {
    expect(splitInternational("11912345678")).toBeNull();
    expect(splitInternational("+55 11 9ABC")).toBeNull();
    expect(splitInternational("+")).toBeNull();
  });
});

describe("estado inicial do campo", () => {
  it("campo vazio: o pais padrao", () => {
    expect(initialPhoneState("", "JP", "BR")).toEqual({ country: "BR", national: "" });
  });

  it("numero salvo com +: o pais desse numero", () => {
    expect(initialPhoneState("+55 11 91234 5678", "JP", "JP")).toEqual({ country: "BR", national: "(11) 91234-5678" });
  });

  it("numero antigo sem +: pais da empresa, formatado se valido, senao como esta", () => {
    expect(initialPhoneState("09012345678", "JP", "BR")).toEqual({ country: "JP", national: "090-1234-5678" });
    expect(initialPhoneState("090123456789", "JP", "BR")).toEqual({ country: "JP", national: "090123456789" });
  });

  it("displayPhone: antigo valido formatado; invalido e com + como estao", () => {
    expect(displayPhone("09012345678", "JP")).toBe("090-1234-5678");
    expect(displayPhone("11912345678", "BR")).toBe("(11) 91234-5678");
    expect(displayPhone("090123456789", "JP")).toBe("090123456789");
    expect(displayPhone("+55 11 91234 5678", "JP")).toBe("+55 11 91234 5678");
    expect(displayPhone("  ", "JP")).toBe("");
  });
});

describe("validacao: a mesma regra no formulario e no servidor", () => {
  it("vazio e numero antigo (sem +) passam como estao", () => {
    expect(checkTypedPhone("")).toEqual({ ok: true });
    expect(checkTypedPhone("   ")).toEqual({ ok: true });
    expect(checkTypedPhone("090-1234")).toEqual({ ok: true });
  });

  it("com +: valido passa", () => {
    expect(checkTypedPhone("+55 11 91234 5678")).toEqual({ ok: true });
    expect(checkTypedPhone("+81 532 12 3456")).toEqual({ ok: true });
    expect(checkTypedPhone("+81 090 1234 5678")).toEqual({ ok: true }); // zero do tronco tolerado
  });

  it("com +: invalido -> 'Numero invalido para <Pais> (+codigo).'", () => {
    expect(checkTypedPhone("+55 11 1234")).toEqual({ ok: false, message: "Número inválido para Brasil (+55)." });
    expect(checkTypedPhone("+81 90")).toEqual({ ok: false, message: "Número inválido para Japão (+81)." });
    expect(checkTypedPhone("+1 202")).toEqual({ ok: false, message: "Número inválido para Estados Unidos (+1)." });
    expect(invalidPhoneMessage("BR")).toBe("Número inválido para Brasil (+55).");
  });

  it("com +, sem pais identificavel ou com letras: mensagem generica", () => {
    expect(checkTypedPhone("+")).toEqual({ ok: false, message: "Número de telefone inválido." });
    expect(checkTypedPhone("+999 123").ok).toBe(false);
    expect(checkTypedPhone("+55 11 9ABCD-5678").ok).toBe(false);
  });
});
