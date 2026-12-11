import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { prisma } from "@/lib/db";
import { createClient, updateClient } from "@/lib/clients/mutations";
import { getClientById, listClients } from "@/lib/clients/queries";
import { encryptLegacyClientDocuments } from "@/lib/clients/documentBackfill";
import { clientDocumentContext } from "@/lib/clients/document";
import { blindIndex, encryptField, isEncryptedField } from "@/lib/crypto/fieldCrypto";

// Documento do cliente cifrado no banco (seguranca, fase 3): gravacao cifrada + hash, leitura decifrada,
// busca exata pelo hash, texto claro legado ainda legivel e o script que migra o legado.
const createdUserIds: string[] = [];
let businessId: string;
let otherBusinessId: string;

async function newBusiness(label: string) {
  const user = await prisma.user.create({
    data: { name: `Teste Doc ${label}`, email: `doc-${label}-${Date.now()}-${Math.random().toString(36).slice(2)}@example.com`, passwordHash: "x" },
  });
  createdUserIds.push(user.id);
  return (await prisma.business.create({ data: { userId: user.id, name: `Empresa Doc ${label}`, currency: "BRL" } })).id;
}

const ctx = (biz = businessId) => clientDocumentContext(biz);
// O backfill roda so nas empresas deste arquivo: outros testes, em paralelo, criam clientes em texto claro.
const scope = () => ({ businessIds: [businessId, otherBusinessId] });
const row = (id: string) => prisma.client.findUniqueOrThrow({ where: { id } });
const search = async (term: string, biz = businessId) => (await listClients(biz, { search: term, status: "ALL" })).items.map((c) => c.name).sort();

async function create(name: string, document?: string | null, biz = businessId) {
  const result = await createClient(biz, { name, clientType: "PESSOA_FISICA", document });
  if (!result.ok) throw new Error("falha ao criar cliente de teste");
  return result.value.id;
}

beforeAll(async () => {
  businessId = await newBusiness("a");
  otherBusinessId = await newBusiness("b");
});

afterAll(async () => {
  const businesses = await prisma.business.findMany({ where: { userId: { in: createdUserIds } }, select: { id: true } });
  const ids = businesses.map((b) => b.id);
  await prisma.client.deleteMany({ where: { businessId: { in: ids } } });
  await prisma.business.deleteMany({ where: { id: { in: ids } } });
  await prisma.user.deleteMany({ where: { id: { in: createdUserIds } } });
});

describe("gravacao", () => {
  it("o banco guarda o documento cifrado e o hash; nada em texto claro", async () => {
    const id = await create("Ana Gravacao", "111.222.333-44");
    const stored = await row(id);
    expect(isEncryptedField(stored.document!)).toBe(true);
    expect(stored.document).not.toContain("111");
    expect(stored.documentHash).toBe(blindIndex("11122233344", ctx()));
    // Nenhuma outra coluna do cliente recebeu o documento.
    expect(JSON.stringify({ ...stored, document: null, documentHash: null })).not.toContain("11122233344");
  });

  it("editar troca o documento (e o hash); apagar o campo grava null nos dois", async () => {
    const id = await create("Bruno Edita", "555.666.777-88");
    const edit = (document: string) => updateClient(businessId, id, { name: "Bruno Edita", clientType: "PESSOA_FISICA", document });

    await edit("999.888.777-66");
    expect((await row(id)).documentHash).toBe(blindIndex("99988877766", ctx()));
    expect((await getClientById(businessId, id))!.document).toBe("999.888.777-66");

    await edit("");
    expect(await row(id)).toMatchObject({ document: null, documentHash: null });
  });

  it("cliente sem documento: null nos dois", async () => {
    const id = await create("Carla Sem Doc");
    expect(await row(id)).toMatchObject({ document: null, documentHash: null });
  });
});

describe("documento amarrado a empresa", () => {
  it("o mesmo documento em duas empresas gera hashes diferentes no banco", async () => {
    const a = await row(await create("Rita Empresa A", "888.777.666-55"));
    const b = await row(await create("Rita Empresa B", "888.777.666-55", otherBusinessId));
    expect(a.documentHash).toBe(blindIndex("88877766655", ctx(businessId)));
    expect(b.documentHash).toBe(blindIndex("88877766655", ctx(otherBusinessId)));
    expect(a.documentHash).not.toBe(b.documentHash);
  });

  it("texto cifrado copiado para o cliente de outra empresa nao decifra (lanca, nao devolve vazio)", async () => {
    const original = await row(await create("Sara Original", "222.333.444-55"));
    const copia = await prisma.client.create({
      data: { businessId: otherBusinessId, name: "Sara Copia", document: original.document, documentHash: original.documentHash },
    });
    await expect(getClientById(otherBusinessId, copia.id)).rejects.toThrow();
    // O original continua legivel na empresa de origem.
    expect((await getClientById(businessId, original.id))!.document).toBe("222.333.444-55");
  });
});

describe("leitura", () => {
  it("listClients e getClientById devolvem o documento decifrado", async () => {
    const id = await create("Diego Leitura", "12.345.678/0001-95");
    expect((await getClientById(businessId, id))!.document).toBe("12.345.678/0001-95");
    const list = await listClients(businessId, { search: "Diego Leitura", status: "ALL" });
    expect(list.items.map((c) => c.document)).toEqual(["12.345.678/0001-95"]);
  });

  it("getClientById de outra empresa devolve null", async () => {
    const id = await create("Eva Isolada", "321");
    expect(await getClientById(otherBusinessId, id)).toBeNull();
  });
});

