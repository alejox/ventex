import test from "node:test";
import assert from "node:assert/strict";
import {
  AGENT_TIMEOUT,
  AGENT_UNREACHABLE,
  canOpenDrawerAtWill,
  showDrawerButtonAfterSale,
  openDrawerAfterSale,
  parseAgentResponse,
  parseAutoOpen,
  saleIncludesCash,
  testFailureHelp,
  VENTEX_CAJON_URL,
  type DrawerAgentResult,
} from "../lib/ventex-cajon";
import { openCashDrawer, openCashDrawerForSale, testCashDrawer } from "../services/ventex-cajon.service";

/** Registra cada llamada a Ventex Cajón y contesta lo que se le pida. */
function fakeAgent(result: DrawerAgentResult = { ok: true, duplicate: false }) {
  const calls: string[] = [];
  return {
    calls,
    open: async (requestId: string) => {
      calls.push(requestId);
      return result;
    },
  };
}

/** Deja correr las promesas que `openDrawerAfterSale` lanza sin esperar. */
const flush = () => new Promise((resolve) => setImmediate(resolve));

const base = {
  enabled: true,
  outcome: "sold" as const,
  paymentMethod: "efectivo" as const,
  splits: [],
  requestId: "venta-1",
  onFailure: () => {},
};

test("Venta en efectivo: UNA llamada, con el id de la venta", async () => {
  const agent = fakeAgent();
  const called = openDrawerAfterSale({ ...base, open: agent.open });
  await flush();
  assert.equal(called, true);
  assert.deepEqual(agent.calls, ["venta-1"]);
});

test("Pago mixto con efectivo también abre", async () => {
  const agent = fakeAgent();
  openDrawerAfterSale({
    ...base,
    paymentMethod: "tarjeta",
    splits: [
      { payment_method: "tarjeta", amount: 10000 },
      { payment_method: "efectivo", amount: 5000 },
    ],
    open: agent.open,
  });
  await flush();
  assert.equal(agent.calls.length, 1);
});

test("Solo tarjeta, solo transferencia o fiado: ninguna llamada", async () => {
  for (const paymentMethod of ["tarjeta", "transferencia", "credito"] as const) {
    const agent = fakeAgent();
    assert.equal(openDrawerAfterSale({ ...base, paymentMethod, open: agent.open }), false);
    await flush();
    assert.deepEqual(agent.calls, [], paymentMethod);
  }
});

test("Pago mixto SIN efectivo: ninguna llamada aunque la pestaña diga efectivo", async () => {
  // Con splits manda el detalle: el método de la pestaña queda en el que estaba.
  const agent = fakeAgent();
  openDrawerAfterSale({
    ...base,
    paymentMethod: "efectivo",
    splits: [
      { payment_method: "tarjeta", amount: 10000 },
      { payment_method: "transferencia", amount: 5000 },
      { payment_method: "efectivo", amount: 0 },
    ],
    open: agent.open,
  });
  await flush();
  assert.deepEqual(agent.calls, []);
});

test("Opción apagada: ninguna llamada, ni siquiera en efectivo", async () => {
  const agent = fakeAgent();
  assert.equal(openDrawerAfterSale({ ...base, enabled: false, open: agent.open }), false);
  await flush();
  assert.deepEqual(agent.calls, []);
});

test("Venta que no se guardó: ninguna llamada", async () => {
  const agent = fakeAgent();
  assert.equal(openDrawerAfterSale({ ...base, outcome: "failed", open: agent.open }), false);
  await flush();
  assert.deepEqual(agent.calls, []);
});

test("Venta guardada sin conexión (queued): abre igual — Ventex Cajón es local", async () => {
  const agent = fakeAgent();
  openDrawerAfterSale({ ...base, outcome: "queued", open: agent.open });
  await flush();
  assert.equal(agent.calls.length, 1);
});

