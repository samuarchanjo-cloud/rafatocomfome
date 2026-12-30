const BEST_SELLERS = ["combo-4", "hamburguer-completo", "combo-casal", "batata-grande"];
const TO_SHARE = ["combo-6", "combo-7", "combo-3"];

// "Mais pedidos" segue os produtos marcados como destaque no Admin; sem nenhum, usa a seleção inicial.
export function homeHighlights(products, categories) {
  const available = products.filter((product) => product.status !== "Esgotado"
    && categories.some((category) => category.id === product.category));
  const pick = (ids) => ids.map((id) => available.find((product) => product.id === id)).filter(Boolean);
  const featured = available.filter((product) => product.featured);
  return { bestSellers: featured.length ? featured : pick(BEST_SELLERS), toShare: pick(TO_SHARE) };
}
