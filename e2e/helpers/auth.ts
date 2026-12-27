import { Page } from "@playwright/test";

// Las credenciales de la cuenta E2E llegan SOLO por entorno (E2E_EMAIL /
// E2E_PASSWORD). No hay valores por defecto: este repositorio es público y una
// contraseña escrita acá es una contraseña publicada. Si faltan, el login falla
// con un mensaje claro en vez de saltarse los specs en silencio.
export const TEST_EMAIL = process.env.E2E_EMAIL ?? process.env.TEST_EMAIL ?? "";
export const TEST_PASSWORD = process.env.E2E_PASSWORD ?? process.env.TEST_PASSWORD ?? "";

export async function login(page: Page, email = TEST_EMAIL, password = TEST_PASSWORD) {
  if (!email || !password) {
    throw new Error(
      "Faltan E2E_EMAIL y E2E_PASSWORD en el entorno: sin ellas no hay cuenta con la que entrar.",
    );
  }
  await page.goto("/login");
  await page.waitForLoadState("networkidle");
  // El login actual es de un solo modo (correo + contraseña) y enruta por la
  // server action `login` (utils/supabase/actions.ts). No hay toggle Dueño/Empleado.
  await page.fill('input[type="email"]', email);
  await page.fill('input[type="password"]', password);
  await page.click('button[type="submit"]');
  try {
    await page.waitForURL(/\/dashboard/, { timeout: 15000 });
    return true;
  } catch {
    return false;
  }
}

export async function tryLogin(page: Page): Promise<boolean> {
  return login(page);
}
