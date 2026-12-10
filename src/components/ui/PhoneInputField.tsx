"use client";

import { useLayoutEffect, useRef, useState, type ChangeEvent, type ClipboardEvent, type KeyboardEvent } from "react";
import { FIELD_BASE_CLASS } from "@/components/FormField";
import {
  allCountryOptions,
  checkTypedPhone,
  countryOption,
  formatNationalDigits,
  initialPhoneState,
  isCountryCode,
  phoneValueFor,
  splitInternational,
  type CountryCode,
  type PhoneState,
} from "@/lib/phone/phone";
import { DEFAULT_BUSINESS_COUNTRY, MAX_NATIONAL_DIGITS, onlyDigits, type PhoneCountriesInfo } from "@/lib/phone/rules";

// Posicao do cursor logo depois do N-esimo digito do texto (o cursor "segue" os digitos quando a mascara muda).
function caretAfterDigits(text: string, digitCount: number): number {
  if (digitCount <= 0) return 0;
  let seen = 0;
  for (let index = 0; index < text.length; index++) {
    if (/\d/.test(text[index])) {
      seen++;
      if (seen === digitCount) return index + 1;
    }
  }
  return text.length;
}

type PendingCaret = number | "end" | undefined;

// Telefone/WhatsApp com PAIS: um <select> de pais (codigo +55, +81...) e o campo do numero com mascara automatica, sob UM
// rotulo. Este e o campo em si (com a libphonenumber-js, metadata "min"); quem usa importa o PhoneInput (PhoneInput.tsx),
// que o carrega sob demanda.
//
// O valor (string) e o que se salva: numero internacional legivel ("+55 11 91234 5678") quando valido; vazio ("") sem
// numero. `value` e so o valor INICIAL (para trocar o valor de fora, remonte com `key`); `onChange` so e chamado por acao do
// usuario, entao abrir e salvar sem mexer mantem o valor antigo como esta (numero antigo, sem "+", e mostrado formatado,
// mas so e reescrito se o usuario mexer). O segundo argumento de `onChange` e o problema visto enquanto digita ("Numero
// invalido para <Pais> (+codigo)." ou null); numero incompleto sai como "+<ddi><digitos>". A checagem aqui e frouxa
// ("min"): o servidor valida de novo, com o metadata rigoroso, e tem a palavra final.
//
// Opcoes do select: "Usados recentemente" (ate 5, calculado no servidor) e "Todos os paises" (ordem alfabetica, pt-BR).
export type PhoneInputProps = {
  id: string;
  // Rotulo visivel do conjunto (ex.: "WhatsApp (opcional)"); o campo do numero e o elemento rotulado.
  label: string;
  // Nome acessivel do select ("País do WhatsApp").
  countryLabel: string;
  hint?: string;
  error?: string;
  value: string;
  onChange: (value: string, problem: string | null) => void;
  phoneCountries: PhoneCountriesInfo;
  disabled?: boolean;
};

