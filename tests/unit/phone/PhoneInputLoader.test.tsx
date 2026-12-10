// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

// O PhoneInput carrega o campo (e a biblioteca) sob demanda: enquanto isso, rotulo + status acessivel; se a busca falhar,
// alerta com "Tentar de novo". Nada do valor do formulario e reescrito nesse meio tempo.
const props = { id: "whatsapp", label: "WhatsApp (opcional)", countryLabel: "País do WhatsApp", value: "", phoneCountries: { recent: ["BR"], businessCountry: "JP" } };

afterEach(() => {
  cleanup();
  vi.resetModules();
  vi.doUnmock("@/components/ui/PhoneInputField");
});

describe("PhoneInput: carregamento sob demanda", () => {
  it("mostra o rotulo e um status 'Carregando...' e depois o campo, sem chamar onChange", async () => {
    const { PhoneInput } = await import("@/components/ui/PhoneInput");
    const onChange = vi.fn();
    render(<PhoneInput {...props} onChange={onChange} />);
    expect(screen.getByRole("status").textContent).toBe("Carregando campo de telefone…");
    expect(screen.getByText("WhatsApp (opcional)")).toBeTruthy();
    expect(await screen.findByLabelText("País do WhatsApp", {}, { timeout: 4000 })).toBeTruthy();
    expect(screen.getByLabelText("WhatsApp (opcional)").getAttribute("type")).toBe("tel");
    expect(screen.queryByRole("status")).toBeNull();
    expect(onChange).not.toHaveBeenCalled();
  });

  it("se a busca do campo falhar: alerta com 'Tentar de novo', que busca outra vez", async () => {
    let attempts = 0;
    const FakeField = () => <p>campo carregado</p>;
    vi.doMock("@/components/ui/PhoneInputField", () => ({
      get PhoneInputField() {
        attempts++;
        if (attempts === 1) throw new Error("falha de rede (simulada)");
        return FakeField;
      },
    }));
    const { PhoneInput } = await import("@/components/ui/PhoneInput");
    render(<PhoneInput {...props} onChange={() => {}} />);
    expect((await screen.findByRole("alert")).textContent).toContain("Não foi possível carregar o campo de telefone.");
    fireEvent.click(screen.getByRole("button", { name: "Tentar de novo" }));
    expect(await screen.findByText("campo carregado")).toBeTruthy();
  });
});
