"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import type { Currency, YearsInBusiness } from "@prisma/client";
import { FormField } from "@/components/FormField";
import { MoneyField } from "@/components/MoneyInput";
import { SubmitButton } from "@/components/SubmitButton";
import { ReauthModal } from "@/components/ReauthModal";
import { ChoiceButton } from "@/components/onboarding/ChoiceButton";
import { CURRENCY_OPTIONS, YEARS_IN_BUSINESS_OPTIONS } from "@/lib/onboarding/options";
import type { z } from "zod";
import { businessEditSchema } from "@/lib/onboarding/schema";
import { useEnterToNextField } from "@/components/forms/useEnterToNextField";

type BusinessEditInput = z.infer<typeof businessEditSchema>;

// Props em forma serializavel - nunca o objeto Business do Prisma direto,
// que carrega um Decimal (nao suportado ao cruzar a fronteira server/client).
export type EmpresaFormData = {
  name: string;
  yearsInBusiness: YearsInBusiness | null;
  employeeCount: number | null;
  currency: Currency | null;
  averageMonthlyRevenue: string;
};

export function EmpresaForm({
  business,
  currencyLocked = false,
}: {
  business: EmpresaFormData;
  currencyLocked?: boolean;
}) {
  const enterNav = useEnterToNextField<HTMLFormElement>();
  const router = useRouter();
  const [name, setName] = useState(business.name ?? "");
  const [yearsInBusiness, setYearsInBusiness] = useState(business.yearsInBusiness);
  const [employeeCount, setEmployeeCount] = useState(String(business.employeeCount ?? ""));
  const [currency, setCurrency] = useState(business.currency);
  const [averageMonthlyRevenue, setAverageMonthlyRevenue] = useState(
    business.averageMonthlyRevenue
  );
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  // Fica true quando o servidor recusa por falta de sessao elevada (403
  // REAUTH_REQUIRED): abre o modal de senha e, ao confirmar, o mesmo envio e
  // refeito sozinho (mesmo padrao de TransactionTable).
  const [needsReauth, setNeedsReauth] = useState(false);
  const [pendingPayload, setPendingPayload] = useState<BusinessEditInput | null>(null);

  async function save(data: BusinessEditInput) {
    setPending(true);
    try {
      const res = await fetch("/api/business", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(data),
      });
      const result = await res.json().catch(() => ({}));
      if (!res.ok) {
        if (res.status === 403 && result.error === "REAUTH_REQUIRED") {
          setPendingPayload(data);
          setNeedsReauth(true);
          return;
        }
        setError(result.error ?? "Não foi possível salvar.");
        return;
      }
      setMessage("Dados atualizados com sucesso.");
      router.refresh();
    } catch {
      setError("Erro de conexão. Tente novamente.");
    } finally {
      setPending(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return; // guarda contra envio duplo (Enter repetido / duplo clique)
    setError(null);
    setMessage(null);

    const payload = {
      name,
      // Opcionais (so informacao de perfil): em branco, nao sao enviados e ficam como "nao informado".
      yearsInBusiness: yearsInBusiness ?? undefined,
      employeeCount: employeeCount ? Number(employeeCount) : undefined,
      currency,
      averageMonthlyRevenue: averageMonthlyRevenue ? Number(averageMonthlyRevenue) : undefined,
    };

    const parsed = businessEditSchema.safeParse(payload);
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Dados inválidos.");
      return;
    }

    await save(parsed.data);
  }

  async function handleReauthConfirmed() {
    setNeedsReauth(false);
    const data = pendingPayload;
    setPendingPayload(null);
    if (data) await save(data);
  }

  return (
    <>
      <form {...enterNav}
        onSubmit={handleSubmit}
        className="flex flex-col gap-4 border border-gray-200 bg-white p-6 dark:border-neutral-800 dark:bg-neutral-900"
      >
        <h2 className="text-sm font-semibold text-gray-900 dark:text-neutral-100">Editar dados</h2>

          {/* id="businessName" (nao "name") - Etapa 5.1: esta secao agora convive
              na mesma pagina com ProfileForm, que ja usa id="name" pro nome do
              usuario. Dois inputs com o mesmo id quebra a associacao label[for],
              entao o id precisa ser unico na pagina mesmo com o texto do label
              continuando "Nome da empresa". */}
          <FormField id="businessName" label="Nome da empresa" value={name} onChange={(e) => setName(e.target.value)} />

        <div>
          <span className="mb-2 block text-sm font-medium text-gray-700 dark:text-neutral-300">
            Há quanto tempo sua empresa existe? (opcional)
          </span>
          <div className="flex flex-col gap-2">
            {YEARS_IN_BUSINESS_OPTIONS.map((opt) => (
              <ChoiceButton
                key={opt.value}
                selected={yearsInBusiness === opt.value}
                onClick={() => setYearsInBusiness(opt.value)}
              >
                {opt.label}
              </ChoiceButton>
            ))}
            <ChoiceButton selected={yearsInBusiness === null} onClick={() => setYearsInBusiness(null)}>
              Prefiro não informar
            </ChoiceButton>
          </div>
        </div>

        <FormField
          id="employeeCount"
          label="Número de pessoas (opcional)"
          type="number"
          min={1}
          step={1}
          value={employeeCount}
          onChange={(e) => setEmployeeCount(e.target.value)}
        />

        <div>
          <span className="mb-2 block text-sm font-medium text-gray-700 dark:text-neutral-300">Moeda</span>
          <div className="flex gap-2">
            {CURRENCY_OPTIONS.map((opt) => (
              <div key={opt.value} className="flex-1">
                <ChoiceButton
                  key={opt.value}
                  selected={yearsInBusiness === opt.value}
                  onClick={() => setYearsInBusiness(opt.value)}
                >
                  {opt.label}
                </ChoiceButton>
              ))}
            </div>
          </div>

          <FormField
            id="employeeCount"
            label="Número de pessoas"
            type="number"
            min={1}
            step={1}
            value={employeeCount}
            onChange={(e) => setEmployeeCount(e.target.value)}
          />

          <div>
            <span className="mb-2 block text-sm font-medium text-gray-700 dark:text-neutral-300">Moeda</span>
            <div className="flex gap-2">
              {CURRENCY_OPTIONS.map((opt) => (
                <div key={opt.value} className="flex-1">
                  <ChoiceButton
                    selected={currency === opt.value}
                    onClick={() => setCurrency(opt.value)}
                    disabled={currencyLocked}
                  >
                    <span className="block text-center">
                      {opt.symbol} {opt.value}
                    </span>
                  </ChoiceButton>
                </div>
              ))}
            </div>
            {currencyLocked && (
              <p className="mt-2 text-xs text-gray-400 dark:text-neutral-500">
                A moeda não pode ser alterada porque esta empresa já tem lançamentos financeiros
                registrados.
              </p>
            )}
          </div>

          <div>
            <MoneyField
              id="averageMonthlyRevenue"
              label="Faturamento médio mensal"
              currency={currency}
              value={averageMonthlyRevenue}
              onChange={setAverageMonthlyRevenue}
            />
            <p className="mt-2 text-xs text-gray-400 dark:text-neutral-500">
              Esse valor é só informação de perfil — não entra nos cálculos do dashboard.
            </p>
          </div>

          {error && (
            <p role="alert" className="text-sm text-red-600 dark:text-red-400">
              {error}
            </p>
          )}
          {message && <p className="text-sm text-emerald-600 dark:text-emerald-400">{message}</p>}

        <div>
          <MoneyField
            id="averageMonthlyRevenue"
            label="Faturamento médio mensal (opcional)"
            currency={currency}
            value={averageMonthlyRevenue}
            onChange={setAverageMonthlyRevenue}
          />
          <p className="mt-2 text-xs text-gray-400 dark:text-neutral-500">
            Esse valor é só informação de perfil — não entra nos cálculos do dashboard.
          </p>
        </div>

        {error && (
          <p role="alert" className="text-sm text-red-600 dark:text-red-400">
            {error}
          </p>
        )}
        {message && <p className="text-sm text-emerald-600 dark:text-emerald-400">{message}</p>}

        <SubmitButton pending={pending} pendingText="Salvando...">
          Salvar alterações
        </SubmitButton>
      </form>
      <ReauthModal
        open={needsReauth}
        actionLabel="alterar os dados da empresa"
        onConfirmed={handleReauthConfirmed}
        onCancel={() => {
          setNeedsReauth(false);
          setPendingPayload(null);
        }}
      />
    </>
  );
}
