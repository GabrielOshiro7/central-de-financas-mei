"use client";

import { useEffect, useState, type ComponentType } from "react";
// So o TIPO: o campo (e a libphonenumber-js que ele usa) entra por import() sob demanda, fora do carregamento inicial.
import type { PhoneInputProps } from "@/components/ui/PhoneInputField";

export type { PhoneInputProps };

type Field = ComponentType<PhoneInputProps>;

let loadedField: Field | null = null;
let loading: Promise<Field> | null = null;

// Carrega o campo uma vez (o popup da agenda chama ao abrir, para o campo ja estar pronto quando o cliente for escolhido).
export function loadPhoneInput(): Promise<Field> {
  if (loadedField) return Promise.resolve(loadedField);
  loading ??= import("@/components/ui/PhoneInputField")
    .then((module) => (loadedField = module.PhoneInputField))
    .catch((error: unknown) => {
      loading = null; // falha de rede: a proxima tentativa busca de novo
      throw error;
    });
  return loading;
}

// Telefone/WhatsApp com pais, carregado sob demanda. Enquanto chega: o rotulo e um status "Carregando..." (anunciado por
// leitor de tela); se a busca falhar (rede), a mensagem e um botao "Tentar de novo". O valor do formulario nao muda por
// causa disso: sem o campo, nada e reescrito.
export function PhoneInput(props: PhoneInputProps) {
  const [Component, setComponent] = useState<Field | null>(() => loadedField);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (Component || failed) return;
    let active = true;
    loadPhoneInput().then(
      (field) => {
        if (active) setComponent(() => field);
      },
      () => {
        if (active) setFailed(true);
      }
    );
    return () => {
      active = false;
    };
  }, [Component, failed]);

  if (Component) return <Component {...props} />;

  return (
    <div>
      <span className="block text-sm font-medium text-gray-700 dark:text-neutral-300">{props.label}</span>
      {failed ? (
        <p role="alert" className="mt-1 text-sm text-red-600 dark:text-red-400">
          Não foi possível carregar o campo de telefone.{" "}
          <button type="button" onClick={() => setFailed(false)} className="font-medium underline">
            Tentar de novo
          </button>
        </p>
      ) : (
        <p role="status" className="mt-1 border border-gray-300 px-3 py-2 text-sm text-gray-600 dark:border-neutral-700 dark:text-neutral-400">
          Carregando campo de telefone…
        </p>
      )}
    </div>
  );
}