test("Ventex Cajón cerrado: la venta sigue y sale el aviso", async () => {
  const failures: string[] = [];
  const called = openDrawerAfterSale({
    ...base,
    open: async () => ({ ok: false, error: AGENT_UNREACHABLE, message: null }),
    onFailure: (r) => failures.push(r.error),
  });
  // No espera al cajón: devuelve sin haber visto la respuesta.
  assert.equal(called, true);
  assert.deepEqual(failures, []);
  await flush();
  assert.deepEqual(failures, [AGENT_UNREACHABLE]);
});

test("Ni un `open` que lance ni un aviso que lance llegan a la venta", async () => {
  assert.doesNotThrow(() =>
    openDrawerAfterSale({
      ...base,
      open: async () => {
        throw new Error("boom");
      },
    }),
  );
  assert.doesNotThrow(() =>
    openDrawerAfterSale({
      ...base,
      open: async () => ({ ok: false, error: "printer_timeout", message: null }),
      onFailure: () => {
        throw new Error("toast roto");
      },
    }),
  );
  await flush();
});

test("La opción arranca apagada en un dispositivo nuevo", () => {
  assert.equal(parseAutoOpen(null), false);
  assert.equal(parseAutoOpen(""), false);
  assert.equal(parseAutoOpen("true"), false);
  assert.equal(parseAutoOpen("1"), true);
});

test("saleIncludesCash", () => {
  assert.equal(saleIncludesCash("efectivo", []), true);
  assert.equal(saleIncludesCash("tarjeta", []), false);
});

test("Respuestas de Ventex Cajón", () => {
  assert.deepEqual(parseAgentResponse(true, { ok: true, opened: true }), { ok: true, duplicate: false });
  assert.deepEqual(parseAgentResponse(true, { ok: true, duplicate: true }), { ok: true, duplicate: true });
  assert.deepEqual(parseAgentResponse(false, { ok: false, error: "printer_not_found", message: "x" }), {
    ok: false,
    error: "printer_not_found",
    message: "x",
  });
  // Un 500 que dice ok:true no es un éxito; un cuerpo raro tampoco.
  assert.equal(parseAgentResponse(false, { ok: true }).ok, false);
  assert.deepEqual(parseAgentResponse(true, "hola"), { ok: false, error: "unknown", message: null });
});

// --- La llamada HTTP, con un fetch de mentira -------------------------------

type FetchArgs = { url: string; init: RequestInit };

function fakeFetch(handler: (args: FetchArgs) => Promise<Response>) {
  const calls: FetchArgs[] = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return handler({ url, init });
  }) as unknown as typeof fetch;
  return { calls, impl };
}

test("POST a /drawer/open con requestId y pin 2", async () => {
  const f = fakeFetch(async () => Response.json({ ok: true, opened: true }));
  const r = await openCashDrawer("venta-9", { fetchImpl: f.impl });
  assert.deepEqual(r, { ok: true, duplicate: false });
  assert.equal(f.calls.length, 1);
  assert.equal(f.calls[0].url, `${VENTEX_CAJON_URL}/drawer/open`);
  assert.equal(f.calls[0].init.method, "POST");
  assert.equal((f.calls[0].init.headers as Record<string, string>)["Content-Type"], "application/json");
  assert.deepEqual(JSON.parse(String(f.calls[0].init.body)), { requestId: "venta-9", pin: 2 });
});

test("Programa cerrado (fetch rechaza): no lanza, devuelve unreachable", async () => {
  const f = fakeFetch(async () => {
    throw new TypeError("Failed to fetch");
  });
  assert.deepEqual(await openCashDrawer("v", { fetchImpl: f.impl }), {
    ok: false,
    error: AGENT_UNREACHABLE,
    message: null,
  });
});

