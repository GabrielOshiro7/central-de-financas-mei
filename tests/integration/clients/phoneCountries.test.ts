import { describe, it, expect, afterAll } from "vitest";
import { prisma } from "@/lib/db";
import { getPhoneCountries } from "@/lib/clients/phoneCountries";
import { listClients } from "@/lib/clients/queries";
import { searchClientsForPicker } from "@/lib/clients/picker";

// Paises do Telefone/WhatsApp (PhoneInput): "usados recentemente" calculado no SERVIDOR a partir dos clientes da empresa
// (numeros salvos com "+", ordenados pelo updatedAt do cliente, desc; paises distintos; ate 5; sem nenhum, o pais da
// empresa). So codigos de pais vao ao navegador. A busca por telefone continua funcionando com os valores novos ("+55 ...").
const createdUserIds: string[] = [];

async function newBusiness(label: string, country = "JP") {
  const user = await prisma.user.create({
    data: { name: `Teste PC ${label}`, email: `pc-${label}-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`, passwordHash: "x" },
  });
  createdUserIds.push(user.id);
  return (await prisma.business.create({ data: { userId: user.id, name: `Empresa PC ${label}`, currency: "BRL", country } })).id;
}

const at = (minutesAgo: number) => new Date(Date.now() - minutesAgo * 60_000);

afterAll(async () => {
  const businesses = await prisma.business.findMany({ where: { userId: { in: createdUserIds } }, select: { id: true } });
  const ids = businesses.map((b) => b.id);
  await prisma.client.deleteMany({ where: { businessId: { in: ids } } });
  await prisma.business.deleteMany({ where: { id: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
});

describe("getPhoneCountries: usados recentemente", () => {
  it("do cliente alterado mais recentemente para o mais antigo, paises distintos, ate 5", async () => {
    const businessId = await newBusiness("ordem");
    await prisma.client.createMany({
      data: [
        { businessId, name: "C1 Italia", whatsapp: "+39 06 1234 5678", updatedAt: at(10) },
        { businessId, name: "C2 Brasil", whatsapp: "+55 11 91234 5678", updatedAt: at(1) }, // o mais recente
        { businessId, name: "C3 Japao", phone: "+81 90 1234 5678", updatedAt: at(2) },
        { businessId, name: "C4 Brasil de novo", whatsapp: "+55 21 91234 5678", updatedAt: at(3) }, // pais repetido: conta uma vez
        { businessId, name: "C5 EUA", phone: "+1 202 555 0123", updatedAt: at(4) },
        { businessId, name: "C6 Portugal", whatsapp: "+351 912 345 678", updatedAt: at(5) },
        { businessId, name: "C7 Espanha", whatsapp: "+34 612 345 678", updatedAt: at(6) },
        { businessId, name: "C8 Franca", whatsapp: "+33 6 12 34 56 78", updatedAt: at(7) }, // 7o pais distinto: fica de fora
      ],
    });
    // C1 (Italia, 10 min) vem depois de todos; com o limite de 5, so entram os 5 mais recentes.
    expect(await getPhoneCountries(businessId, "JP")).toEqual({ recent: ["BR", "JP", "US", "PT", "ES"], businessCountry: "JP" });
  });

  it("ignora numeros sem + (antigos), vazios e de outra empresa", async () => {
    const businessId = await newBusiness("antigos");
    const outra = await newBusiness("outra");
    await prisma.client.createMany({
      data: [
        { businessId, name: "Antigo", whatsapp: "090-1234-5678", updatedAt: at(1) },
        { businessId, name: "Sem contato", updatedAt: at(2) },
        { businessId, name: "Com italia", phone: "+39 06 1234 5678", updatedAt: at(3) },
        { businessId: outra, name: "Outra empresa", whatsapp: "+55 11 91234 5678", updatedAt: at(0) },
      ],
    });
    expect((await getPhoneCountries(businessId, "JP")).recent).toEqual(["IT"]);
  });

  it("dentro de um cliente, o WhatsApp vem antes do telefone", async () => {
    const businessId = await newBusiness("ordem-campos");
    await prisma.client.create({ data: { businessId, name: "Dois numeros", phone: "+81 90 1234 5678", whatsapp: "+55 11 91234 5678" } });
    expect((await getPhoneCountries(businessId, "JP")).recent).toEqual(["BR", "JP"]);
  });

  it("sem nenhum numero com +: o pais da empresa", async () => {
    const businessId = await newBusiness("vazio", "BR");
    expect(await getPhoneCountries(businessId, "BR")).toEqual({ recent: ["BR"], businessCountry: "BR" });
    await prisma.client.create({ data: { businessId, name: "So antigo", whatsapp: "(11) 91234-5678" } });
    expect((await getPhoneCountries(businessId, "BR")).recent).toEqual(["BR"]);
  });

  it("pais da empresa desconhecido pela biblioteca cai no padrao (JP)", async () => {
    const businessId = await newBusiness("pais-estranho", "ZZ");
    expect(await getPhoneCountries(businessId, "ZZ")).toEqual({ recent: ["JP"], businessCountry: "JP" });
  });

  it("a resposta tem SO codigos de pais: nenhum numero de telefone", async () => {
    const businessId = await newBusiness("sem-numeros");
    await prisma.client.createMany({
      data: [
        { businessId, name: "A", whatsapp: "+55 11 91234 5678" },
        { businessId, name: "B", phone: "+81 90 1234 5678" },
      ],
    });
    const json = JSON.stringify(await getPhoneCountries(businessId, "JP"));
    expect(json).toMatch(/^\{"recent":\["[A-Z]{2}"(,"[A-Z]{2}")*\],"businessCountry":"[A-Z]{2}"\}$/);
    expect(json).not.toMatch(/\d/); // nem um digito
  });
});

describe("busca por telefone com os valores novos (+codigo)", () => {
  it("'91234' acha '+55 11 91234 5678' na busca do picker e na lista de clientes; outra empresa nao aparece", async () => {
    const businessId = await newBusiness("busca");
    const outra = await newBusiness("busca-outra");
    await prisma.client.createMany({
      data: [
        { businessId, name: "Gil Internacional", whatsapp: "+55 11 91234 5678" },
        { businessId, name: "Hana Japao", phone: "+81 90 7777 6666" },
        { businessId, name: "Ivo Sem Contato" },
        { businessId: outra, name: "Outra Empresa", whatsapp: "+55 11 91234 5678" },
      ],
    });
    const names = (list: { name: string }[]) => list.map((c) => c.name).sort();
    expect(names(await searchClientsForPicker(businessId, "91234"))).toEqual(["Gil Internacional"]);
    expect(names(await searchClientsForPicker(businessId, "(11) 91234"))).toEqual(["Gil Internacional"]);
    expect(names(await searchClientsForPicker(businessId, "+81 90"))).toEqual(["Hana Japao"]);
    expect(names((await listClients(businessId, { status: "ALL", search: "91234", pageSize: 50 })).items)).toEqual(["Gil Internacional"]);
    expect(names((await listClients(businessId, { status: "ALL", search: "7777", pageSize: 50 })).items)).toEqual(["Hana Japao"]);
  });
});
