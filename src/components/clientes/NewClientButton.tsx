"use client";

import { useState } from "react";
import { ClientFormModal } from "@/components/clientes/ClientFormModal";
import { CREATE_BUTTON_CLASS, CreateButtonContent } from "@/components/CreateButton";
import type { PhoneCountriesInfo } from "@/lib/phone/rules";

export function NewClientButton({ phoneCountries }: { phoneCountries: PhoneCountriesInfo }) {
  const [open, setOpen] = useState(false);

  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        className={CREATE_BUTTON_CLASS}
      >
        <CreateButtonContent label="Novo cliente" />
      </button>

      <ClientFormModal open={open} onClose={() => setOpen(false)} phoneCountries={phoneCountries} />
    </>
  );
}
