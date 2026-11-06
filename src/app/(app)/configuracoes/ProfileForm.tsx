"use client";

import { useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { FormField } from "@/components/FormField";
import { SubmitButton } from "@/components/SubmitButton";
import { profileSchema } from "@/lib/validation/auth";
import { useEnterToNextField } from "@/components/forms/useEnterToNextField";

export function ProfileForm({ user }: { user: { name: string; email: string } }) {
  const enterNav = useEnterToNextField<HTMLFormElement>();
  const router = useRouter();
  const [name, setName] = useState(user.name);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending) return; // guarda contra envio duplo (Enter repetido / duplo clique)
    setError(null);
    setMessage(null);

    const parsed = profileSchema.safeParse({ name });
    if (!parsed.success) {
      setError(parsed.error.issues[0]?.message ?? "Dados inválidos.");
      return;
    }

    setPending(true);
    try {
      const res = await fetch("/api/account/profile", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(parsed.data),
      });
      const result = await res.json();
      if (!res.ok) {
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

  return (
    <form {...enterNav}
      onSubmit={handleSubmit}
      className="flex flex-col gap-4 border border-gray-200 bg-white p-6 dark:border-neutral-800 dark:bg-neutral-900"
    >
      <h2 className="text-sm font-semibold text-gray-900 dark:text-neutral-100">Perfil</h2>

      <FormField
        id="name"
        label="Nome"
        value={name}
        maxLength={100}
        onChange={(e) => setName(e.target.value)}
      />
      <div>
        <FormField
          id="email"
          label="E-mail"
          type="email"
          value={user.email}
          readOnly
          aria-describedby="email-hint"
        />
        <p id="email-hint" className="mt-1 text-xs text-gray-500 dark:text-neutral-400">
          Por segurança, o e-mail da conta não pode ser alterado por aqui.
        </p>
      </div>

      {error && (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
      {message && <p className="text-sm text-emerald-600 dark:text-emerald-400">{message}</p>}

      <SubmitButton pending={pending} pendingText="Salvando...">
        Salvar
      </SubmitButton>
    </form>
  );
}
