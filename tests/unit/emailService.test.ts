import { afterEach, describe, expect, it, vi } from "vitest";
import { createEmailService } from "@/lib/email";
import { DevEmailService } from "@/lib/email/devEmailService";
import { DisabledEmailService } from "@/lib/email/disabledEmailService";

const TO = "alguem@example.com";
const RESET_URL = "https://app.example.com/reset-password/token-secreto-123";

describe("createEmailService", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("em producao nao usa o servico de dev", () => {
    expect(createEmailService("production")).toBeInstanceOf(DisabledEmailService);
  });

  it("fora de producao usa o servico de dev", () => {
    expect(createEmailService("development")).toBeInstanceOf(DevEmailService);
    expect(createEmailService("test")).toBeInstanceOf(DevEmailService);
  });

  it("em producao nunca escreve o link nem o destinatario no log", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const info = vi.spyOn(console, "info").mockImplementation(() => {});

    await createEmailService("production").sendPasswordResetEmail(TO, RESET_URL);

    const everything = [log, error, warn, info]
      .flatMap((spy) => spy.mock.calls)
      .flat()
      .map(String)
      .join("\n");
    expect(everything).not.toContain("token-secreto-123");
    expect(everything).not.toContain(TO);
    expect(error).toHaveBeenCalledTimes(1);
  });
});
