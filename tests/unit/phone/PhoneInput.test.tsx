// @vitest-environment jsdom
import { describe, it, expect, afterEach, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { PhoneInputField as PhoneInput } from "@/components/ui/PhoneInputField";
import { onlyDigits } from "@/lib/phone/rules";

afterEach(cleanup);

const BR_JP = { recent: ["BR", "JP"], businessCountry: "JP" };

function setup(props: Partial<React.ComponentProps<typeof PhoneInput>> = {}) {
  const onChange = vi.fn();
  render(<PhoneInput id="whatsapp" label="WhatsApp (opcional)" countryLabel="País do WhatsApp" value="" onChange={onChange} phoneCountries={BR_JP} {...props} />);
  const select = screen.getByLabelText("País do WhatsApp") as HTMLSelectElement;
  const input = screen.getByLabelText("WhatsApp (opcional)") as HTMLInputElement;
  return { onChange, select, input };
}

// Digita/cola `text` com o cursor em `caret` (o evento "input" real, com o setter nativo para o React notar a mudanca).
function typeInto(input: HTMLInputElement, text: string, caret = text.length) {
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, text);
  input.setSelectionRange(caret, caret);
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

const lastValue = (onChange: ReturnType<typeof vi.fn>) => onChange.mock.calls.at(-1)?.[0];

describe("PhoneInput: layout e opcoes", () => {
  it("um rotulo visivel para o numero e o select com nome proprio, na ordem pais -> numero", () => {
    const { select, input } = setup();
    expect(screen.getAllByText("WhatsApp (opcional)")).toHaveLength(1);
    expect(select.getAttribute("aria-label")).toBe("País do WhatsApp");
    expect(input.getAttribute("type")).toBe("tel");
    expect(input.getAttribute("aria-required")).toBe("false");
    expect(select.compareDocumentPosition(input) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  it("optgroups: 'Usados recentemente' (ate 5, na ordem recebida) e 'Todos os países' (alfabetico, pt-BR)", () => {
    const { select } = setup({ phoneCountries: { recent: ["BR", "JP", "US", "IT", "PT", "ES", "FR"], businessCountry: "JP" } });
    const groups = Array.from(select.querySelectorAll("optgroup"));
    expect(groups.map((group) => group.label)).toEqual(["Usados recentemente", "Todos os países"]);
    const recent = Array.from(groups[0].querySelectorAll("option")).map((option) => option.textContent);
    expect(recent).toEqual(["Brasil +55", "Japão +81", "Estados Unidos +1", "Itália +39", "Portugal +351"]);
    const all = Array.from(groups[1].querySelectorAll("option")).map((option) => option.textContent ?? "");
    expect(all.length).toBeGreaterThan(200);
    expect(all).toContain("Brasil +55"); // os recentes podem repetir na lista completa
    expect(all).toContain("Japão +81");
    const names = all.map((label) => label.replace(/ \+\d+$/, ""));
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b, "pt-BR")));
  });
});

describe("PhoneInput: pais selecionado ao abrir", () => {
  it("campo vazio: o 1o dos usados recentemente", () => {
    expect(setup().select.value).toBe("BR");
  });

  it("campo vazio e so o pais da empresa como recente: o pais da empresa", () => {
    expect(setup({ phoneCountries: { recent: ["JP"], businessCountry: "JP" } }).select.value).toBe("JP");
  });

  it("numero salvo com +: o pais desse numero, com a parte nacional mascarada", () => {
    const { select, input } = setup({ value: "+55 11 91234 5678", phoneCountries: { recent: ["JP"], businessCountry: "JP" } });
    expect(select.value).toBe("BR");
    expect(input.value).toBe("(11) 91234-5678");
  });

  it("numero antigo sem +: o pais da empresa, formatado se valido", () => {
    const { select, input } = setup({ value: "09012345678", phoneCountries: { recent: ["BR"], businessCountry: "JP" } });
    expect(select.value).toBe("JP");
    expect(input.value).toBe("090-1234-5678");
  });

  it("numero antigo invalido: aparece como esta", () => {
    expect(setup({ value: "090123456789", phoneCountries: { recent: ["BR"], businessCountry: "JP" } }).input.value).toBe("090123456789");
  });
});

describe("PhoneInput: nao reescreve sem o usuario mexer", () => {
  it("abrir, focar e sair do campo nao chama onChange (o valor antigo fica como esta)", () => {
    const { onChange, input, select } = setup({ value: "090-1234-5678", phoneCountries: { recent: ["BR"], businessCountry: "JP" } });
    fireEvent.focus(input);
    fireEvent.blur(input);
    fireEvent.focus(select);
    fireEvent.blur(select);
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("PhoneInput: mascara e valor salvo", () => {
  it("Brasil: '11912345678' -> '(11) 91234-5678' e salva '+55 11 91234 5678'", () => {
    const { onChange, input, select } = setup();
    expect(select.value).toBe("BR");
    typeInto(input, "11912345678");
    expect(input.value).toBe("(11) 91234-5678");
    expect(lastValue(onChange)).toBe("+55 11 91234 5678");
  });

  it("Japao: celular e fixo de Toyohashi", () => {
    const { onChange, input, select } = setup();
    fireEvent.change(select, { target: { value: "JP" } });
    typeInto(input, "09012345678");
    expect(input.value).toBe("090-1234-5678");
    expect(lastValue(onChange)).toBe("+81 90 1234 5678");
    typeInto(input, "0532123456");
    expect(input.value).toBe("0532-12-3456");
    expect(lastValue(onChange)).toBe("+81 532 12 3456");
  });

  it("numero incompleto salva '+codigo+digitos' (o formulario recusa); apagar tudo salva vazio", () => {
    const { onChange, input } = setup();
    typeInto(input, "11912");
    expect(lastValue(onChange)).toBe("+5511912");
    typeInto(input, "");
    expect(lastValue(onChange)).toBe("");
    expect(input.value).toBe("");
  });

  it("trocar o pais reformata o que ja foi digitado", () => {
    const { onChange, input, select } = setup();
    typeInto(input, "11912345678");
    fireEvent.change(select, { target: { value: "JP" } });
    expect(select.value).toBe("JP");
    expect(onlyDigits(input.value)).toBe("11912345678");
    expect(input.value).not.toBe("(11) 91234-5678");
    expect(lastValue(onChange)).toBe("+8111912345678"); // numero invalido no Japao: o formulario recusa
  });
});

describe("PhoneInput: problema informado enquanto digita (checagem frouxa; o servidor tem a palavra final)", () => {
  const lastProblem = (onChange: ReturnType<typeof vi.fn>) => onChange.mock.calls.at(-1)?.[1];

  it("numero claramente invalido: a mensagem com o pais; valido ou vazio: null", () => {
    const { onChange, input } = setup();
    typeInto(input, "111234");
    expect(lastProblem(onChange)).toBe("Número inválido para Brasil (+55).");
    typeInto(input, "11912345678");
    expect(lastProblem(onChange)).toBeNull();
    typeInto(input, "");
    expect(lastProblem(onChange)).toBeNull();
  });

  it("numero que so o servidor sabe recusar passa na tela", () => {
    const { onChange, input } = setup();
    typeInto(input, "1112345678"); // "(11) 1234-5678": fixo que nao existe
    expect(lastProblem(onChange)).toBeNull();
    expect(lastValue(onChange)).toBe("+55 1112345678"); // o "min" nao tem formato para ele; o servidor recusa
  });
});

describe("PhoneInput: numero antigo brasileiro numa empresa do Japao", () => {
  it("abre em 'Brasil +55', formatado, sem reescrever o valor", () => {
    const { onChange, select, input } = setup({ value: "11912345678", phoneCountries: { recent: ["JP"], businessCountry: "JP" } });
    expect(select.value).toBe("BR");
    expect(input.value).toBe("(11) 91234-5678");
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("PhoneInput: numero com + (colar ou digitar)", () => {
  it("colar '+81 ...' troca o pais para o Japao e deixa so a parte nacional", () => {
    const { onChange, input, select } = setup();
    expect(select.value).toBe("BR");
    fireEvent.paste(input, { clipboardData: { getData: () => "+81 90-1234-5678" } });
    expect(select.value).toBe("JP");
    expect(input.value).toBe("090-1234-5678");
    expect(lastValue(onChange)).toBe("+81 90 1234 5678");
  });

  it("digitar o + no campo tambem troca o pais", () => {
    const { input, select } = setup({ phoneCountries: { recent: ["JP"], businessCountry: "JP" } });
    typeInto(input, "+55 11 91234-5678");
    expect(select.value).toBe("BR");
    expect(input.value).toBe("(11) 91234-5678");
  });

  it("colar com + de numero incompleto acha o pais pelo codigo", () => {
    const { input, select } = setup({ phoneCountries: { recent: ["JP"], businessCountry: "JP" } });
    fireEvent.paste(input, { clipboardData: { getData: () => "+5511912" } });
    expect(select.value).toBe("BR");
    expect(input.value).toBe("(11) 912");
  });
});

describe("PhoneInput: edicao", () => {
  it("colar com letras e pontuacao: so os digitos, sem quebrar o campo", () => {
    const { onChange, input } = setup();
    typeInto(input, "tel: 11-9abc1234.5678 ramal");
    expect(input.value).toBe("(11) 91234-5678");
    expect(lastValue(onChange)).toBe("+55 11 91234 5678");
    typeInto(input, "abc");
    expect(input.value).toBe("");
  });

  it("colar formatado ou com pontuacao reformata", () => {
    const { input } = setup();
    typeInto(input, "11.91234.5678");
    expect(input.value).toBe("(11) 91234-5678");
  });

  it("digitar no meio: o cursor fica junto do digito digitado (nao pula para o fim)", () => {
    const { input } = setup({ value: "+55 11 91234 5678" });
    expect(input.value).toBe("(11) 91234-5678");
    input.focus();
    // insere "0" depois do 2o digito: "(11" -> "(110"
    typeInto(input, "(110) 91234-5678", 4);
    expect(onlyDigits(input.value)).toBe("110912345678");
    expect(onlyDigits(input.value.slice(0, input.selectionStart ?? 0))).toBe("110"); // 3 digitos antes do cursor
    expect(input.selectionStart).toBe(input.selectionEnd);
  });

  it("Backspace logo depois de um hifen apaga o digito anterior (nao fica preso)", () => {
    const { onChange, input } = setup({ value: "+55 11 91234 5678" });
    input.focus();
    // "(11) 91234-5678": o hifen esta no indice 10; o cursor logo depois dele fica no 11
    input.setSelectionRange(11, 11);
    const proceeded = fireEvent.keyDown(input, { key: "Backspace" });
    expect(proceeded).toBe(false); // o padrao foi tratado
    expect(onlyDigits(input.value)).toBe("1191235678"); // o "4" antes do hifen saiu
    // 10 digitos: o metadata "min" do navegador aceita e formata (o servidor, com o "max", recusa ao salvar).
    expect(lastValue(onChange)).toBe("+55 1191235678");
    expect(onlyDigits(input.value.slice(0, input.selectionStart ?? 0))).toBe("119123"); // cursor logo apos o 6o digito
  });

  it("Backspace logo depois de um parentese/espaco tambem apaga o digito anterior; sobre digito segue o padrao", () => {
    const { input } = setup({ value: "+55 11 91234 5678" });
    input.focus();
    input.setSelectionRange(5, 5); // depois do espaco de "(11) "
    expect(fireEvent.keyDown(input, { key: "Backspace" })).toBe(false);
    expect(onlyDigits(input.value)).toBe("1912345678");
    input.setSelectionRange(2, 2); // depois de um digito: padrao do navegador
    expect(fireEvent.keyDown(input, { key: "Backspace" })).toBe(true);
  });

  it("Delete logo antes de um separador apaga o proximo digito", () => {
    const { input } = setup({ value: "+55 11 91234 5678" });
    input.focus();
    input.setSelectionRange(3, 3); // antes do ")"
    expect(fireEvent.keyDown(input, { key: "Delete" })).toBe(false);
    expect(onlyDigits(input.value)).toBe("1112345678"); // o "9" depois do ")" saiu
  });
});

describe("PhoneInput: dica, erro e acessibilidade", () => {
  it("dica e erro ligados ao campo do numero por aria-describedby; erro com role=alert e aria-invalid", () => {
    const { input } = setup({ hint: "Só para você contatar o cliente.", error: "Número inválido para Brasil (+55)." });
    expect(screen.getByText("Só para você contatar o cliente.").id).toBe("whatsapp-hint");
    const alert = screen.getByRole("alert");
    expect(alert.textContent).toBe("Número inválido para Brasil (+55).");
    expect(alert.id).toBe("whatsapp-error");
    expect(input.getAttribute("aria-describedby")).toBe("whatsapp-hint whatsapp-error");
    expect(input.getAttribute("aria-invalid")).toBe("true");
  });

  it("sem erro: aria-invalid false e nenhum alerta", () => {
    const { input } = setup({ hint: "Dica." });
    expect(input.getAttribute("aria-invalid")).toBe("false");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});
