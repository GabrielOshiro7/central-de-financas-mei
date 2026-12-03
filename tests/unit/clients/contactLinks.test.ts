import { describe, expect, it } from "vitest";
import { contactFor, telHref, whatsappDigits, whatsappHref } from "@/lib/clients/contactLinks";

// WhatsApp: valor com "+" -> wa.me se for um numero valido (QUALQUER pais); valor antigo, sem "+", e interpretado com o pais
// da empresa. O "Ligar" (telHref) vale para qualquer numero.
const wa = (digits: string) => `https://wa.me/${digits}`;

describe("whatsappHref: valor com + (qualquer pais, se valido)", () => {
  it("Brasil, Japao, Estados Unidos, Italia e Portugal", () => {
    expect(whatsappHref("+55 11 91234 5678", "JP")).toBe(wa("5511912345678"));
    expect(whatsappHref("+55 11 91234-5678", "JP")).toBe(wa("5511912345678"));
    expect(whatsappHref("+81 90 1234 5678", "BR")).toBe(wa("819012345678"));
    expect(whatsappHref("+1 202 555 0123", "JP")).toBe(wa("12025550123")); // EUA
    expect(whatsappHref("+39 06 1234 5678", "JP")).toBe(wa("390612345678")); // Italia
    expect(whatsappHref("+351 912 345 678", "BR")).toBe(wa("351912345678")); // Portugal
  });

  it("o pais da empresa nao importa quando o numero tem +", () => {
    for (const country of ["JP", "BR", "US", "XX", ""]) expect(whatsappHref("+55 11 91234 5678", country)).toBe(wa("5511912345678"));
  });

  it("fixo japones, inclusive com o zero do tronco depois do +81", () => {
    expect(whatsappHref("+81 532 12 3456", "BR")).toBe(wa("81532123456")); // Toyohashi
    expect(whatsappHref("+81 090 1234 5678", "BR")).toBe(wa("819012345678"));
  });

  it("invalido, curto ou falso: sem atalho", () => {
    expect(whatsappHref("+55 11 1234", "JP")).toBeNull();
    expect(whatsappHref("+55 11 91234 56789", "JP")).toBeNull(); // 1 digito a mais
    expect(whatsappHref("+1 555 123 4567", "JP")).toBeNull(); // 555 nao existe nos EUA
    expect(whatsappHref("+", "JP")).toBeNull();
    expect(whatsappHref("+999 123 456 789", "JP")).toBeNull(); // codigo de pais que nao existe
  });
});

describe("whatsappHref: valor antigo (sem +) em empresa do Japao (JP)", () => {
  it("numero local japones", () => {
    expect(whatsappHref("090-1234-5678", "JP")).toBe(wa("819012345678"));
    expect(whatsappHref("090 1234 5678", "JP")).toBe(wa("819012345678"));
    expect(whatsappHref("03-1234-5678", "JP")).toBe(wa("81312345678")); // fixo de Toquio
    expect(whatsappHref("0532-12-3456", "JP")).toBe(wa("81532123456")); // fixo de Toyohashi
  });

  it("numero de outro pais sem + e sem a forma de um DDD brasileiro: sem atalho", () => {
    expect(whatsappHref("5511912345678", "JP")).toBeNull(); // 13 digitos
    expect(whatsappHref("23 91234-5678", "JP")).toBeNull(); // 23 nao e DDD
  });

  it("invalido ou sem sentido: sem atalho", () => {
    expect(whatsappHref("12345", "JP")).toBeNull();
    expect(whatsappHref("090123456789", "JP")).toBeNull(); // 12 digitos
  });
});

