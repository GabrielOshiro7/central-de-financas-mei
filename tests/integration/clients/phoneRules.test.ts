import { describe, it, expect, afterAll, vi } from "vitest";
import { prisma } from "@/lib/db";
import { POST as createClientRoute } from "@/app/api/clientes/route";
import { PATCH as updateClientRoute } from "@/app/api/clientes/[id]/route";
import { POST as createAppointmentRoute } from "@/app/api/agenda/route";

// Validacao do telefone NO SERVIDOR (metadata rigoroso), nas rotas: so o que MUDA em relacao ao salvo e validado; a recusa
// diz o campo (`field`), para a mensagem aparecer junto dele.
const session = vi.hoisted(() => ({ user: null as null | { id: string; name: string; email: string } }));
vi.mock("@/lib/auth/cookies", () => ({ getCurrentUser: async () => session.user }));

const createdUserIds: string[] = [];
const invalidBR = "Número inválido para Brasil (+55).";
const invalidJP = "Número inválido para Japão (+81).";

async function newBusiness(label: string) {
  const user = await prisma.user.create({
    data: { name: `Teste PR ${label}`, email: `pr-${label}-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`, passwordHash: "x" },
  });
  createdUserIds.push(user.id);
  const business = await prisma.business.create({ data: { userId: user.id, onboardingCompleted: true, name: `Empresa PR ${label}`, currency: "JPY", country: "JP", timezone: "Asia/Tokyo" } });
  session.user = { id: user.id, name: user.name, email: user.email };
  return business.id;
}

const json = (body: unknown, method = "POST") => new Request("http://test/api", { method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
const base = (name: string) => ({ name, clientType: "PESSOA_FISICA" });
const create = async (body: unknown) => {
  const res = await createClientRoute(json(body), {});
  return { status: res.status, body: await res.json() };
};
const update = async (id: string, body: unknown) => {
  const res = await updateClientRoute(json(body, "PATCH"), { params: Promise.resolve({ id }) } as never);
  return { status: res.status, body: await res.json() };
};
const stored = (id: string) => prisma.client.findUniqueOrThrow({ where: { id } });

afterAll(async () => {
  const businesses = await prisma.business.findMany({ where: { userId: { in: createdUserIds } }, select: { id: true } });
  const ids = businesses.map((b) => b.id);
  await prisma.appointment.deleteMany({ where: { businessId: { in: ids } } });
  await prisma.client.deleteMany({ where: { businessId: { in: ids } } });
  await prisma.business.deleteMany({ where: { id: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
});

describe("POST /api/clientes", () => {
  it("numero que nao existe e recusado com o campo; nada e criado", async () => {
    const businessId = await newBusiness("criar");
    expect(await create({ ...base("A"), whatsapp: "+55 1112345678" })).toEqual({ status: 400, body: { error: invalidBR, field: "whatsapp" } });
    expect(await create({ ...base("B"), phone: "+81 90 1234 567" })).toEqual({ status: 400, body: { error: invalidJP, field: "phone" } });
    expect(await prisma.client.count({ where: { businessId } })).toBe(0);
  });

  it("valido, vazio e antigo (sem +) sao aceitos", async () => {
    await newBusiness("aceitos");
    expect((await create({ ...base("C"), whatsapp: "+55 11 91234 5678" })).status).toBe(201);
    expect((await create(base("D"))).status).toBe(201);
    expect((await create({ ...base("E"), phone: "090-1234" })).status).toBe(201);
  });
});

describe("PATCH /api/clientes/[id]: so o que mudou e validado", () => {
  it("cliente com numero antigo invalido: editar so o nome salva e nao altera o numero", async () => {
    const businessId = await newBusiness("editar");
    const client = await prisma.client.create({ data: { businessId, name: "Antigo", whatsapp: "090123456789", phone: "+55 11 1234" } });
    const res = await update(client.id, { ...base("Antigo Renomeado"), whatsapp: "090123456789", phone: "+55 11 1234" });
    expect(res.status).toBe(200);
    const after = await stored(client.id);
    expect([after.name, after.whatsapp, after.phone]).toEqual(["Antigo Renomeado", "090123456789", "+55 11 1234"]);
  });

  it("mudar para um numero invalido e recusado e nada muda; mudar para um valido salva", async () => {
    const businessId = await newBusiness("mudar");
    const client = await prisma.client.create({ data: { businessId, name: "F", whatsapp: "+55 11 91234 5678" } });
    expect(await update(client.id, { ...base("F novo"), whatsapp: "+55 1112345678" })).toEqual({ status: 400, body: { error: invalidBR, field: "whatsapp" } });
    const untouched = await stored(client.id);
    expect([untouched.name, untouched.whatsapp]).toEqual(["F", "+55 11 91234 5678"]);
    expect((await update(client.id, { ...base("F"), whatsapp: "+81 90 1234 5678" })).status).toBe(200);
    expect((await stored(client.id)).whatsapp).toBe("+81 90 1234 5678");
  });
});

describe("POST /api/agenda: clientWhatsapp", () => {
  const appointment = (clientId: string, clientWhatsapp: string) => ({ clientId, scheduledOn: "2026-12-20", services: [], clientWhatsapp });
  const post = async (body: unknown) => {
    const res = await createAppointmentRoute(json(body), {});
    return { status: res.status, body: await res.json() };
  };

  it("numero invalido: recusado com o campo, sem criar agendamento nem mudar o cadastro", async () => {
    const businessId = await newBusiness("agenda");
    const client = await prisma.client.create({ data: { businessId, name: "G", whatsapp: "090-1111-2222" } });
    expect(await post(appointment(client.id, "+55 1112345678"))).toEqual({ status: 400, body: { error: invalidBR, field: "clientWhatsapp" } });
    expect(await prisma.appointment.count({ where: { businessId } })).toBe(0);
    expect((await stored(client.id)).whatsapp).toBe("090-1111-2222");
  });

  it("mesmo valor ja salvo (ainda que invalido) nao e revalidado; valido novo e gravado", async () => {
    const businessId = await newBusiness("agenda-igual");
    const client = await prisma.client.create({ data: { businessId, name: "H", whatsapp: "+55 11 1234" } });
    expect((await post(appointment(client.id, "+55 11 1234"))).status).toBe(201);
    expect((await post(appointment(client.id, "+55 11 91234 5678"))).status).toBe(201);
    expect((await stored(client.id)).whatsapp).toBe("+55 11 91234 5678");
  });
});
