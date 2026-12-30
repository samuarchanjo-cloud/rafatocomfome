import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import { readFileSync } from "node:fs";
import { geocodeDeliveryAddress, normalizeText, reverseGeocodeCoordinates } from "../src/lib/address.js";
import { readCheckoutAttempt, writeCheckoutAttempt } from "../src/lib/checkout-attempt.js";
import { resizedImageUrl } from "../src/lib/image.js";
import { isTrustedDeliveryLocation } from "../src/lib/location.js";
import { quoteDeliveryRoute } from "../src/lib/routing.js";

const app = readFileSync(new URL("../src/App.jsx", import.meta.url), "utf8");
const admin = readFileSync(new URL("../src/components/AdminPanel.jsx", import.meta.url), "utf8");
const slice = (source, start, end) => source.slice(source.indexOf(start), source.indexOf(end, source.indexOf(start)));

const origin = { latitude: -22.9438, longitude: -43.5824 };
const address = { postalCode: "23040-664", street: "Rua Ipê Rosa", number: "10", neighborhood: "Campo Grande", city: "Rio de Janeiro", state: "RJ" };
async function geocodeWithPostalCode(t, postal) {
  t.mock.method(globalThis, "fetch", async (url) => {
    const host = new URL(url).hostname;
    if (host === "cep.awesomeapi.com.br") return postal;
    return { ok: true, json: async () => [] };
  });
  return geocodeDeliveryAddress(address, { postalAddress: address, origin, maximumCandidateDistanceKm: 7 });
}
const cep = (data) => ({ ok: true, json: async () => ({ address: "Rua Ipê Rosa", city: "Rio de Janeiro", lat: "-22.93", lng: "-43.58", ...data }) });

test("rua ausente no mapa usa a posição do CEP e é aceita pela função publicada", async (t) => {
  const location = await geocodeWithPostalCode(t, cep());
  assert.equal(location.source, "postal_code");
  assert.equal(isTrustedDeliveryLocation(location), true);
  let sent;
  await quoteDeliveryRoute(location, {
    auth: { getSession: async () => ({ data: { session: null } }) },
    functions: { invoke: async (_name, { body }) => { sent = body; return { data: {} }; } },
  });
  assert.equal(sent.location.source, "address");
});

for (const [name, postal] of [
  ["longe demais", cep({ lat: "-22.5" })],
  ["sem coordenada", cep({ lat: "", lng: "" })],
  ["de outra rua", cep({ address: "Avenida Brasil" })],
  ["indisponível", { ok: false }],
]) {
  test(`posição do CEP ${name} não é usada`, async (t) => {
    await assert.rejects(geocodeWithPostalCode(t, postal), { code: "ADDRESS_NOT_PRECISE" });
  });
}

test("GPS consulta o endereço reverso e preenche a rua", async (t) => {
  t.mock.method(globalThis, "fetch", async (url) => {
    assert.equal(new URL(url).pathname, "/reverse");
    return { ok: true, json: async () => ({ address: { road: "Rua A", municipality: "Rio de Janeiro" } }) };
  });
  const result = await reverseGeocodeCoordinates(origin);
  assert.equal(result.street, "Rua A");
  assert.equal(result.city, "Rio de Janeiro");
});

test("complemento e referência não apagam a entrega já calculada", () => {
  const fields = app.match(/DELIVERY_ADDRESS_FIELDS = new Set\((\[.*?\])\)/)[1];
  assert.deepEqual(JSON.parse(fields), ["postalCode", "street", "number", "neighborhood", "city", "state"]);
});

test("pedido recusado libera novo envio; falha de rede mantém a tentativa", async () => {
  for (const [status, released] of [[400, true], [503, false], [undefined, false]]) {
    const saved = [];
    const send = vm.runInNewContext(slice(app, "  async function sendAttempt(", "  async function resumeAttempt(") + "; sendAttempt", {
      attemptCredential: () => ({}), saveAttempt: (value) => saved.push(value),
      placeOrder: async () => { throw Object.assign(new Error("x"), { status }); },
    });
    await assert.rejects(send({ payload: {} }));
    assert.deepEqual(saved, released ? [null] : []);
  }
});

test("comprovante sobrevive ao fechamento da aba; envio pendente fica só na aba", () => {
  const storage = () => { const map = new Map(); return { getItem: (k) => map.get(k) ?? null, setItem: (k, v) => map.set(k, v), removeItem: (k) => map.delete(k) }; };
  const [sessionStorage, localStorage] = [storage(), storage()];
  const save = vm.runInNewContext(slice(app, "  function saveAttempt(", "  async function sendAttempt(") + "; saveAttempt", {
    sessionStorage, localStorage, writeCheckoutAttempt, setAttempt() {},
  });
  save({ id: "a", secret: "s", payload: {} });
  assert.ok(readCheckoutAttempt(sessionStorage).payload);
  assert.equal(readCheckoutAttempt(localStorage), null);
  save({ id: "a", secret: "s" });
  assert.equal(readCheckoutAttempt(sessionStorage), null);
  assert.equal(readCheckoutAttempt(localStorage).id, "a");
});

test("busca ignora acentos e maiúsculas", () => {
  for (const [typed, name] of [["hamburguer", "Hambúrguer Completo"], ["GUARANA", "Guaraná 1L"], ["porcao", "Porção média"], ["coca cola", "Coca-Cola Lata"]]) {
    assert.ok(normalizeText(name).includes(normalizeText(typed)));
  }
});

test("fotos são pedidas em tamanho reduzido", () => {
  assert.equal(resizedImageUrl("https://res.cloudinary.com/x/image/upload/v1/a.png"), "https://res.cloudinary.com/x/image/upload/c_limit,w_800,f_auto,q_auto/v1/a.png");
  assert.equal(resizedImageUrl("https://p.supabase.co/storage/v1/object/public/product-images/a.png"), "https://p.supabase.co/storage/v1/render/image/public/product-images/a.png?width=800&resize=contain");
  assert.equal(resizedImageUrl("https://exemplo.com/a.png"), "https://exemplo.com/a.png");
  assert.equal(resizedImageUrl(null), "");
});

test("identificador acompanha o nome digitado e respeita edição manual", () => {
  const slugify = vm.runInNewContext(slice(admin, "function slugify(", "function money(") + "; slugify");
  let draft = { id: "", name: "" };
  const change = vm.runInNewContext(slice(admin, "  function change(field, value) {", "  function selectFile(") + "; change", {
    isNew: true, slugify, setDirty() {}, setDraft: (update) => { draft = update(draft); },
  });
  const name = "Trio de amigos";
  for (let i = 1; i <= name.length; i += 1) change("name", name.slice(0, i));
  assert.equal(draft.id, "trio-de-amigos");
  change("id", "meu-id");
  change("name", "Outro nome");
  assert.equal(draft.id, "meu-id");
});
