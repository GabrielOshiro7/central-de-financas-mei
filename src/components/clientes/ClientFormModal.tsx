"use client";

import { useId, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import type { ClientType } from "@prisma/client";
import { FormField } from "@/components/FormField";
import { SensitiveDataNotice } from "@/components/SensitiveDataNotice";
import { SubmitButton } from "@/components/SubmitButton";
import { PhoneInput } from "@/components/ui/PhoneInput";
import { CLIENT_CONTACT_MAX_LENGTH, CLIENT_CONTACT_TOO_LONG, CLIENT_TYPE_OPTIONS } from "@/lib/clients/options";
import type { PhoneCountriesInfo } from "@/lib/phone/rules";
import { useEnterToNextField } from "@/components/forms/useEnterToNextField";
import { useDialogFocus } from "@/components/useDialogFocus";

export type ClientFormInitial = {
  id: string;
  name: string;
  tradeName: string;
  clientType: ClientType;
  document: string;
  phone: string;
  whatsapp: string;
  email: string;
  addressLine: string;
  city: string;
  state: string;
  country: string;
  notes: string;
};

// Cliente salvo, devolvido a quem abriu o modal (ex.: a escolha de cliente da
// Agenda seleciona o recem-criado).
export type SavedClient = { id: string; name: string; tradeName: string; whatsapp: string };

// Cadastro/edicao de cliente (Etapa 6). So `name` e obrigatorio - o restante
// e deliberadamente opcional (nao assume CPF/CNPJ nem formato de telefone de
// nenhum pais especifico, ver clientSchema).
//
// Compartilhado pela pagina Clientes e pela Agenda (ClientPicker). Os props
// opcionais abaixo existem so para a Agenda e nao mudam o uso na pagina
// Clientes: `initialName` pre-preenche o Nome de um cliente NOVO (so vale na
// montagem - quem usa monta o modal ao abrir), `autoFocusName` poe o foco no
// Nome e `refreshOnSave={false}` evita o router.refresh() (a Agenda nao
// mostra a lista de clientes).
export function ClientFormModal({
  open,
  onClose,
  initial,
  onSaved,
  initialName,
  autoFocusName = false,
  refreshOnSave = true,
  phoneCountries,
}: {
  open: boolean;
  onClose: () => void;
  initial?: ClientFormInitial | null;
  onSaved?: (client: SavedClient) => void;
  initialName?: string;
  autoFocusName?: boolean;
  refreshOnSave?: boolean;
  // Paises do Telefone/WhatsApp (usados por ultimo + pais da empresa), calculados no servidor.
  phoneCountries: PhoneCountriesInfo;
}) {
  const enterNav = useEnterToNextField<HTMLFormElement>();
  const router = useRouter();
  const titleId = useId();
  const isEditing = Boolean(initial);

  const [name, setName] = useState(initial?.name ?? initialName ?? "");
  const [tradeName, setTradeName] = useState(initial?.tradeName ?? "");
  const [clientType, setClientType] = useState<ClientType>(initial?.clientType ?? "PESSOA_FISICA");
  const [document, setDocument] = useState(initial?.document ?? "");
  const [phone, setPhone] = useState(initial?.phone ?? "");
  const [whatsapp, setWhatsapp] = useState(initial?.whatsapp ?? "");
  const [email, setEmail] = useState(initial?.email ?? "");
  const [addressLine, setAddressLine] = useState(initial?.addressLine ?? "");
  const [city, setCity] = useState(initial?.city ?? "");
  const [state, setState] = useState(initial?.state ?? "");
  const [country, setCountry] = useState(initial?.country ?? "");
  const [notes, setNotes] = useState(initial?.notes ?? "");
  const [error, setError] = useState<string | null>(null);
  // Erro de numero invalido, mostrado junto do campo (Telefone/WhatsApp): do envio ou do servidor.
  const [phoneError, setPhoneError] = useState<string | undefined>();
  const [whatsappError, setWhatsappError] = useState<string | undefined>();
  // Problema que o proprio campo viu no que foi digitado (so existe depois de o usuario mexer).
  const [phoneProblem, setPhoneProblem] = useState<string | null>(null);
  const [whatsappProblem, setWhatsappProblem] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  // Foco do dialogo (WCAG 2.1.2 / 2.4.3): entra ao abrir, Tab preso, Esc fecha, volta ao botao de origem.
  const dialogRef = useDialogFocus<HTMLDivElement>(open, pending ? undefined : handleClose);

  if (!open) return null;

  function reset() {
    setName("");
    setTradeName("");
    setClientType("PESSOA_FISICA");
    setDocument("");
    setPhone("");
    setWhatsapp("");
    setEmail("");
    setAddressLine("");
    setCity("");
    setState("");
    setCountry("");
    setNotes("");
    setError(null);
    setPhoneError(undefined);
    setWhatsappError(undefined);
    setPhoneProblem(null);
    setWhatsappProblem(null);
  }

  // `document` aqui e o campo "Documento" do cadastro: o do navegador vem por globalThis.
  function focusField(id: "phone" | "whatsapp") {
    globalThis.document.getElementById(id)?.focus();
  }

  function handleClose() {
    if (!isEditing) reset();
    onClose();
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return; // guarda contra envio duplo (Enter repetido / duplo clique)
    setError(null);
    setPhoneError(undefined);
    setWhatsappError(undefined);

    if (!name.trim()) {
      setError("Digite o nome do cliente.");
      return;
    }
    // O maxLength dos campos barra a digitacao; isto cobre colar/preencher por script (o backend recusa igual).
    if (phone.trim().length > CLIENT_CONTACT_MAX_LENGTH || whatsapp.trim().length > CLIENT_CONTACT_MAX_LENGTH) {
      setError(CLIENT_CONTACT_TOO_LONG);
      return;
    }
    // Numero digitado que o campo ja sabe ser invalido: nem envia. O servidor confere de novo (regra rigorosa).
    if (phoneProblem || whatsappProblem) {
      setPhoneError(phoneProblem ?? undefined);
      setWhatsappError(whatsappProblem ?? undefined);
      focusField(phoneProblem ? "phone" : "whatsapp");
      return;
    }

    setPending(true);
    try {
      const url = isEditing ? `/api/clientes/${initial!.id}` : "/api/clientes";
      const payload = {
        name,
        tradeName: tradeName || undefined,
        clientType,
        document: document || undefined,
        phone: phone || undefined,
        whatsapp: whatsapp || undefined,
        email: email || undefined,
        addressLine: addressLine || undefined,
        city: city || undefined,
        state: state || undefined,
        country: country || undefined,
        notes: notes || undefined,
      };

      const res = await fetch(url, {
        method: isEditing ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const result = await res.json();
      if (!res.ok) {
        const message: string = result.error ?? "Não foi possível salvar o cliente.";
        // Numero recusado pelo servidor: a mensagem fica junto do campo; o que foi digitado continua la.
        if (result.field === "phone") {
          setPhoneError(message);
          focusField("phone");
        } else if (result.field === "whatsapp") {
          setWhatsappError(message);
          focusField("whatsapp");
        } else {
          setError(message);
        }
        return;
      }
      const saved: SavedClient = { id: isEditing ? initial!.id : result.id, name: name.trim(), tradeName: tradeName.trim(), whatsapp: whatsapp.trim() };
      if (!isEditing) reset();
      onSaved?.(saved);
      if (refreshOnSave) router.refresh();
      onClose();
    } catch {
      setError("Erro de conexão. Tente novamente.");
    } finally {
      setPending(false);
    }
  }

  return (
    // O fundo so fecha se o clique foi NO fundo (event.target === event.currentTarget): um clique que sobe de um
    // elemento filho - ou de um modal aberto por cima, via portal - nao fecha este.
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
      onClick={(event) => {
        if (event.target === event.currentTarget) handleClose();
      }}
    >
      <div
        role="dialog"
        ref={dialogRef}
        aria-modal="true"
        aria-labelledby={titleId}
        className="max-h-[90vh] w-full max-w-md overflow-y-auto bg-white p-6 shadow-lg dark:bg-neutral-900"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id={titleId} className="text-sm font-semibold text-gray-900 dark:text-neutral-100">
          {isEditing ? "Editar cliente" : "Novo cliente"}
        </h2>

        <form {...enterNav} onSubmit={handleSubmit} className="mt-4 flex flex-col gap-4" noValidate>
          <FormField
            id="name"
            label="Nome"
            placeholder="Ex.: João Silva"
            value={name}
            onChange={(e) => setName(e.target.value)}
            autoFocus={autoFocusName}
          />

          <FormField
            id="tradeName"
            label="Nome fantasia (opcional)"
            value={tradeName}
            onChange={(e) => setTradeName(e.target.value)}
          />

          <div>
            <label htmlFor="clientType" className="mb-1 block text-sm font-medium text-gray-700 dark:text-neutral-300">
              Tipo
            </label>
            <select
              id="clientType"
              value={clientType}
              onChange={(e) => setClientType(e.target.value as ClientType)}
              className="w-full border border-gray-300 px-3 py-2 text-sm text-gray-900 outline-none focus:border-gray-500 focus:ring-1 focus:ring-gray-500 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100"
            >
              {CLIENT_TYPE_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <FormField
            id="document"
            label="Documento (CPF/CNPJ/outro, opcional)"
            hint="Usado apenas para você identificar e buscar o cliente nas suas vendas."
            value={document}
            onChange={(e) => setDocument(e.target.value)}
          />

          <PhoneInput
            id="phone"
            label="Telefone (opcional)"
            countryLabel="País do telefone"
            hint="Só para você contatar o cliente; o sistema não envia mensagens."
            value={phone}
            onChange={(next, problem) => {
              setPhone(next);
              setPhoneProblem(problem);
              setPhoneError(undefined);
            }}
            error={phoneError}
            phoneCountries={phoneCountries}
          />

          <PhoneInput
            id="whatsapp"
            label="WhatsApp (opcional)"
            countryLabel="País do WhatsApp"
            hint="Só para você contatar o cliente."
            value={whatsapp}
            onChange={(next, problem) => {
              setWhatsapp(next);
              setWhatsappProblem(problem);
              setWhatsappError(undefined);
            }}
            error={whatsappError}
            phoneCountries={phoneCountries}
          />

          <FormField id="email" label="E-mail (opcional)" hint="Só para você contatar o cliente; o sistema não envia e-mails a ele." type="email" value={email} onChange={(e) => setEmail(e.target.value)} />

          <FormField
            id="addressLine"
            label="Endereço (opcional)"
            hint="Guardado só como registro do cliente."
            value={addressLine}
            onChange={(e) => setAddressLine(e.target.value)}
          />

          <div className="flex gap-3">
            <div className="flex-1">
              <FormField id="city" label="Cidade (opcional)" value={city} onChange={(e) => setCity(e.target.value)} />
            </div>
            <div className="flex-1">
              <FormField id="state" label="Estado/Província (opcional)" value={state} onChange={(e) => setState(e.target.value)} />
            </div>
          </div>

          <FormField id="country" label="País (opcional)" value={country} onChange={(e) => setCountry(e.target.value)} />

          <div>
            <label htmlFor="notes" className="mb-1 block text-sm font-medium text-gray-700 dark:text-neutral-300">
              Observações (opcional)
            </label>
            <textarea
              id="notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={2}
              className="w-full border border-gray-300 px-3 py-2 text-sm text-gray-900 outline-none focus:border-gray-500 focus:ring-1 focus:ring-gray-500 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-100"
            />
            <SensitiveDataNotice />
          </div>

          {error && (
            <p role="alert" className="text-sm text-red-600 dark:text-red-400">
              {error}
            </p>
          )}

          <div className="flex gap-3">
            <button
              type="button"
              onClick={handleClose}
              className="flex-1 border border-gray-300 px-4 py-2 text-sm font-medium text-gray-700 transition hover:bg-gray-100 dark:border-neutral-700 dark:text-neutral-300 dark:hover:bg-neutral-800"
            >
              Cancelar
            </button>
            <div className="flex-1">
              <SubmitButton pending={pending} pendingText="Salvando...">
                Salvar
              </SubmitButton>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