test("Se corta a los N ms: no lanza, devuelve timeout", async () => {
  // Un fetch que solo termina cuando lo abortan, como uno colgado esperando el permiso.
  const f = fakeFetch(
    ({ init }) =>
      new Promise((_, reject) => {
        init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      }),
  );
  const started = Date.now();
  const r = await openCashDrawer("v", { fetchImpl: f.impl, timeoutMs: 50 });
  assert.deepEqual(r, { ok: false, error: AGENT_TIMEOUT, message: null });
  assert.ok(Date.now() - started < 1000);
});

test("Al vender: si el primer intento no responde, reintenta con el MISMO requestId", async () => {
  // El primero se cuelga hasta que lo abortan; el segundo contesta. Con el
  // mismo id, si el primero sí hubiera abierto, el programa diría `duplicate`.
  let n = 0;
  const f = fakeFetch(({ init }) => {
    n++;
    if (n === 1) {
      return new Promise((_, reject) => {
        init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    }
    return Promise.resolve(Response.json({ ok: true, opened: true }));
  });
  const r = await openCashDrawerForSale("venta-7", { fetchImpl: f.impl, timeoutMs: 30, retryTimeoutMs: 500 });
  assert.deepEqual(r, { ok: true, duplicate: false });
  const ids = f.calls.map((c) => JSON.parse(String(c.init.body)).requestId);
  assert.deepEqual(ids, ["venta-7", "venta-7"]);
});

test("Al vender: si abre a la primera, no hay segunda llamada", async () => {
  const f = fakeFetch(async () => Response.json({ ok: true, opened: true }));
  await openCashDrawerForSale("venta-8", { fetchImpl: f.impl });
  assert.equal(f.calls.length, 1);
});

test("Al vender: un error que SÍ contestó el programa no se reintenta", async () => {
  const f = fakeFetch(async () => Response.json({ ok: false, error: "printer_not_found" }, { status: 500 }));
  const r = await openCashDrawerForSale("venta-9", { fetchImpl: f.impl });
  assert.equal(r.ok, false);
  assert.equal(f.calls.length, 1);
});

test("Al vender: programa cerrado las dos veces, falla sin lanzar", async () => {
  const f = fakeFetch(async () => {
    throw new TypeError("Failed to fetch");
  });
  const r = await openCashDrawerForSale("venta-10", { fetchImpl: f.impl });
  assert.deepEqual(r, { ok: false, error: AGENT_UNREACHABLE, message: null });
  assert.equal(f.calls.length, 2);
});

test("Respuesta sin JSON: falla, no lanza", async () => {
  const f = fakeFetch(async () => new Response("<html>", { status: 502 }));
  assert.equal((await openCashDrawer("v", { fetchImpl: f.impl })).ok, false);
});

test("Probar cajón: requestId nuevo en cada prueba", async () => {
  const f = fakeFetch(async () => Response.json({ ok: true, opened: true }));
  await testCashDrawer({ fetchImpl: f.impl });
  await testCashDrawer({ fetchImpl: f.impl });
  const ids = f.calls.map((c) => JSON.parse(String(c.init.body)).requestId);
  assert.equal(ids.length, 2);
  assert.notEqual(ids[0], ids[1]);
});

test("La ayuda de la prueba explica el permiso del sitio y que el programa esté abierto", () => {
  const help = testFailureHelp({ ok: false, error: AGENT_UNREACHABLE, message: null });
  assert.match(help, /Ventex Cajón esté abierto/);
  assert.match(help, /permiso/);
  assert.match(help, /red local/);
});

// --- Estado que muestra el modal de éxito -----------------------------------

test("El modal de éxito se entera de qué pasó con el cajón", async (t) => {
  const { useVentexCajonStore } = await import("../stores/ventex-cajon.store");
  const g = globalThis as Record<string, unknown>;
  const prevStorage = g.localStorage;
  const prevFetch = g.fetch;
  const store = new Map<string, string>([["ventex.cajonLocal.autoOpen", "1"]]);
  g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) };
  t.after(() => {
    g.localStorage = prevStorage;
    g.fetch = prevFetch;
  });
  const sale = (paymentMethod: "efectivo" | "tarjeta") =>
    useVentexCajonStore.getState().openAfterSale({
      outcome: "sold",
      paymentMethod,
      splits: [],
      requestId: crypto.randomUUID(),
      onFailure: () => {},
    });

  let calls = 0;
  g.fetch = async () => {
    calls++;
    return Response.json({ ok: true, opened: true });
  };
  assert.equal(sale("efectivo"), true);
  assert.equal(useVentexCajonStore.getState().saleDrawer.status, "opening");
  await flush();
  assert.equal(useVentexCajonStore.getState().saleDrawer.status, "opened");
  assert.equal(calls, 1);

  // Tarjeta con la opción encendida: no llama y el modal lo dice.
  assert.equal(sale("tarjeta"), false);
  assert.equal(useVentexCajonStore.getState().saleDrawer.status, "skipped");
  assert.equal(calls, 1);

  // Programa cerrado: falla con el código, que el modal traduce.
  g.fetch = async () => {
    throw new TypeError("Failed to fetch");
  };
  sale("efectivo");
  await flush();
  const st = useVentexCajonStore.getState().saleDrawer;
  assert.equal(st.status, "failed");
  assert.equal(st.status === "failed" && st.error, AGENT_UNREACHABLE);

  // "Reintentar" con el programa ya abierto deja el estado en abierto.
  g.fetch = async () => Response.json({ ok: true, opened: true });
  const r = await useVentexCajonStore.getState().retry();
  assert.equal(r.ok, true);
  assert.equal(useVentexCajonStore.getState().saleDrawer.status, "opened");
});

