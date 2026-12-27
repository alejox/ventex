import { test } from "node:test";
import assert from "node:assert/strict";
import { authMessage } from "../lib/errors";

// Los mensajes que GoTrue manda en inglés al entrar o registrarse. Ninguno
// puede llegar crudo a la pantalla.
const CASES: Array<[unknown, RegExp]> = [
  [{ code: "invalid_credentials", message: "Invalid login credentials" }, /correo o la contraseña/],
  [{ message: "Invalid login credentials" }, /correo o la contraseña/],
  [{ code: "email_not_confirmed", message: "Email not confirmed" }, /confirmas tu correo/],
  [{ message: "User already registered" }, /Ya existe una cuenta/],
  [{ code: "user_banned", message: "User is banned" }, /desactivada/],
  [{ message: "Signups not allowed for this instance" }, /registro no está disponible/],
  [{ message: "Unable to validate email address: invalid format" }, /no parece válido/],
  [{ code: "over_request_rate_limit", message: "Request rate limit reached" }, /muchos intentos/],
];

test("los errores de entrar y registrarse salen en español", () => {
  for (const [error, expected] of CASES) {
    const message = authMessage(error);
    assert.match(message, expected);
    assert.doesNotMatch(message, /invalid|not confirmed|registered|banned|signups|rate limit/i);
  }
});

test("el límite de correos y el enlace vencido conservan su mensaje propio", () => {
  assert.match(
    authMessage({ message: "For security purposes, you can only request this after 43 seconds." }),
    /espera 43 segundos/,
  );
  assert.match(authMessage({ code: "otp_expired", message: "Email link is invalid or has expired" }), /venció/);
});