export function PhoneInputField({ id, label, countryLabel, hint, error, value, onChange, phoneCountries, disabled }: PhoneInputProps) {
  const recent = phoneCountries.recent.filter(isCountryCode).slice(0, 5);
  const defaultCountry: CountryCode = recent[0] ?? (isCountryCode(phoneCountries.businessCountry) ? phoneCountries.businessCountry : DEFAULT_BUSINESS_COUNTRY);
  const [state, setState] = useState<PhoneState>(() => initialPhoneState(value, phoneCountries.businessCountry, defaultCountry));
  const inputRef = useRef<HTMLInputElement>(null);
  const pendingCaret = useRef<PendingCaret>(undefined);

  // Depois de reformatar, devolve o cursor para junto do mesmo digito (so com o campo em foco).
  useLayoutEffect(() => {
    const input = inputRef.current;
    const target = pendingCaret.current;
    pendingCaret.current = undefined;
    if (!input || target === undefined || document.activeElement !== input) return;
    const position = target === "end" ? input.value.length : caretAfterDigits(input.value, target);
    input.setSelectionRange(position, position);
  }, [state.national]);

  const isRequired = false; // todo telefone/WhatsApp e opcional (o rotulo traz "(opcional)")
  const hintId = hint ? `${id}-hint` : undefined;
  const errorId = error ? `${id}-error` : undefined;
  const describedBy = [hintId, errorId].filter(Boolean).join(" ") || undefined;

  function apply(next: PhoneState, caret: PendingCaret) {
    pendingCaret.current = caret;
    setState(next);
    const saved = phoneValueFor(next.country, next.national);
    const check = checkTypedPhone(saved);
    onChange(saved, check.ok ? null : check.message);
  }

  function handleCountryChange(event: ChangeEvent<HTMLSelectElement>) {
    const country = event.target.value;
    if (!isCountryCode(country)) return;
    // Trocar o pais reformata o que ja foi digitado.
    apply({ country, national: formatNationalDigits(country, state.national) }, undefined);
  }

  function handleNumberChange(event: ChangeEvent<HTMLInputElement>) {
    const raw = event.target.value;
    // Numero com "+" digitado ou colado: o select muda para o pais dele e o campo fica com a parte nacional.
    if (raw.trim().startsWith("+")) {
      const split = splitInternational(raw, state.country);
      if (split) {
        apply(split, "end");
        return;
      }
    }
    const caret = event.target.selectionStart ?? raw.length;
    const digitsBeforeCaret = Math.min(onlyDigits(raw.slice(0, caret)).length, MAX_NATIONAL_DIGITS);
    apply({ country: state.country, national: formatNationalDigits(state.country, raw) }, digitsBeforeCaret);
  }

  function handlePaste(event: ClipboardEvent<HTMLInputElement>) {
    const text = event.clipboardData.getData("text");
    if (!text.trim().startsWith("+")) return; // sem "+": a insercao normal passa por handleNumberChange (letras sao descartadas)
    const split = splitInternational(text, state.country);
    if (!split) return;
    event.preventDefault();
    apply(split, "end");
  }

  // Backspace/Delete ao lado de um hifen, parentese ou espaco apaga o DIGITO vizinho (a mascara devolveria o separador e o
  // cursor ficaria preso).
  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const input = event.currentTarget;
    const start = input.selectionStart;
    if (start === null || start !== input.selectionEnd) return;
    const text = state.national;
    let index = -1;
    if (event.key === "Backspace" && start > 0 && !/\d/.test(text[start - 1])) {
      index = start - 1;
      while (index >= 0 && !/\d/.test(text[index])) index--;
    } else if (event.key === "Delete" && start < text.length && !/\d/.test(text[start])) {
      index = start;
      while (index < text.length && !/\d/.test(text[index])) index++;
      if (index >= text.length) index = -1;
    }
    if (index < 0) return;
    event.preventDefault();
    const digitIndex = onlyDigits(text.slice(0, index)).length;
    const digits = onlyDigits(text);
    const remaining = digits.slice(0, digitIndex) + digits.slice(digitIndex + 1);
    apply({ country: state.country, national: formatNationalDigits(state.country, remaining) }, digitIndex);
  }

  return (
    <div>
      <label htmlFor={id} className="block text-sm font-medium text-gray-700 dark:text-neutral-300">
        {label}
      </label>
      <div className="mt-1 flex flex-col gap-2 sm:flex-row">
        <select
          aria-label={countryLabel}
          value={state.country}
          onChange={handleCountryChange}
          disabled={disabled}
          className={`${FIELD_BASE_CLASS} sm:w-52 sm:shrink-0`}
        >
          {recent.length > 0 && (
            <optgroup label="Usados recentemente">
              {recent.map((code) => (
                <option key={`recent-${code}`} value={code}>
                  {countryOption(code).label}
                </option>
              ))}
            </optgroup>
          )}
          <optgroup label="Todos os países">
            {allCountryOptions().map((option) => (
              <option key={option.code} value={option.code}>
                {option.label}
              </option>
            ))}
          </optgroup>
        </select>
        <input
          ref={inputRef}
          id={id}
          type="tel"
          inputMode="tel"
          autoComplete="off"
          value={state.national}
          onChange={handleNumberChange}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          disabled={disabled}
          aria-describedby={describedBy}
          aria-required={isRequired}
          aria-invalid={Boolean(error)}
          className={`${FIELD_BASE_CLASS} min-w-0 flex-1`}
        />
      </div>
      {hint && (
        <p id={hintId} className="mt-1 text-xs text-gray-500 dark:text-neutral-400">
          {hint}
        </p>
      )}
      {error && (
        <p id={errorId} role="alert" className="mt-1 text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
    </div>
  );
}
