import assert from "node:assert/strict";
import test from "node:test";
import { homeHighlights } from "../src/lib/highlights.js";

const categories = [{ id: "combos" }];
const product = (id, extra) => ({ id, category: "combos", status: "Disponível", ...extra });
const ids = (list) => list.map((item) => item.id);

test("mais pedidos usa a seleção inicial e ignora esgotados e categorias desativadas", () => {
  const { bestSellers, toShare } = homeHighlights([
    product("combo-casal"), product("combo-4"), product("combo-6", { status: "Esgotado" }), product("combo-7"),
    product("batata-grande", { category: "porcoes" }),
  ], categories);
  assert.deepEqual(ids(bestSellers), ["combo-4", "combo-casal"]);
  assert.deepEqual(ids(toShare), ["combo-7"]);
});

test("produto destacado no Admin substitui a seleção inicial", () => {
  const { bestSellers } = homeHighlights([product("combo-4"), product("combo-1", { featured: true })], categories);
  assert.deepEqual(ids(bestSellers), ["combo-1"]);
});