describe("regra do DDD brasileiro: numero antigo sem + numa empresa do Japao", () => {
  it("10 ou 11 digitos, sem comecar com 0, com DDD brasileiro -> Brasil", () => {
    expect(whatsappHref("(11) 91234-5678", "JP")).toBe(wa("5511912345678"));
    expect(whatsappHref("11912345678", "JP")).toBe(wa("5511912345678"));
    expect(whatsappHref("(81) 91234-5678", "JP")).toBe(wa("5581912345678")); // Recife
    expect(whatsappHref("(11) 3123-4567", "JP")).toBe(wa("551131234567")); // fixo, 10 digitos
  });

  it("com DDD mas numero que nao existe no Brasil: sem atalho (o servidor usa o metadata rigoroso)", () => {
    expect(whatsappHref("(11) 1234-5678", "JP")).toBeNull();
  });

  it("celular japones digitado sem o 0 (90/80/70 nao sao DDD) nunca vira Brasil", () => {
    expect(whatsappHref("9012345678", "JP")).toBe(wa("819012345678"));
    expect(whatsappHref("8012345678", "JP")).toBe(wa("818012345678"));
    expect(whatsappHref("7012345678", "JP")).toBe(wa("817012345678"));
  });

  it("numero que comeca com 0 segue como japones", () => {
    expect(whatsappHref("09012345678", "JP")).toBe(wa("819012345678"));
    expect(whatsappHref("0312345678", "JP")).toBe(wa("81312345678"));
  });

  it("caso de borda: 11 digitos comecando por 81 sao lidos como DDD de Recife, nao como +81 sem o +", () => {
    expect(whatsappHref("81312345678", "JP")).toBeNull(); // "(81) 31234-5678" nao existe
  });

  it("a regra so vale em empresa do Japao", () => {
    expect(whatsappHref("(11) 91234-5678", "US")).toBeNull();
    expect(whatsappHref("(11) 91234-5678", "BR")).toBe(wa("5511912345678")); // na empresa BR ja era assim
  });
});

describe("whatsappHref: valor antigo (sem +) em empresa do Brasil (BR)", () => {
  it("numero local com DDD, com ou sem o 0", () => {
    expect(whatsappHref("(11) 91234-5678", "BR")).toBe(wa("5511912345678"));
    expect(whatsappHref("011 91234-5678", "BR")).toBe(wa("5511912345678"));
    expect(whatsappHref("(11) 3123-4567", "BR")).toBe(wa("551131234567")); // fixo
  });

  it("81 e o DDD de Recife: numero local do Brasil, nunca do Japao", () => {
    expect(whatsappHref("(81) 91234-5678", "BR")).toBe(wa("5581912345678"));
  });

  it("fixo que nao existe (11 1234-5678): sem atalho", () => {
    expect(whatsappHref("(11) 1234-5678", "BR")).toBeNull();
  });
});

describe("whatsappHref: valor antigo em empresa de outro pais, e pais desconhecido", () => {
  it("empresa dos EUA: numero local americano", () => {
    expect(whatsappHref("(202) 555-0123", "US")).toBe(wa("12025550123"));
    expect(whatsappHref("(11) 91234-5678", "US")).toBeNull();
  });

  it("pais da empresa que a biblioteca nao conhece: sem atalho para numero sem +", () => {
    expect(whatsappHref("090-1234-5678", "XX")).toBeNull();
    expect(whatsappHref("090-1234-5678", "")).toBeNull();
  });
});

describe("whatsappHref: letras e lixo", () => {
  it("sem atalho", () => {
    expect(whatsappHref("abc", "JP")).toBeNull();
    expect(whatsappHref("---", "JP")).toBeNull();
    expect(whatsappHref("", "JP")).toBeNull();
    expect(whatsappHref("090-1234-5678 ramal 12", "JP")).toBeNull();
    expect(whatsappHref("+55 11 9ABCD-5678", "JP")).toBeNull();
    expect(whatsappHref("1-800-FLOWERS", "US")).toBeNull(); // a biblioteca converteria as letras em digitos
  });

  it("prefixo 00 nao tem tratamento proprio: sem + vale so o pais da empresa", () => {
    expect(whatsappHref("0055 11 91234-5678", "JP")).toBeNull();
  });

  it("whatsappDigits devolve so os digitos (sem https://wa.me/)", () => {
    expect(whatsappDigits("090-1234-5678", "JP")).toBe("819012345678");
    expect(whatsappDigits("+39 06 1234 5678", "JP")).toBe("390612345678");
    expect(whatsappDigits("12345", "JP")).toBeNull();
  });
});