describe("busca por documento: igualdade exata pelo hash", () => {
  beforeAll(async () => {
    await create("Fabio Busca", "400.500.600-70");
    await create("Gina Busca", "40050060070"); // mesmo documento, sem pontuacao
    await create("Hugo Busca", "400.500.600-71"); // outro
    await create("Iris Alfa", "ab-123456");
    await create("Outra Empresa Busca", "400.500.600-70", otherBusinessId);
  });

  it("acha com ou sem pontuacao, sem diferenciar maiusculas, e so na propria empresa", async () => {
    expect(await search("400.500.600-70")).toEqual(["Fabio Busca", "Gina Busca"]);
    expect(await search("40050060070")).toEqual(["Fabio Busca", "Gina Busca"]);
    expect(await search("AB123456")).toEqual(["Iris Alfa"]);
    expect(await search("ab 123456")).toEqual(["Iris Alfa"]);
    expect(await search("40050060070", otherBusinessId)).toEqual(["Outra Empresa Busca"]);
    // O hash da outra empresa nao serve de busca aqui (finalidade por empresa).
    expect(await search("40050060070", otherBusinessId)).not.toContain("Fabio Busca");
  });

  it("pedaco do documento NAO acha mais (so igualdade)", async () => {
    expect(await search("400.500")).toEqual([]);
    expect(await search("60070")).toEqual([]);
  });

  it("busca por nome continua funcionando", async () => {
    expect(await search("Busca")).toEqual(["Fabio Busca", "Gina Busca", "Hugo Busca"]);
  });
});

describe("dado legado em texto claro", () => {
  it("a leitura devolve o texto claro como esta, antes do script", async () => {
    const legacy = await prisma.client.create({ data: { businessId, name: "Jose Legado Leitura", document: "777.888.999-00" } });
    expect((await getClientById(businessId, legacy.id))!.document).toBe("777.888.999-00");
  });

  it("o script cifra, preenche o hash e a busca passa a achar; rodar de novo nao muda nada", async () => {
    const legado = await prisma.client.create({ data: { businessId, name: "Kleber Legado", document: "700.800.900-10" } });
    const semHash = await prisma.client.create({
      data: { businessId, name: "Lia Cifrada Sem Hash", document: encryptField("700.800.900-11", ctx()) },
    });
    const soPontuacao = await prisma.client.create({ data: { businessId, name: "Mauro So Pontuacao", document: "---" } });
    const vazio = await prisma.client.create({ data: { businessId, name: "Nina Vazia", document: "  " } });
    const naoDecifra = await prisma.client.create({
      data: { businessId, name: "Otto Chave Errada", document: encryptField("123", "outro.campo") },
    });
    const outraEmpresa = await prisma.client.create({ data: { businessId: otherBusinessId, name: "Paulo Legado Outra", document: "700.800.900-10" } });
    expect(await search("70080090010")).toEqual([]); // sem hash ainda

    const first = await encryptLegacyClientDocuments(2, scope()); // lotes pequenos: exercita a paginacao
    expect(first.updated).toBeGreaterThanOrEqual(4);
    expect(first.failed).toBeGreaterThanOrEqual(1);

    const a = await row(legado.id);
    expect(isEncryptedField(a.document!)).toBe(true);
    expect(a.document).not.toContain("700");
    expect(a.documentHash).toBe(blindIndex("70080090010", ctx()));
    expect((await getClientById(businessId, legado.id))!.document).toBe("700.800.900-10");
    expect(await search("700.800.900-10")).toEqual(["Kleber Legado"]);

    // O backfill usa o businessId de cada linha: o mesmo documento legado, em outra empresa, ganha outro hash.
    const o = await row(outraEmpresa.id);
    expect(o.documentHash).toBe(blindIndex("70080090010", ctx(otherBusinessId)));
    expect(o.documentHash).not.toBe(a.documentHash);
    expect(await search("70080090010", otherBusinessId)).toEqual(["Paulo Legado Outra"]);

    const b = await row(semHash.id);
    expect(b.documentHash).toBe(blindIndex("70080090011", ctx()));
    expect(b.document).toBe(semHash.document); // ja cifrado: texto cifrado preservado
    expect(await search("70080090011")).toEqual(["Lia Cifrada Sem Hash"]);

    const c = await row(soPontuacao.id);
    expect(isEncryptedField(c.document!)).toBe(true);
    expect(c.documentHash).toBeNull();
    expect((await row(vazio.id)).document).toBeNull();
    expect((await row(naoDecifra.id)).document).toBe(naoDecifra.document); // nao mexe no que nao decifra

    // Idempotente: segunda rodada nao regrava nada (o texto cifrado nao muda, mesmo com IV aleatorio).
    const before = await Promise.all([legado.id, semHash.id, soPontuacao.id].map(async (id) => (await row(id)).document));
    const second = await encryptLegacyClientDocuments(2, scope());
    expect(second.updated).toBe(0);
    expect(second.failed).toBe(first.failed);
    const after = await Promise.all([legado.id, semHash.id, soPontuacao.id].map(async (id) => (await row(id)).document));
    expect(after).toEqual(before);
  });
});