test("Fuera de una venta (abono, devolución, botón): abre solo si la opción está encendida", async (t) => {
  const { useVentexCajonStore } = await import("../stores/ventex-cajon.store");
  const g = globalThis as Record<string, unknown>;
  const prevStorage = g.localStorage;
  const prevFetch = g.fetch;
  const store = new Map<string, string>();
  g.localStorage = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => store.set(k, v) };
  t.after(() => {
    g.localStorage = prevStorage;
    g.fetch = prevFetch;
  });
  const ids: string[] = [];
  g.fetch = async (_url: unknown, init: RequestInit) => {
    ids.push(JSON.parse(String(init.body)).requestId);
    return Response.json({ ok: true, opened: true });
  };

  // Apagada (celular del dueño, otro PC): ninguna llamada.
  assert.equal(await useVentexCajonStore.getState().openForCash(), null);
  assert.equal(ids.length, 0);

  store.set("ventex.cajonLocal.autoOpen", "1");
  const before = useVentexCajonStore.getState().saleDrawer;
  assert.deepEqual(await useVentexCajonStore.getState().openForCash(), { ok: true, duplicate: false });
  await useVentexCajonStore.getState().openForCash();
  assert.equal(ids.length, 2);
  assert.notEqual(ids[0], ids[1], "cada apertura lleva un id nuevo: si no, el programa la daría por repetida");
  // No pisa el estado del modal de la última venta.
  assert.deepEqual(useVentexCajonStore.getState().saleDrawer, before);
});

test("abrir el cajón sin venta es del dueño/admin, no del cajero", () => {
  assert.equal(canOpenDrawerAtWill(false), true);
  assert.equal(canOpenDrawerAtWill(true), false);
});

test("tras una venta, el cajero solo ve el botón para reintentar una apertura fallida", () => {
  for (const status of ["idle", "skipped", "opening", "opened", "failed", null]) {
    assert.equal(showDrawerButtonAfterSale(false, status), true, `admin · ${status}`);
  }
  assert.equal(showDrawerButtonAfterSale(true, "failed"), true);
  for (const status of ["idle", "skipped", "opening", "opened", null, undefined]) {
    assert.equal(showDrawerButtonAfterSale(true, status), false, `cajero · ${status}`);
  }
});