describe("telHref (nao muda: vale para qualquer numero)", () => {
  it("so digitos", () => {
    expect(telHref("090-1234-5678")).toBe("tel:09012345678");
    expect(telHref("(11) 91234-5678")).toBe("tel:11912345678");
  });

  it("preserva o + inicial", () => {
    expect(telHref("+55 11 91234 5678")).toBe("tel:+5511912345678");
    expect(telHref("  +81 90-1234-5678 ")).toBe("tel:+819012345678");
  });

  it("numero de outro pais continua com Ligar", () => {
    expect(telHref("+39 06 1234 5678")).toBe("tel:+390612345678");
    expect(telHref("+1 555 123 4567")).toBe("tel:+15551234567"); // mesmo falso: so monta o link
  });

  it("letras, lixo ou vazio: sem atalho", () => {
    expect(telHref("abc")).toBeNull();
    expect(telHref("")).toBeNull();
    expect(telHref("+")).toBeNull();
    expect(telHref("090-1234-5678 ramal 12")).toBeNull();
  });
});

describe("contactFor: o que o cartao mostra", () => {
  it("com WhatsApp novo (+): o numero como salvo e os dois atalhos, mesmo se tiver telefone", () => {
    expect(contactFor({ whatsapp: "+55 11 91234 5678", phone: "03-1234-5678" }, "JP")).toEqual({
      display: "+55 11 91234 5678",
      telHref: "tel:+5511912345678",
      whatsappHref: wa("5511912345678"),
    });
  });

  it("WhatsApp antigo (sem +): mostrado formatado para o pais da empresa se valido", () => {
    expect(contactFor({ whatsapp: " 09011112222 ", phone: null }, "JP")).toEqual({
      display: "090-1111-2222",
      telHref: "tel:09011112222",
      whatsappHref: wa("819011112222"),
    });
  });

  it("WhatsApp antigo invalido: mostrado como foi digitado, com Ligar e sem WhatsApp", () => {
    expect(contactFor({ whatsapp: "090123456789", phone: null }, "JP")).toEqual({ display: "090123456789", telHref: "tel:090123456789", whatsappHref: null });
    expect(contactFor({ whatsapp: "123", phone: null }, "JP")).toEqual({ display: "123", telHref: "tel:123", whatsappHref: null });
  });

  it("numero antigo brasileiro em empresa JP: exibido formatado, com o atalho do Brasil; o Ligar nao muda", () => {
    expect(contactFor({ whatsapp: "11912345678", phone: null }, "JP")).toEqual({
      display: "(11) 91234-5678",
      telHref: "tel:11912345678",
      whatsappHref: wa("5511912345678"),
    });
  });

  it("sem WhatsApp mas com telefone: so Ligar", () => {
    expect(contactFor({ whatsapp: null, phone: "03-1234-5678" }, "JP")).toEqual({ display: "03-1234-5678", telHref: "tel:0312345678", whatsappHref: null });
    expect(contactFor({ whatsapp: "   ", phone: "+39 06 1234 5678" }, "JP")).toEqual({ display: "+39 06 1234 5678", telHref: "tel:+390612345678", whatsappHref: null });
  });

  it("nenhum dos dois, ou sem cliente: nada", () => {
    expect(contactFor({ whatsapp: null, phone: null }, "JP")).toBeNull();
    expect(contactFor({ whatsapp: "  ", phone: "" }, "JP")).toBeNull();
    expect(contactFor(null, "JP")).toBeNull();
  });
});
