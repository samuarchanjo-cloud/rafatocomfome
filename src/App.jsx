import { attemptCredential, completedAttempt, createCheckoutAttempt, readCheckoutAttempt, writeCheckoutAttempt } from "./lib/checkout-attempt";
import { checkoutTestMode } from "./lib/supabase";
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  ArrowLeft,
  Bike,
  CheckCircle2,
  CreditCard,
  Home,
  List,
  Lock,
  MapPin,
  MessageCircle,
  Minus,
  Navigation,
  ReceiptText,
  Plus,
  Search,
  ShoppingCart,
  Store,
  TriangleAlert,
  Trash2,
  UserRound,
  Wallet,
} from "lucide-react";
import AdminPanel from "./components/AdminPanel";
import CustomerAccount from "./components/CustomerAccount";
import { homeHighlights } from "./lib/highlights";
import { MenuImage, ProductDetails, Recommendations } from "./components/CheckoutExtras";
import { FALLBACK_BUSINESS_HOURS, FALLBACK_CATEGORIES, PUBLIC_FALLBACKS } from "./menuData";
import {
  composeDeliveryAddress,
  formatPostalCode,
  lookupPostalCode,
  normalizeText,
  postalCodeDigits,
  reverseGeocodeCoordinates,
  validateDeliveryPostalAddress,
  validateDeliveryAddressFields,
} from "./lib/address";
import { getBusinessStatus } from "./lib/businessHours";
import { evaluateOrderDelivery } from "./lib/delivery";
import { locateDeliveryAddress } from "./lib/geocodingProvider";
import { isTrustedDeliveryLocation, requestDeviceGps } from "./lib/location";
import { checkoutDraft, rebuildCartFromOrder, recommendProducts, savedAddressLocation, savedAddressToCheckout, invalidateEditedAddress, saveOptionalCheckoutAddress } from "./lib/customer";
import { createPostalZoneLocation } from "./lib/postalZone";
import {
  checkIsAdmin,
  deleteCustomerAddress,
  quoteDeliveryRoute,
  resolveDeliveryArea,
  getSession,
  loadCustomerAccount,
  loadStoreData,
  onAuthChange,
  placeOrder,
  requestPasswordReset,
  updatePassword,
  recoverOrder,
  saveCustomerAddress,
  saveCustomerProfile,
  signIn,
  signUpCustomer,
  signOut,
  subscribeToStoreChanges,
} from "./lib/api";

const STORAGE_KEY = "rafa-cart";
const CHECKOUT_STORAGE_KEY = "rafa-checkout-draft-v2";
const DELIVERY_ADDRESS_FIELDS = new Set(["postalCode", "street", "number", "neighborhood", "city", "state"]);
const EMPTY_CHECKOUT = {
  name: "", phone: "", postalCode: "", street: "", number: "", complement: "",
  neighborhood: "", city: "", state: "", reference: "", deliveryType: "entrega",
  deliveryMode: "own_delivery", payment: "pix", needsChange: false, changeFor: "", notes: "",
  locationFlow: null, saveAddress: false, accountChoice: "guest", accountEmail: "",
};
const EMPTY_STORE = {
  products: [],
  categories: FALLBACK_CATEGORIES,
  businessHours: FALLBACK_BUSINESS_HOURS,
  deliveryRanges: [],
  settings: PUBLIC_FALLBACKS,
  setupWarnings: [],
};

const paymentLabels = {
  pix: "Pix",
  dinheiro: "Dinheiro",
  credito: "Cartão de crédito",
  debito: "Cartão de débito",
};

function readCart() {
  try {
    const cart = JSON.parse(localStorage.getItem(STORAGE_KEY)) || [];
    return cart.map((item) => ({ ...item, qty: Math.min(50, item.qty) }));
  } catch {
    return [];
  }
}

function readCheckoutDraft() {
  try {
    const draft = JSON.parse(localStorage.getItem(CHECKOUT_STORAGE_KEY));
    return draft && typeof draft === "object" ? draft : {};
  } catch {
    return {};
  }
}

function money(value) {
  return new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" }).format(Number(value) || 0);
}

function moneyFromInput(value) {
  const normalized = String(value || "").trim().replace(/\s/g, "").replace(/^R\$/i, "").replace(/\./g, "").replace(",", ".");
  const number = Number(normalized);
  return Number.isFinite(number) ? money(number) : value;
}

function isSoldOut(product) {
  return product.status === "Esgotado";
}

function publicProducts(products) {
  return products.filter((product) => product.visible !== false);
}

function friendlyPasswordError(error) {
  if (error?.status === 429) return "Muitos pedidos em pouco tempo. Aguarde alguns minutos e tente novamente.";
  if (error?.code === "same_password") return "A nova senha precisa ser diferente da anterior.";
  if (error?.code === "weak_password") return "Escolha uma senha mais forte, com letras e números.";
  if (error?.name === "AuthSessionMissingError" || error?.status === 401 || error?.status === 403) return "Este link expirou. Peça outro em “Esqueci minha senha”.";
  return "Não foi possível concluir agora. Tente novamente ou fale com a loja.";
}

function friendlyOrderError(error) {
  const message = `${error?.code || ""} ${error?.message || ""} ${error?.details || ""}`;
  if (/AUTH_REQUIRED|JWT|refresh_token|session.*expired/i.test(message)) return "Sua sessão expirou ou não pôde ser validada. Entre novamente em Minha conta e volte ao checkout. Seu carrinho foi mantido.";
  if (/PGRST202|place_order_v4|SERVER_NOT_CONFIGURED/.test(message) || error?.status === 404) return "O serviço de pedidos está indisponível. Seu carrinho foi mantido. Entre em contato com a loja.";
  if (message.includes("CHECKOUT_ATTEMPT_CONFLICT")) return "Não foi possível recuperar esta tentativa. Confirme o pedido com a loja antes de começar outro.";
  if (message.includes("INVALID_CUSTOMER")) return "Informe um nome com pelo menos 2 caracteres e telefone com pelo menos 8 dígitos.";
  if (message.includes("INVALID_ADDRESS")) return "Confira a rua e o número do endereço de entrega.";
  if (message.includes("INVALID_QUANTITY")) return "Cada produto deve ter entre 1 e 50 unidades. Revise o carrinho.";
  if (message.includes("INVALID_PAYMENT")) return "Selecione uma forma de pagamento válida.";
  if (/ROUTING_UNAVAILABLE|Failed to fetch|FunctionsFetchError|NetworkError/i.test(message)) return "Não foi possível confirmar a resposta do serviço. Use “Verificar ou retomar pedido” para consultar a mesma tentativa.";
  if (message.includes("STORE_CLOSED")) return "O estabelecimento está fechado. O pedido não foi salvo nem enviado.";
  if (message.includes("LOCATION_REQUIRED")) return "Valide o endereço de entrega antes de finalizar o pedido.";
  if (message.includes("INVALID_LOCATION_SOURCE")) return "Confirme o local de entrega antes de finalizar.";
  if (message.includes("INVALID_LOCATION_ACCURACY")) return "A localização do aparelho não teve precisão suficiente. Tente novamente.";
  if (message.includes("INVALID_LOCATION_UNCERTAINTY")) return "Não foi possível validar este endereço. Revise os dados e tente novamente.";
  if (message.includes("DELIVERY_ZONE_NOT_FOUND")) return "Este endereço ainda não está disponível para cálculo automático de entrega.";
  if (message.includes("MAP_PIN_CONFIRMATION_REQUIRED")) return "Confirme o local de entrega no mapa antes de finalizar.";
  if (message.includes("ADDRESS_REQUIRES_CONFIRMATION")) return "Não conseguimos confirmar com segurança se este endereço está dentro da área de entrega.";
  if (message.includes("OUTSIDE_DELIVERY_AREA")) return "Este endereço está fora da nossa área de entrega.";
  if (message.includes("UBER_NOT_AVAILABLE")) return "Uber Entrega só fica disponível acima do limite da entrega própria.";
  if (message.includes("INVALID_ROUTE_DISTANCE") || message.includes("INVALID_ROUTE_DURATION")) return "Não foi possível validar a rota de entrega. Calcule novamente.";
  if (message.includes("BELOW_ONE_KM_BLOCKED")) return "Pedidos abaixo de 1 km estão bloqueados para entrega.";
  if (message.includes("DELIVERY_NOT_CONFIGURED") || message.includes("NO_DELIVERY_RANGE")) return "Não há uma taxa configurada para esta distância.";
  if (message.includes("PRODUCT_UNAVAILABLE")) return "Um produto do carrinho ficou indisponível. Revise o pedido.";
  if (message.includes("CUSTOMER_ADDRESS_FORBIDDEN")) return "Este endereço salvo não pertence à sua conta ou foi alterado. Selecione-o novamente.";
  if (message.includes("CUSTOMER_REQUIRED")) return "Entre novamente na sua conta para vincular este endereço.";
  if (message.includes("NOT_ADMIN")) return "Este usuário não está autorizado como administrador.";
  return error?.message || "Não foi possível finalizar o pedido.";
}

function App() {
  const initialDraftRef = useRef(readCheckoutDraft());
  const [store, setStore] = useState(EMPTY_STORE);
  const [loadingStore, setLoadingStore] = useState(true);
  const [cart, setCart] = useState(readCart);
  const [view, setView] = useState(() => initialDraftRef.current.view || "home");
  const [activeCategory, setActiveCategory] = useState(null);
  const [search, setSearch] = useState("");
  const [notice, setNotice] = useState(null);
  const [now, setNow] = useState(() => new Date());
  const [session, setSession] = useState(null);
  const [recoveringPassword, setRecoveringPassword] = useState(false);
  const [authLoading, setAuthLoading] = useState(true);
  const [adminAuthorized, setAdminAuthorized] = useState(false);
  const [adminAccessError, setAdminAccessError] = useState("");
  const [checkout, setCheckout] = useState(() => ({ ...EMPTY_CHECKOUT, ...(initialDraftRef.current.checkout || {}) }));
  const [deliveryLocation, setDeliveryLocation] = useState(() => initialDraftRef.current.deliveryLocation || null);
  const [postalCodeStatus, setPostalCodeStatus] = useState({ type: "idle", message: "" });
  const [addressValidationStatus, setAddressValidationStatus] = useState({ type: "idle", message: "" });
  const [validatingAddress, setValidatingAddress] = useState(false);
  const [pixCopyStatus, setPixCopyStatus] = useState("");
  const [cartAttentionActive, setCartAttentionActive] = useState(false);
  const [submittingOrder, setSubmittingOrder] = useState(false);
  const submittingRef = useRef(false);
  const [attempt, setAttempt] = useState(() => readCheckoutAttempt(sessionStorage) || readCheckoutAttempt(localStorage));
  const [receipt, setReceipt] = useState(null);
  const [receiptNotice, setReceiptNotice] = useState("");
  const receiptDialog = useRef(null);
  const receiptRestoredRef = useRef(false);
  const restoredPostalCodeRef = useRef(initialDraftRef.current.deliveryLocation ? postalCodeDigits(initialDraftRef.current.checkout?.postalCode) : "");
  const visibleReceipt = !authLoading && receipt
    && (receipt.customer_id ?? null) === (session?.user?.id ?? null) ? receipt : null;

  useEffect(() => {
    if (!visibleReceipt) return;
    setReceiptNotice("");
    if (receiptDialog.current && !receiptDialog.current.open) receiptDialog.current.showModal();
  }, [visibleReceipt]);

  // Quem foi ao banco pagar e voltou reencontra a confirmação do pedido.
  useEffect(() => {
    if (authLoading || receiptRestoredRef.current || !attempt || attempt.payload
      || (session?.user?.id ?? null) !== attempt.actorId) return;
    receiptRestoredRef.current = true;
    recoverOrder(attemptCredential(attempt), { expectedUserId: attempt.actorId })
      .then((order) => { if (!attempt.dismissed) setReceipt(order); })
      .catch((error) => { if (error.status === 404) saveAttempt(null); });
  }, [authLoading, session, attempt]);
  const [gpsLoading, setGpsLoading] = useState(false);
  const [selectedProduct, setSelectedProduct] = useState(null);
  const [account, setAccount] = useState({ profile: null, addresses: [], orders: [], setupRequired: false });
  const [accountLoading, setAccountLoading] = useState(false);
  const [accountPassword, setAccountPassword] = useState("");
  const geocodingAbortRef = useRef(null);
  const savedAddressAppliedRef = useRef(false);
  const returnToCheckoutRef = useRef(false);

  const showNotice = useCallback((message, type = "info") => {
    setNotice({ message, type });
    window.setTimeout(() => setNotice(null), 4200);
  }, []);

  const reloadStore = useCallback(async () => {
    try {
      const data = await loadStoreData();
      setStore(data);
      return data;
    } catch (error) {
      console.error("Erro ao carregar o Supabase:", error);
      showNotice("Não foi possível carregar os dados do Supabase.", "error");
      throw error;
    } finally {
      setLoadingStore(false);
    }
  }, [showNotice]);

  // O link de nova senha volta com o erro no endereço quando venceu ou já foi usado.
  useEffect(() => {
    if (!new URLSearchParams(window.location.hash.slice(1)).get("error_code")) return;
    window.history.replaceState(window.history.state, "", window.location.pathname);
    setView("account");
    showNotice("Este link expirou ou já foi usado. Peça outro em “Esqueci minha senha”.", "error");
  }, [showNotice]);

  const reloadAccount = useCallback(async () => {
    if (!session) {
      setAccount({ profile: null, addresses: [], orders: [], setupRequired: false });
      return null;
    }
    setAccountLoading(true);
    try {
      const data = await loadCustomerAccount();
      setAccount(data);
      setCheckout((current) => ({
        ...current,
        name: current.name || data.profile?.name || session.user?.user_metadata?.name || "",
        phone: current.phone || data.profile?.phone || session.user?.user_metadata?.phone || "",
        accountEmail: current.accountEmail || data.profile?.email || session.user?.email || "",
      }));
      return data;
    } catch (error) {
      if (error.code !== "PGRST205") showNotice(error.message, "error");
      return null;
    } finally {
      setAccountLoading(false);
    }
  }, [session, showNotice]);

  useEffect(() => {
    reloadStore().catch(() => {});
    const stopAuth = onAuthChange((nextSession, recovering) => {
      setSession(nextSession);
      if (!nextSession) setRecoveringPassword(false);
      if (!recovering) return;
      setRecoveringPassword(true);
      setView("account");
    });
    getSession().then(setSession).catch(() => setAuthLoading(false));
    const timer = window.setInterval(() => setNow(new Date()), 60_000);
    return () => {
      stopAuth();
      window.clearInterval(timer);
    };
  }, [reloadStore]);

  useEffect(() => {
    let active = true;
    if (!session) {
      setAdminAuthorized(false);
      setAdminAccessError("");
      setAuthLoading(false);
      return undefined;
    }
    setAuthLoading(true);
    checkIsAdmin()
      .then((authorized) => {
        if (!active) return;
        setAdminAuthorized(authorized);
        setAdminAccessError(authorized ? "" : "Este usuário não está na lista app_admins.");
      })
      .catch((error) => {
        if (!active) return;
        setAdminAuthorized(false);
        setAdminAccessError(error.code === "PGRST202" ? "Execute a migração SQL para ativar o acesso seguro." : error.message);
      })
      .finally(() => active && setAuthLoading(false));
    return () => {
      active = false;
    };
  }, [session]);

  // O pedido pode ter criado perfil, endereço e histórico: recarrega também quando a confirmação chega.
  useEffect(() => { reloadAccount().catch(() => {}); }, [reloadAccount, receipt?.id]);

  // Quem tem conta chega ao checkout com o endereço padrão já aplicado, uma vez por pedido.
  useEffect(() => {
    if (view !== "checkout" || !session || loadingStore || savedAddressAppliedRef.current || deliveryLocation) return;
    const blankForm = checkout.locationFlow === "address" && !checkout.postalCode && !checkout.street;
    if (checkout.deliveryType !== "entrega" || (checkout.locationFlow && !blankForm)) return;
    const address = account.addresses.find((item) => item.is_default) || account.addresses[0];
    if (!address) return;
    savedAddressAppliedRef.current = true;
    useSavedAddress(address);
  }, [view, session, loadingStore, account.addresses, checkout.deliveryType, checkout.locationFlow, deliveryLocation]);

  useEffect(() => {
    let debounce;
    const unsubscribe = subscribeToStoreChanges(() => {
      window.clearTimeout(debounce);
      debounce = window.setTimeout(() => reloadStore().catch(() => {}), 250);
    });
    return () => {
      window.clearTimeout(debounce);
      unsubscribe();
    };
  }, [reloadStore]);

  useEffect(() => localStorage.setItem(STORAGE_KEY, JSON.stringify(cart)), [cart]);

  useEffect(() => {
    localStorage.setItem(CHECKOUT_STORAGE_KEY, JSON.stringify(checkoutDraft(checkout, deliveryLocation, view)));
  }, [checkout, deliveryLocation, view]);

  useEffect(() => {
    if (checkout.locationFlow !== "address") {
      setPostalCodeStatus({ type: "idle", message: "" });
      return undefined;
    }
    const postalCode = postalCodeDigits(checkout.postalCode);
    // Ao recarregar a página, o endereço já calculado continua valendo.
    if (postalCode && postalCode === restoredPostalCodeRef.current) return undefined;
    restoredPostalCodeRef.current = "";
    if (postalCode.length !== 8) {
      setPostalCodeStatus({ type: "idle", message: "" });
      return undefined;
    }

    const controller = new AbortController();
    setPostalCodeStatus({ type: "loading", message: "Consultando CEP..." });
    lookupPostalCode(postalCode, { signal: controller.signal })
      .then((address) => {
        setCheckout((current) => {
          if (postalCodeDigits(current.postalCode) !== postalCode) return current;
          return {
            ...current,
            postalCode: address.postalCode,
            street: address.street,
            neighborhood: address.neighborhood,
            city: address.city,
            state: address.state,
          };
        });
        setDeliveryLocation(null);
        setAddressValidationStatus({ type: "idle", message: "" });
        setPostalCodeStatus({ type: "success", message: "CEP encontrado. Confira e complete o endereço." });
      })
      .catch((error) => {
        if (error.name === "AbortError") return;
        setPostalCodeStatus({ type: "error", message: error.message });
      });
    return () => controller.abort();
  }, [checkout.postalCode, checkout.locationFlow]);

  const status = getBusinessStatus(store.businessHours, now, store.settings.timezone);
  const visibleProducts = useMemo(() => publicProducts(store.products), [store.products]);
  const visibleCategories = useMemo(() => store.categories.filter((category) => category.active !== false), [store.categories]);
  const cartLines = useMemo(
    () => cart.map((item) => {
      const product = visibleProducts.find((candidate) => candidate.id === item.id);
      return product ? { ...item, product, lineTotal: Number(product.price) * item.qty } : null;
    }).filter(Boolean),
    [cart, visibleProducts],
  );
  const cartCount = cartLines.reduce((sum, item) => sum + item.qty, 0);

  useEffect(() => {
    let attentionTimeout;
    if (cartCount <= 0) {
      setCartAttentionActive(false);
      return undefined;
    }

    const attentionInterval = window.setInterval(() => {
      setCartAttentionActive(true);
      window.clearTimeout(attentionTimeout);
      attentionTimeout = window.setTimeout(() => setCartAttentionActive(false), 680);
    }, 3000);

    return () => {
      window.clearInterval(attentionInterval);
      window.clearTimeout(attentionTimeout);
    };
  }, [cartCount]);

  const subtotal = cartLines.reduce((sum, item) => sum + item.lineTotal, 0);
  const deliveryAssessment = evaluateOrderDelivery(
    checkout.deliveryType,
    deliveryLocation,
    store.deliveryRanges,
    store.settings,
  );
  const uberSelected = checkout.deliveryType === "entrega"
    && checkout.deliveryMode === "uber"
    && deliveryAssessment.uberAvailable;
  const deliveryAllowed = deliveryAssessment.allowed || uberSelected;
  const deliveryFee = deliveryAssessment.allowed ? deliveryAssessment.fee : 0;
  const isCardPayment = ["credito", "debito"].includes(checkout.payment);
  const cardFee = isCardPayment ? (subtotal + deliveryFee) * (Number(store.settings.card_fee_percent) || 0) / 100 : 0;
  const total = subtotal + deliveryFee + cardFee;
  const currentCategory = visibleCategories.find((category) => category.id === activeCategory) || visibleCategories[0];
  const filteredProducts = useMemo(() => {
    const term = normalizeText(search);
    if (!term) return [];
    return visibleProducts.filter((product) => [
      product.name,
      product.description,
      visibleCategories.find((category) => category.id === product.category)?.name,
    ].some((text) => normalizeText(text).includes(term)));
  }, [search, visibleProducts, visibleCategories]);
  const highlights = useMemo(() => homeHighlights(visibleProducts, visibleCategories), [visibleProducts, visibleCategories]);
  const cartQty = Object.fromEntries(cart.map((item) => [item.id, item.qty]));
  const recommendations = useMemo(
    () => recommendProducts(visibleProducts, cart, { storeOpen: status.open }),
    [visibleProducts, cart, status.open],
  );

  function openView(nextView) {
    returnToCheckoutRef.current = false;
    setSearch("");
    setView(nextView);
    window.scrollTo(0, 0);
  }

  // O botão voltar do celular percorre as telas em vez de sair do cardápio.
  const searching = Boolean(search.trim());
  useEffect(() => {
    const current = window.history.state;
    const sameScreen = current?.view === view && current.activeCategory === activeCategory;
    if (sameScreen && current.searching === searching) return;
    const next = { view, activeCategory, searching };
    if (!current?.view || (sameScreen && !searching)) window.history.replaceState(next, "");
    else window.history.pushState(next, "");
  }, [view, activeCategory, searching]);

  useEffect(() => {
    const onPopState = ({ state }) => {
      setSearch("");
      setSelectedProduct(null);
      setActiveCategory(state?.activeCategory ?? null);
      setView(state?.view || "home");
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  function openCategory(categoryId) {
    setActiveCategory(categoryId);
    setSearch("");
    setView("category");
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  function addToCart(product, quantity = 1) {
    if (isSoldOut(product)) return showNotice("Produto esgotado não pode ser adicionado.", "error");
    const safeQuantity = Math.max(1, Math.min(50, Number(quantity) || 1));
    setCart((current) => {
      const existing = current.find((item) => item.id === product.id);
      return existing
        ? current.map((item) => item.id === product.id ? { ...item, qty: Math.min(50, item.qty + safeQuantity) } : item)
        : [...current, { id: product.id, qty: safeQuantity }];
    });
    setSelectedProduct(null);
  }

  function updateQty(productId, delta) {
    setCart((current) => current.map((item) => item.id === productId ? { ...item, qty: Math.max(0, Math.min(50, item.qty + delta)) } : item).filter((item) => item.qty > 0));
  }

  function setCheckoutField(field, value) {
    const changesValidatedManualAddress = DELIVERY_ADDRESS_FIELDS.has(field) && checkout.locationFlow !== "gps";
    if (changesValidatedManualAddress || field === "deliveryType") {
      geocodingAbortRef.current?.abort();
      setValidatingAddress(false);
      setDeliveryLocation(null);
      setAddressValidationStatus({ type: "idle", message: "" });
    }
    if (field === "deliveryType") savedAddressAppliedRef.current = false;
    setCheckout((current) => {
      const next = { ...current, [field]: value };
      if (changesValidatedManualAddress || field === "deliveryType") next.deliveryMode = "own_delivery";
      if (field === "deliveryType") Object.assign(next, { locationFlow: null, customerAddressId: null });
      if (field === "locationFlow") Object.assign(next, { customerAddressId: null, deliveryMode: "own_delivery" });
      if (field === "payment" && value !== "dinheiro") Object.assign(next, { needsChange: false, changeFor: "" });
      if (field === "needsChange" && !value) next.changeFor = "";
      return next;
    });
  }

  async function resolveDeliveryCoordinates(coordinates) {
    const route = await quoteDeliveryRoute(coordinates).catch((error) => {
      if (error.code === "AUTH_REQUIRED") throw error;
      throw new Error("Não foi possível calcular a entrega agora. Tente novamente.");
    });
    const location = {
      ...coordinates,
      km: Number(route.distanceKm),
      routeSource: route.routeSource,
      routeDurationMinutes: route.durationMinutes,
    };
    const assessment = evaluateOrderDelivery("entrega", location, store.deliveryRanges, store.settings);
    return { location, assessment };
  }

  async function acceptResolvedLocation(coordinates) {
    const request = geocodingAbortRef.current;
    const { location, assessment } = await resolveDeliveryCoordinates(coordinates);
    if (request?.signal.aborted || geocodingAbortRef.current !== request) return;
    setDeliveryLocation(location);
    setCheckout((current) => ({ ...current, deliveryMode: "own_delivery" }));
    setAddressValidationStatus({
      type: assessment.allowed ? "success" : "outside",
      message: assessment.allowed ? "Local de entrega confirmado." : "Este endereço fica fora da nossa área de entrega própria.",
    });
  }

  function chooseManualAddress({ preserveFields = false } = {}) {
    geocodingAbortRef.current?.abort();
    setValidatingAddress(false);
    setDeliveryLocation(null);
    setAddressValidationStatus({ type: "idle", message: "" });
    setCheckout((current) => ({
      ...current,
      ...(preserveFields ? {} : { postalCode: "", street: "", number: "", complement: "", neighborhood: "", city: "", state: "", reference: "" }),
      locationFlow: "address",
      customerAddressId: null,
      deliveryMode: "own_delivery",
    }));
  }

  async function useDeviceLocation() {
    if (gpsLoading) return;
    geocodingAbortRef.current?.abort();
    setValidatingAddress(false);
    const controller = new AbortController();
    geocodingAbortRef.current = controller;
    setGpsLoading(true);
    setDeliveryLocation(null);
    setCheckout((current) => ({ ...current, locationFlow: "gps", customerAddressId: null, deliveryMode: "own_delivery" }));
    setAddressValidationStatus({ type: "loading", message: "Obtendo a localização precisa do aparelho..." });
    try {
      const gps = await requestDeviceGps({ confirmed: true });
      if (controller.signal.aborted) return;
      await acceptResolvedLocation({ ...gps, locationSource: "gps", geocodingSource: null });
      if (controller.signal.aborted) return;
      try {
        const resolved = await reverseGeocodeCoordinates(gps);
        if (controller.signal.aborted) return;
        setCheckout((current) => current.locationFlow !== "gps" ? current : ({
          ...current,
          street: resolved.street || current.street,
          neighborhood: resolved.neighborhood || current.neighborhood,
          city: resolved.city || current.city,
          state: resolved.state || current.state,
          postalCode: resolved.postalCode || current.postalCode,
        }));
        setDeliveryLocation((current) => current ? { ...current, geocodingSource: resolved.geocodingSource } : current);
      } catch (error) {
        if (error.name !== "AbortError") console.warn("Reverse geocoding indisponível:", error.message);
      }
    } catch (error) {
      if (controller.signal.aborted) return;
      setDeliveryLocation(null);
      setAddressValidationStatus({
        type: "gps-error",
        message: error.code === "GPS_INACCURATE"
          ? error.message
          : "Não conseguimos acessar sua localização. Informe o endereço manualmente.",
      });
    } finally {
      setGpsLoading(false);
    }
  }

  async function useSavedAddress(address) {
    geocodingAbortRef.current?.abort();
    setValidatingAddress(false);
    const controller = new AbortController();
    geocodingAbortRef.current = controller;
    setDeliveryLocation(null);
    const fields = savedAddressToCheckout(address);
    setCheckout((current) => ({
      ...current, ...fields, deliveryType: "entrega", locationFlow: "saved", customerAddressId: address.id,
      deliveryMode: "own_delivery", saveAddress: false,
    }));
    // Manual addresses (including postal exceptions) must be resolved from their
    // current text. Coordinates can be absent or left over from an earlier edit.
    const gps = {
      latitude: address.latitude, longitude: address.longitude,
      source: "gps", locationSource: "gps", precision: "exact",
      accuracy: address.location_accuracy, geocodingSource: address.geocoding_source || null,
    };
    if (address.location_source !== "gps" || !isTrustedDeliveryLocation(gps)) {
      // Cadastro incompleto abre o formulário e, depois de completado, corrige o endereço salvo.
      if (validateDeliveryAddressFields(fields)) setCheckout((current) => ({ ...current, locationFlow: "address", saveAddress: true }));
      await validateDeliveryAddress(fields, savedAddressLocation(address));
      return;
    }
    setAddressValidationStatus({ type: "loading", message: "Recalculando a entrega para o endereço salvo..." });
    try {
      await acceptResolvedLocation(gps);
    } catch (error) {
      if (controller.signal.aborted) return;
      setDeliveryLocation(null);
      setAddressValidationStatus({ type: "error", message: friendlyOrderError(error) });
    }
  }

  function recalculateDelivery() {
    const saved = checkout.locationFlow === "saved" && account.addresses.find((item) => item.id === checkout.customerAddressId);
    return saved ? useSavedAddress(saved) : validateDeliveryAddress();
  }

  function editSavedAddress(address) {
    // A consulta do CEP não pode trocar a rua que o cliente salvou.
    restoredPostalCodeRef.current = postalCodeDigits(address.postcode);
    geocodingAbortRef.current?.abort();
    setValidatingAddress(false);
    setDeliveryLocation(null);
    setAddressValidationStatus({ type: "idle", message: "" });
    setCheckout((current) => ({
      ...current,
      ...savedAddressToCheckout(address),
      locationFlow: "address",
      customerAddressId: address.id,
      deliveryMode: "own_delivery",
      saveAddress: true,
    }));
  }

  async function validateDeliveryAddress(address = checkout, savedLocation = null) {
    const validationMessage = validateDeliveryAddressFields(address);
    if (validationMessage) {
      setAddressValidationStatus({ type: "error", message: validationMessage });
      return;
    }

    geocodingAbortRef.current?.abort();
    setValidatingAddress(false);
    const controller = new AbortController();
    geocodingAbortRef.current = controller;
    setDeliveryLocation(null);
    setValidatingAddress(true);
    setAddressValidationStatus({ type: "loading", message: "Localizando o endereço..." });
    try {
      const postalAddress = await validateDeliveryPostalAddress(address, { signal: controller.signal });
      setAddressValidationStatus({ type: "loading", message: "Verificando disponibilidade da entrega..." });
      const zone = await resolveDeliveryArea(address.postalCode, { signal: controller.signal });
      if (controller.signal.aborted) return;
      const administrativeLocation = createPostalZoneLocation(zone, address.postalCode);
      if (administrativeLocation) {
        setDeliveryLocation({ ...administrativeLocation, locationSource: "address", geocodingSource: "postal_zone" });
        setAddressValidationStatus({ type: "success", message: "Entrega disponível para o endereço informado." });
        return;
      }

      setAddressValidationStatus({ type: "loading", message: "Localizando o endereço..." });
      const maximumDeliveryDistanceKm = Number(store.settings.maximum_delivery_distance_km);
      const coordinates = await locateDeliveryAddress(address, {
        signal: controller.signal,
        postalAddress,
        origin: {
          latitude: Number(store.settings.store_latitude),
          longitude: Number(store.settings.store_longitude),
        },
        maximumCandidateDistanceKm: Number.isFinite(maximumDeliveryDistanceKm)
          ? Math.max(maximumDeliveryDistanceKm * 2, maximumDeliveryDistanceKm + 2)
          : undefined,
      }).catch((error) => {
        // Mapa fora do ar ou sem a rua: vale a posição já confirmada deste endereço.
        if (savedLocation && ["ADDRESS_NOT_PRECISE", "GEOCODING_UNAVAILABLE"].includes(error.code)) return savedLocation;
        throw error;
      });
      if (controller.signal.aborted) return;
      if (!isTrustedDeliveryLocation(coordinates)) {
        setAddressValidationStatus({ type: "error", message: "O endereço não pôde ser localizado com precisão." });
        return;
      }
      setAddressValidationStatus({ type: "loading", message: "Calculando a rota de entrega..." });
      await acceptResolvedLocation({
        ...coordinates,
        locationSource: "address",
        geocodingSource: coordinates.source,
      });
    } catch (error) {
      if (controller.signal.aborted || error.name === "AbortError") return;
      if (error.code === "ADDRESS_NOT_PRECISE") {
        setAddressValidationStatus({
          type: "unavailable",
          message: "Este endereço ainda não está disponível para entrega.",
        });
        return;
      }
      setAddressValidationStatus({
        type: "error",
        message: friendlyOrderError(error),
      });
    } finally {
      if (geocodingAbortRef.current === controller) {
        geocodingAbortRef.current = null;
        setValidatingAddress(false);
      }
    }
  }

  function changeDeliveryLocation() {
    geocodingAbortRef.current?.abort();
    setValidatingAddress(false);
    setDeliveryLocation(null);
    setAddressValidationStatus({ type: "idle", message: "" });
    setCheckout((current) => ({
      ...current,
      locationFlow: null,
      customerAddressId: null,
      deliveryMode: "own_delivery",
    }));
  }

  function reviewDeliveryAddress() {
    geocodingAbortRef.current?.abort();
    setValidatingAddress(false);
    setDeliveryLocation(null);
    setAddressValidationStatus({ type: "idle", message: "" });
    if (checkout.street) restoredPostalCodeRef.current = postalCodeDigits(checkout.postalCode);
    setCheckout((current) => ({ ...current, locationFlow: "address", deliveryMode: "own_delivery" }));
    window.setTimeout(() => document.getElementById("delivery-number")?.focus(), 0);
  }

  async function copyPixKey() {
    if (checkoutTestMode) return;
    try {
      await navigator.clipboard.writeText(store.settings.pix_key);
      setPixCopyStatus("Chave copiada ✓");
    } catch {
      setPixCopyStatus("Não foi possível copiar. Toque e segure na chave.");
    }
    window.setTimeout(() => setPixCopyStatus(""), 2400);
  }

  function buildWhatsappMessage(order) {
    const itemLines = (order.items || order.order_items || []).map((item) => `• ${item.quantity}x ${item.name || item.product_name}`).join("\n");
    const paymentLines = order.payment_method === "dinheiro"
      ? ["Pagamento: Dinheiro", order.needs_change ? `Troco para: ${moneyFromInput(order.change_for)}` : ""]
      : [`💳 ${paymentLabels[order.payment_method]}`];
    const uberLines = order.delivery_mode === "uber"
      ? [
          "🚗 MÉTODO DE ENTREGA",
          "Uber solicitado pelo cliente",
          "Cliente irá solicitar o Uber para retirada na loja.",
          "📍 DESTINO INFORMADO",
          order.address || "",
          order.distance_km != null ? `Distância estimada da rota: ${Number(order.distance_km).toFixed(2)} km` : "",
          "Taxa da loja: R$ 0,00",
          "Uber pago separadamente pelo cliente.",
        ]
      : [];
    return [
      "🍔 NOVO PEDIDO",
      `Código: ${String(order.id).slice(0, 8)}`,
      `👤 ${order.customer_name}`,
      `📞 ${order.customer_phone}`,
      order.delivery_mode !== "uber" ? `📍 ${order.delivery_type === "retirada" ? "Retirada no local" : order.address || ""}` : "",
      order.delivery_mode !== "uber" && order.delivery_type === "entrega" && order.distance_km != null ? `Distância da rota: ${Number(order.distance_km).toFixed(2)} km` : "",
      ...uberLines,
      "🛒 Itens",
      itemLines,
      `Subtotal: ${money(order.subtotal)}`,
      `${order.delivery_mode === "uber" ? "Entrega da loja" : "Taxa de entrega"}: ${money(order.delivery_fee)}`,
      Number(order.card_fee) > 0 ? `Taxa do cartão: ${money(order.card_fee)}` : "",
      `💰 Total: ${money(order.total)}`,
      ...paymentLines,
      order.notes ? `📝 ${order.notes}` : "📝 Sem observação",
    ].filter(Boolean).join("\n");
  }

  function customerAddressPayload() {
    const saved = account.addresses.find((item) => item.id === checkout.customerAddressId);
    return {
      id: checkout.customerAddressId || undefined,
      label: saved?.label || "Casa",
      street: checkout.street,
      number: checkout.number,
      complement: checkout.complement,
      reference: checkout.reference,
      neighborhood: checkout.neighborhood,
      city: checkout.city,
      state: checkout.state,
      postcode: checkout.postalCode,
      latitude: deliveryLocation?.latitude,
      longitude: deliveryLocation?.longitude,
      location_source: deliveryLocation?.locationSource || (checkout.locationFlow === "gps" ? "gps" : "address"),
      location_accuracy: deliveryLocation?.accuracy ?? null,
      geocoding_source: deliveryLocation?.geocodingSource || (deliveryLocation?.source === "gps" ? null : deliveryLocation?.source),
      is_default: saved ? saved.is_default : true,
    };
  }

  async function prepareCustomerForOrder() {
    let activeSession = session;
    if (!activeSession && checkout.accountChoice === "save") {
      if (!checkout.accountEmail.trim() || accountPassword.length < 6) {
        throw new Error("Informe um e-mail válido e uma senha com pelo menos 6 caracteres.");
      }
      const result = await signUpCustomer({
        email: checkout.accountEmail,
        password: accountPassword,
        name: checkout.name,
        phone: checkout.phone,
      }).catch(() => {
        throw new Error("Não foi possível criar sua conta. Entre na conta existente ou selecione Continuar sem cadastro para comprar.");
      });
      activeSession = result.session;
      if (!activeSession) {
        showNotice("Conta criada aguardando confirmação de e-mail. Este pedido seguirá como visitante.", "info");
        return null;
      }
      setSession(activeSession);
    }
    if (!activeSession) return null;

    // v4 already creates/updates the profile transactionally with the order.
    // A separate profile write is needed only for the optional saved address FK.
    if (checkout.deliveryType === "entrega" && (checkout.saveAddress || checkout.accountChoice === "save")) {
      try {
        const saved = await saveOptionalCheckoutAddress({
          saveProfile: !account.profile
            ? (signal) => saveCustomerProfile({ name: checkout.name, phone: checkout.phone, email: activeSession.user.email }, { signal })
            : null,
          saveAddress: (signal) => saveCustomerAddress(customerAddressPayload(), { signal }),
        });
        setCheckout((current) => ({ ...current, customerAddressId: saved.id }));
        return saved.id;
      } catch {
        showNotice("Não foi possível salvar o endereço na conta. O pedido continuará com o endereço informado.", "info");
        return null;
      }
    }
    // O servidor recusa o vínculo se as coordenadas mudarem; só o GPS salvo as repete sem recalcular.
    return checkout.deliveryType === "entrega" && checkout.locationFlow === "saved" && deliveryLocation?.locationSource === "gps" ? checkout.customerAddressId || null : null;
  }

  async function finishOrder(event) {
    event.preventDefault();
    if (submittingRef.current || readCheckoutAttempt(sessionStorage)?.payload) return;
    const freshStatus = getBusinessStatus(store.businessHours, new Date(), store.settings.timezone);
    if (!freshStatus.open) {
      showNotice(`Estamos fechados. Próxima abertura: ${freshStatus.nextLabel}.`, "error");
      return;
    }
    if (!cartLines.length) return showNotice("Adicione pelo menos um produto ao carrinho.", "error");
    const addressValidationMessage = checkout.deliveryType === "entrega"
      ? !checkout.locationFlow ? "Informe o endereço de entrega." : checkout.locationFlow === "gps" || (checkout.locationFlow === "saved" && deliveryLocation?.locationSource === "gps")
        ? (!checkout.street.trim() ? "Informe a rua do endereço de entrega." : !checkout.number.trim() ? "Informe o número do endereço de entrega." : "")
        : validateDeliveryAddressFields(checkout)
      : "";
    if (addressValidationMessage) return showNotice(addressValidationMessage, "error");
    if (checkout.deliveryType === "entrega" && !isTrustedDeliveryLocation(deliveryLocation)) {
      if (["address", "saved"].includes(checkout.locationFlow)) {
        showNotice("Calculando a entrega. Confira a taxa e toque em enviar novamente.");
        if (!validatingAddress) await recalculateDelivery();
        return;
      }
      return showNotice("Confirme o local de entrega antes de finalizar.", "error");
    }
    if (checkout.deliveryType === "entrega" && !deliveryAllowed) return showNotice(deliveryAssessment.message, "error");
    if (checkout.payment === "dinheiro" && checkout.needsChange && !checkout.changeFor.trim()) return showNotice("Informe para quanto precisa de troco.", "error");

    submittingRef.current = true;
    setSubmittingOrder(true);
    try {
      const customerAddressId = await prepareCustomerForOrder();
      const payload = {
        customer_name: checkout.name,
        customer_phone: checkout.phone,
        address: checkout.deliveryType === "entrega" ? composeDeliveryAddress(checkout) : null,
        reference: checkout.reference || null,
        delivery_type: checkout.deliveryType,
        delivery_mode: checkout.deliveryType === "entrega" ? checkout.deliveryMode : null,
        payment_method: checkout.payment,
        needs_change: checkout.needsChange,
        change_for: checkout.changeFor || null,
        notes: checkout.notes || null,
        customer_address_id: customerAddressId,
        street: checkout.deliveryType === "entrega" ? checkout.street : null,
        number: checkout.deliveryType === "entrega" ? checkout.number : null,
        complement: checkout.deliveryType === "entrega" ? checkout.complement || null : null,
        neighborhood: checkout.deliveryType === "entrega" ? checkout.neighborhood || null : null,
        city: checkout.deliveryType === "entrega" ? checkout.city || null : null,
        state: checkout.deliveryType === "entrega" ? checkout.state || null : null,
        latitude: checkout.deliveryType === "entrega" ? deliveryLocation?.latitude : null,
        longitude: checkout.deliveryType === "entrega" ? deliveryLocation?.longitude : null,
        location_source: checkout.deliveryType === "entrega" ? (deliveryLocation?.locationSource || (checkout.locationFlow === "gps" ? "gps" : "address")) : null,
        geocoding_source: checkout.deliveryType === "entrega" ? (deliveryLocation?.geocodingSource || (deliveryLocation?.source === "gps" ? null : deliveryLocation?.source)) : null,
        postal_code: checkout.deliveryType === "entrega" ? postalCodeDigits(checkout.postalCode) : null,
        location_accuracy_m: checkout.deliveryType === "entrega" ? deliveryLocation?.accuracy ?? null : null,
        location_uncertainty_m: null,
        items: cartLines.map((item) => ({ product_id: item.id, quantity: item.qty })),
      };
      const activeSession = await getSession();
      if (session?.user?.id && activeSession?.user?.id !== session.user.id) {
        throw new Error("Sua sessão mudou. Entre novamente para finalizar.");
      }
      const next = createCheckoutAttempt(activeSession?.user?.id ?? null, payload);
      saveAttempt(next);
      await sendAttempt(next);
    } catch (error) {
      console.error("Erro ao finalizar pedido:", error);
      showNotice(friendlyOrderError(error), "error");
      void reloadStore().catch(() => {});
    } finally {
      submittingRef.current = false;
      setSubmittingOrder(false);
    }
  }

  function saveAttempt(next) {
    // O pedido em envio pertence a esta aba; o comprovante sobrevive ao fechamento dela.
    writeCheckoutAttempt(sessionStorage, next?.payload ? next : null);
    if (!next?.payload) writeCheckoutAttempt(localStorage, next);
    setAttempt(next);
  }

  async function sendAttempt(next) {
    let order;
    try {
      order = await placeOrder(next.payload, { attempt: attemptCredential(next), expectedUserId: next.actorId });
    } catch (error) {
      // A transport failure can follow a committed order. Keep the same attempt.
      // A 400 is a definite refusal: the server looks for the committed order first.
      if (error.status === 400) saveAttempt(null);
      throw error;
    }
    if (!order?.id) throw new Error("Não foi possível confirmar a resposta. Verifique a mesma tentativa.");
    saveAttempt(completedAttempt(next));
    receiptRestoredRef.current = true;
    setReceipt(order);
    setCart([]);
    setView("home");
    localStorage.removeItem(CHECKOUT_STORAGE_KEY);
    savedAddressAppliedRef.current = false;
    setCheckout(EMPTY_CHECKOUT);
    setDeliveryLocation(null);
    setAccountPassword("");
  }

  async function resumeAttempt() {
    if (!attempt || submittingRef.current || authLoading) return;
    submittingRef.current = true;
    setSubmittingOrder(true);
    try {
      if (attempt.payload) await sendAttempt(attempt);
      else setReceipt(await recoverOrder(attemptCredential(attempt), { expectedUserId: attempt.actorId }));
    } catch (error) {
      if (!attempt.payload && error.status === 404) saveAttempt(null);
      showNotice(error.status === 404 ? "Esta confirmação não está mais disponível." : friendlyOrderError(error), "error");
    } finally {
      submittingRef.current = false;
      setSubmittingOrder(false);
    }
  }

  function closeReceipt() {
    setReceipt(null);
    if (attempt && !attempt.payload) saveAttempt({ ...attempt, dismissed: true });
  }

  async function loginCustomer(email, password) {
    try {
      const nextSession = await signIn(email, password);
      setSession(nextSession);
      setCheckout((current) => ({ ...current, accountChoice: "guest" }));
      if (returnToCheckoutRef.current) setView("checkout");
      returnToCheckoutRef.current = false;
      showNotice("Conta acessada com sucesso.", "success");
    } catch (error) {
      showNotice(error.message === "Invalid login credentials" ? "E-mail ou senha inválidos." : error.message, "error");
      throw error;
    }
  }

  async function sendPasswordReset(email) {
    try { await requestPasswordReset(email); }
    catch (error) { showNotice(friendlyPasswordError(error), "error"); throw error; }
  }

  async function saveNewPassword(password) {
    try { await updatePassword(password); setRecoveringPassword(false); showNotice("Senha alterada. Você já está na sua conta.", "success"); }
    catch (error) { showNotice(friendlyPasswordError(error), "error"); throw error; }
  }

  async function saveProfileFromAccount(profile) {
    try { await saveCustomerProfile(profile); await reloadAccount(); showNotice("Perfil salvo.", "success"); }
    catch (error) { showNotice(error.message, "error"); throw error; }
  }

  async function saveAddressFromAccount(address) {
    try { await saveCustomerAddress(invalidateEditedAddress(address, account.addresses.find((saved) => saved.id === address.id))); await reloadAccount(); showNotice("Endereço salvo.", "success"); }
    catch (error) { showNotice(error.message, "error"); throw error; }
  }

  async function removeAddressFromAccount(addressId) {
    try { await deleteCustomerAddress(addressId); await reloadAccount(); showNotice("Endereço removido.", "success"); }
    catch (error) { showNotice(error.message, "error"); }
  }

  function repeatOrder(order) {
    const rebuilt = rebuildCartFromOrder(order, visibleProducts);
    if (!rebuilt.cart.length) return showNotice("Os itens deste pedido não estão disponíveis no momento.", "error");
    setCart(rebuilt.cart);
    setView("cart");
    showNotice(
      rebuilt.unavailable.length
        ? `Carrinho atualizado. Itens indisponíveis ignorados: ${rebuilt.unavailable.join(", ")}.`
        : "Pedido reconstruído com preços atuais. Revise o carrinho.",
      rebuilt.unavailable.length ? "info" : "success",
    );
  }

  async function logoutAdmin() {
    try { await signOut(); setSession(null); showNotice("Sessão encerrada."); }
    catch (error) { showNotice(error.message, "error"); }
  }

  const rowProps = { cartQty, onAdd: addToCart, onQty: updateQty, onOpen: setSelectedProduct };
  const categoryChips = (selected) => <nav className="category-chips" aria-label="Categorias">{visibleCategories.map((category) => <button key={category.id} type="button" aria-pressed={category.id === selected} onClick={() => openCategory(category.id)}>{category.name}</button>)}</nav>;

  return (
    <div className={view === "admin" ? "app-shell admin-shell" : "app-shell"}>
      {checkoutTestMode && <p role="status">HOMOLOGAÇÃO — pedidos fictícios, sem pagamento ou entrega.</p>}
      {!authLoading && attempt?.payload && (session?.user?.id ?? null) !== attempt.actorId &&
        <p role="status">Volte à sessão que iniciou o pedido para verificar a tentativa pendente.</p>}
      {!authLoading && !receipt && attempt && (session?.user?.id ?? null) === attempt.actorId &&
        <button className="recover-order" type="button" disabled={submittingOrder} onClick={resumeAttempt}>{attempt.payload ? "Verificar ou retomar pedido" : "Ver meu último pedido"}</button>}
      {visibleReceipt &&
        <dialog ref={receiptDialog} className="account-card receipt-dialog" aria-labelledby="receipt-title" onClose={closeReceipt}>
          <h2 id="receipt-title">Pedido registrado #{String(receipt.id).slice(0, 8)}</h2>
          <p>Total: {money(receipt.total)}. Agora envie o pedido para a loja pelo WhatsApp.</p>
          {!checkoutTestMode && <a className="primary-action whatsapp-action" href={`https://wa.me/${store.settings.whatsapp_number}?text=${encodeURIComponent(buildWhatsappMessage(receipt))}`} target="_blank" rel="noopener noreferrer"><MessageCircle size={19} />Enviar pedido no WhatsApp</a>}
          <div className="saved-address-actions">
          {checkoutTestMode && <button type="button" onClick={() => setReceiptNotice("WhatsApp indisponível no teste. Seu pedido continua registrado.")}>Reabrir WhatsApp (simulação)</button>}
          <button type="button" onClick={async () => {
            try {
              await navigator.clipboard.writeText(buildWhatsappMessage(receipt));
              setReceiptNotice("Mensagem copiada.");
            } catch {
              setReceiptNotice("Não foi possível copiar a mensagem.");
            }
          }}>Copiar mensagem</button>
          </div>
          <p role="status">{receiptNotice}</p>
          {!checkoutTestMode && visibleReceipt.payment_method === "pix" && <PixPaymentCard settings={store.settings} copyStatus={pixCopyStatus} onCopy={copyPixKey} />}
          <button className="receipt-close" type="button" onClick={() => receiptDialog.current.close()}>Fechar confirmação</button>
        </dialog>}
      <header className="topbar">
        <button className="brand-button" onClick={() => openView("home")} aria-label="Início"><img src={store.settings.brand_logo_url} alt={store.settings.store_name} /></button>
        <div className="store-chip"><span className={status.open ? "pulse open" : "pulse"} /><div><strong>{status.label}</strong><small>{status.detail}</small></div></div>
        <button className="account-button" onClick={() => openView("account")} aria-label="Minha conta"><UserRound size={21} />{session && <span className="session-dot" />}</button>
      </header>

      <main>
        {view === "category" && <section className="search-wrap"><Search size={18} /><input type="search" value={search} onChange={(event) => setSearch(event.target.value)} placeholder="Buscar no cardápio" aria-label="Buscar no cardápio" /></section>}
        {notice && <div className={`notice ${notice.type}`}>{notice.message}</div>}
        {loadingStore && <div className="notice">Carregando cardápio...</div>}

        {view === "category" && categoryChips(search.trim() ? null : currentCategory?.id)}
        {view === "category" && <ProductList title={search.trim() ? "Resultado" : currentCategory?.name || "Cardápio"} products={search.trim() ? filteredProducts : visibleProducts.filter((product) => product.category === currentCategory?.id)} {...rowProps} />}

        {view === "home" && <><h1 className="hero"><img src={store.settings.brand_hero_url} alt={store.settings.store_name} /></h1>{categoryChips(null)}
          {highlights.bestSellers.length > 0 && <section className="home-section"><h2>Mais pedidos</h2><div className="best-sellers">{highlights.bestSellers.map((product) => <ProductCard key={product.id} product={product} {...rowProps} />)}</div></section>}
          {highlights.toShare.length > 0 && <section className="home-section"><div className="home-heading"><h2>Para dividir</h2><button type="button" onClick={() => openCategory(highlights.toShare[0].category)}>Ver todos os combos</button></div><div className="product-rows">{highlights.toShare.map((product) => <ProductCard key={product.id} product={product} {...rowProps} />)}</div></section>}</>}

        {!search.trim() && view === "cart" && <CartView cartLines={cartLines} subtotal={subtotal} deliveryFee={deliveryFee} cardFee={cardFee} isCardPayment={isCardPayment} total={total} checkout={checkout} status={status} recommendations={recommendations} onOpenRecommendation={setSelectedProduct} onQty={updateQty} onRemove={(id) => setCart((current) => current.filter((item) => item.id !== id))} onCheckout={() => status.open ? setView("checkout") : showNotice(`Estamos fechados. Próxima abertura: ${status.nextLabel}.`, "error")} onBack={() => setView("home")} />}

        {!search.trim() && view === "checkout" && <CheckoutView cartLines={cartLines} subtotal={subtotal} deliveryFee={deliveryFee} cardFee={cardFee} isCardPayment={isCardPayment} total={total} checkout={checkout} setCheckoutField={setCheckoutField} finishOrder={finishOrder} deliveryLocation={deliveryLocation} deliveryAssessment={deliveryAssessment} deliveryAllowed={deliveryAllowed} postalCodeStatus={postalCodeStatus} addressValidationStatus={addressValidationStatus} validateDeliveryAddress={validateDeliveryAddress} validatingAddress={validatingAddress} reviewDeliveryAddress={reviewDeliveryAddress} changeDeliveryLocation={changeDeliveryLocation} status={status} whatsappNumber={store.settings.whatsapp_number} submitting={submittingOrder} pendingAttempt={Boolean(attempt?.payload)} onResume={resumeAttempt} session={session} addresses={account.addresses} onUseSavedAddress={useSavedAddress} onEditSavedAddress={editSavedAddress} onRecalculate={recalculateDelivery} onLogin={() => { openView("account"); returnToCheckoutRef.current = true; }} onUseGps={useDeviceLocation} onUseManual={chooseManualAddress} gpsLoading={gpsLoading} accountPassword={accountPassword} setAccountPassword={setAccountPassword} recommendations={recommendations} onOpenRecommendation={setSelectedProduct} onBack={() => setView("cart")} />}

        {!search.trim() && view === "account" && <CustomerAccount session={session} account={account} loading={accountLoading} adminAuthorized={adminAuthorized} onBack={() => setView("home")} onLogin={loginCustomer} recoveringPassword={recoveringPassword} onForgotPassword={sendPasswordReset} onNewPassword={saveNewPassword} onSignOut={logoutAdmin} onSaveProfile={saveProfileFromAccount} onSaveAddress={saveAddressFromAccount} onDeleteAddress={removeAddressFromAccount} onUseAddress={(address) => { setView("checkout"); useSavedAddress(address); }} onRepeatOrder={repeatOrder} onRecoverOrder={setReceipt} onNewOrder={() => setView("home")} onOpenAdmin={() => setView("admin")} />}

        {!search.trim() && view === "admin" && (authLoading
          ? <p className="empty">Verificando sessão...</p>
          : session && adminAuthorized
            ? <AdminPanel store={store} session={session} reloadStore={reloadStore} showNotice={showNotice} onSignOut={logoutAdmin} />
            : session
              ? <AdminAccessDenied message={adminAccessError} onSignOut={logoutAdmin} />
              : <AdminLogin showNotice={showNotice} />)}
      </main>

      <ProductDetails key={selectedProduct?.id} product={selectedProduct} onClose={() => setSelectedProduct(null)} onAdd={addToCart} />

      {cartCount > 0 && ["home", "category", "account"].includes(view) && <div className="cart-bar"><button className={`cart-button${cartCount > 0 && cartAttentionActive ? " cart-attention" : ""}`} type="button" onClick={() => openView("cart")}><ShoppingCart size={22} /><span>Ver carrinho · {cartCount} {cartCount === 1 ? "item" : "itens"}</span><strong>{money(subtotal)}</strong></button></div>}

      <nav className="bottom-nav" aria-label="Menu">
        <button className={view === "home" ? "active" : ""} onClick={() => openView("home")}><Home size={21} /><span>Início</span></button>
        <button className={view === "category" ? "active" : ""} onClick={() => openCategory(currentCategory?.id)}><List size={21} /><span>Cardápio</span></button>
        <button className={view === "account" ? "active" : ""} onClick={() => { openView("account"); window.setTimeout(() => document.querySelector("#meus-pedidos")?.scrollIntoView(), 0); }}><ReceiptText size={21} /><span>Meus pedidos</span></button>
      </nav>
    </div>
  );
}

function ProductList({ title, products, ...rowProps }) {
  const summary = products.length > 0 && `${products.length} ${products.length === 1 ? "opção" : "opções"} a partir de ${money(Math.min(...products.map((product) => Number(product.price))))}`;
  return <section className="products-view"><div className="section-title"><h1>{title}</h1>{summary && <span>{summary}</span>}</div><div className="product-rows">{products.map((product) => <ProductCard key={product.id} product={product} {...rowProps} />)}</div>{products.length === 0 && <p className="empty">Nenhum produto encontrado.</p>}</section>;
}

function ProductCard({ product, cartQty, onAdd, onQty, onOpen }) {
  const qty = cartQty[product.id] || 0;
  const soldOut = isSoldOut(product);
  return <article className={soldOut ? "product-card soldout" : "product-card"}><MenuImage src={product.image} alt="" /><div className="product-info">
    <h3><button type="button" className="product-open" onClick={() => onOpen(product)}>{product.name}</button></h3>
    <p>{product.description}</p>
    <div className="product-action"><strong>{money(product.price)}</strong>{soldOut ? <span className="status">Esgotado</span> : <div className={qty ? "stepper filled" : "stepper"}>
      {qty > 0 && <><button type="button" onClick={() => onQty(product.id, -1)} aria-label={`Tirar ${product.name}`}><Minus size={20} /></button><b aria-live="polite">{qty}</b></>}
      <button type="button" className="add" disabled={qty >= 50} onClick={() => onAdd(product)} aria-label={`Adicionar ${product.name}`}><Plus size={22} /></button></div>}</div>
  </div></article>;
}

function CartView({ cartLines, subtotal, deliveryFee, cardFee, isCardPayment, total, checkout, status, recommendations, onOpenRecommendation, onQty, onRemove, onCheckout, onBack }) {
  return <section className="cart-view"><button className="back-button" onClick={onBack}><ArrowLeft size={18} />Continuar escolhendo</button><div className="section-title"><h1>Carrinho</h1><span>Confira os itens antes de finalizar</span></div>{cartLines.length ? <><div className="cart-list">{cartLines.map((item) => <article className="cart-item" key={item.id}><MenuImage src={item.product.image} alt={item.product.name} /><div><strong>{item.product.name}</strong><span>{money(item.product.price)} cada</span><div className="qty-row"><button onClick={() => onQty(item.id, -1)} aria-label="Diminuir"><Minus size={16} /></button><b>{item.qty}</b><button onClick={() => onQty(item.id, 1)} aria-label="Aumentar"><Plus size={16} /></button><button className="ghost-danger" onClick={() => onRemove(item.id)} aria-label="Remover"><Trash2 size={16} /></button></div></div><strong>{money(item.lineTotal)}</strong></article>)}</div><Recommendations products={recommendations} onOpen={onOpenRecommendation} /><Totals subtotal={subtotal} deliveryFee={deliveryFee} cardFee={cardFee} isCardPayment={isCardPayment} total={total} deliveryType={checkout.deliveryType} /><button className="primary-action" disabled={!status.open} onClick={onCheckout}>{status.open ? "Finalizar pedido" : "Fechado para pedidos"}</button>{!status.open && <p className="action-help">Próxima abertura: {status.nextLabel}.</p>}</> : <p className="empty">Seu carrinho está vazio.</p>}</section>;
}

function CheckoutView({ cartLines, subtotal, deliveryFee, cardFee, isCardPayment, total, checkout, setCheckoutField, finishOrder, deliveryLocation, deliveryAssessment, deliveryAllowed, postalCodeStatus, addressValidationStatus, validateDeliveryAddress, validatingAddress, reviewDeliveryAddress, changeDeliveryLocation, status, whatsappNumber, submitting, pendingAttempt, onResume, session, addresses, onUseSavedAddress, onEditSavedAddress, onRecalculate, onLogin, onUseGps, onUseManual, gpsLoading, accountPassword, setAccountPassword, recommendations, onOpenRecommendation, onBack }) {
  const needsAddress = checkout.deliveryType === "entrega";
  const blocked = submitting || !status.open;
  const missingStep = !needsAddress || deliveryAllowed || pendingAttempt || !status.open ? ""
    : validatingAddress || gpsLoading ? "Aguarde: estamos calculando a entrega."
    : deliveryLocation ? "Endereço fora da entrega própria. Escolha “Quero retirar por Uber”, troque para Retirada ou altere o endereço."
    : !checkout.locationFlow ? "Falta informar o endereço de entrega."
    : checkout.locationFlow === "address" ? validateDeliveryAddressFields(checkout) || "Falta calcular a entrega deste endereço."
    : "Falta confirmar o local de entrega.";
  const deliveryErrorMessage = ["error", "outside"].includes(addressValidationStatus.type)
    ? addressValidationStatus.message
    : deliveryAssessment.message;
  const showDeliveryError = needsAddress && !deliveryAssessment.allowed && !deliveryLocation && addressValidationStatus.type === "error";
  return <section className="checkout-view"><button className="back-button" onClick={onBack}><ArrowLeft size={18} />Voltar ao carrinho</button><div className="section-title"><h1>Checkout</h1><span>Validado e enviado pelo WhatsApp</span></div><form className="checkout-form" onSubmit={finishOrder}>
    <div className="option-group"><span>Tipo de entrega</span><div className="segmented"><button type="button" className={needsAddress ? "selected" : ""} onClick={() => setCheckoutField("deliveryType", "entrega")}><Bike size={17} />Entrega</button><button type="button" className={!needsAddress ? "selected" : ""} onClick={() => setCheckoutField("deliveryType", "retirada")}><Store size={17} />Retirada</button></div></div>
    {!session && <button type="button" className="secondary-action" onClick={onLogin}><UserRound size={18} />Já tenho conta: entrar</button>}
    <div className="checkout-section"><h2>Seus dados</h2><label>Nome<input required autoComplete="name" value={checkout.name} onChange={(event) => setCheckoutField("name", event.target.value)} /></label><label>Telefone<input required inputMode="tel" autoComplete="tel" value={checkout.phone} onChange={(event) => setCheckoutField("phone", event.target.value)} /></label></div>
    {needsAddress && <>
      {!checkout.locationFlow && addresses.map((address) => <div className="checkout-section saved-checkout-address" key={address.id}><h2>Entregar em</h2><strong>{address.label || "Casa"}</strong><p>{address.street}, {address.number}</p><small>{[address.complement, address.neighborhood].filter(Boolean).join(" · ")}</small><div className="saved-checkout-actions"><button type="button" onClick={() => onUseSavedAddress(address)}>Usar este endereço</button><button type="button" onClick={() => onEditSavedAddress(address)}>Editar</button></div></div>)}
      {!checkout.locationFlow && <LocationQuestion onGps={onUseGps} onManual={onUseManual} gpsLoading={gpsLoading} hasSavedAddress={addresses.length > 0} />}
      {checkout.locationFlow === "saved" && <div className="checkout-section"><h2>Endereço selecionado</h2><p>{composeDeliveryAddress(checkout)}</p><div className="saved-checkout-actions">{["error", "unavailable"].includes(addressValidationStatus.type) && <button type="button" onClick={onRecalculate}>Tentar novamente</button>}<button type="button" onClick={reviewDeliveryAddress}>Revisar endereço</button><button type="button" onClick={changeDeliveryLocation}>Escolher outro endereço</button></div></div>}
      {checkout.locationFlow === "gps" && <div className="checkout-section gps-address-section"><h2>Endereço de entrega</h2>{gpsLoading && <div className="location-progress"><Navigation size={20} /><strong>Obtendo localização precisa...</strong></div>}{addressValidationStatus.type === "gps-error" && <div className="gps-fallback-panel"><strong>{addressValidationStatus.message}</strong><div><button type="button" onClick={onUseGps}>Tentar novamente</button><button type="button" onClick={() => onUseManual({ preserveFields: true })}>Usar endereço manual</button></div></div>}{deliveryLocation && <><label>Rua<input required autoComplete="address-line1" value={checkout.street} onChange={(event) => setCheckoutField("street", event.target.value)} /></label><div className="address-row"><label>Número<input id="delivery-number" required inputMode="numeric" value={checkout.number} onChange={(event) => setCheckoutField("number", event.target.value)} /></label><label>Complemento / referência<input autoComplete="address-line2" placeholder="Ex.: bloco, apartamento, casa, portão azul..." value={checkout.complement} onChange={(event) => setCheckoutField("complement", event.target.value)} /></label></div></>}</div>}
      {checkout.locationFlow === "address" && <div className="checkout-section"><h2>Endereço de entrega</h2>{addresses.length > 0 && <div className="saved-checkout-actions"><button type="button" onClick={changeDeliveryLocation}>Usar endereço salvo</button></div>}<label>CEP<input id="delivery-postal-code" required inputMode="numeric" autoComplete="postal-code" value={checkout.postalCode} onChange={(event) => setCheckoutField("postalCode", formatPostalCode(event.target.value))} /></label>
        {postalCodeStatus.message && <small className={`address-helper ${postalCodeStatus.type}`}>{postalCodeStatus.message}</small>}
        <div className="address-row"><label>Rua<input required autoComplete="address-line1" value={checkout.street} onChange={(event) => setCheckoutField("street", event.target.value)} /></label><label>Número<input id="delivery-number" required inputMode="numeric" value={checkout.number} onChange={(event) => setCheckoutField("number", event.target.value)} /></label></div>
        <label>Complemento<input autoComplete="address-line2" placeholder="Ex.: bloco, apartamento, casa, portão azul..." value={checkout.complement} onChange={(event) => setCheckoutField("complement", event.target.value)} /></label>
        <label>Bairro<input required value={checkout.neighborhood} onChange={(event) => setCheckoutField("neighborhood", event.target.value)} /></label>
        <div className="address-row"><label>Cidade<input required autoComplete="address-level2" value={checkout.city} onChange={(event) => setCheckoutField("city", event.target.value)} /></label><label>Estado<input required autoComplete="address-level1" value={checkout.state} onChange={(event) => setCheckoutField("state", event.target.value)} /></label></div>
        <label>Ponto de referência<input value={checkout.reference} onChange={(event) => setCheckoutField("reference", event.target.value)} /></label>
      </div>}
      {checkout.locationFlow === "address" && <div className="location-tools"><button type="button" onClick={() => validateDeliveryAddress()} disabled={validatingAddress || postalCodeStatus.type === "loading"}><MapPin size={17} />{validatingAddress ? "Localizando endereço..." : "Localizar endereço e calcular entrega"}</button></div>}
      {addressValidationStatus.type === "unavailable" && <div className="gps-fallback-panel"><strong>{addressValidationStatus.message}</strong><p>Se você mora perto, a loja pode confirmar a entrega pelo WhatsApp.</p><a className="primary-action whatsapp-action" href={`https://wa.me/${whatsappNumber}?text=${encodeURIComponent(`Olá! O cardápio não localizou meu endereço. Vocês entregam aqui? ${composeDeliveryAddress(checkout)}`)}`} target="_blank" rel="noopener noreferrer"><MessageCircle size={19} />Falar com a loja</a><button type="button" className="gps-review-button" onClick={reviewDeliveryAddress}>Revisar endereço</button></div>}
      {deliveryLocation && <LocationStatusCard location={deliveryLocation} assessment={deliveryAssessment} deliveryMode={checkout.deliveryMode} onSelectUber={() => setCheckoutField("deliveryMode", "uber")} onChange={changeDeliveryLocation} />}
      {session && deliveryLocation && checkout.locationFlow !== "saved" && <label className="inline-check save-current-address"><input type="checkbox" checked={checkout.saveAddress} onChange={(event) => setCheckoutField("saveAddress", event.target.checked)} />Salvar este endereço na minha conta</label>}
    </>}
    <Recommendations products={recommendations} onOpen={onOpenRecommendation} />
    <div className="option-group"><span>Forma de pagamento</span><div className="payment-list"><PaymentButton icon={<Wallet size={18} />} active={checkout.payment === "pix"} label="Pix" onClick={() => setCheckoutField("payment", "pix")} /><PaymentButton icon={<Wallet size={18} />} active={checkout.payment === "dinheiro"} label="Dinheiro" onClick={() => setCheckoutField("payment", "dinheiro")} /><PaymentButton icon={<CreditCard size={18} />} active={checkout.payment === "credito"} label="Cartão de crédito" onClick={() => setCheckoutField("payment", "credito")} /><PaymentButton icon={<CreditCard size={18} />} active={checkout.payment === "debito"} label="Cartão de débito" onClick={() => setCheckoutField("payment", "debito")} /></div></div>
    {checkout.payment === "dinheiro" && <div className="option-group change-option"><span>Precisa de troco?</span><div className="segmented"><button type="button" className={!checkout.needsChange ? "selected" : ""} onClick={() => setCheckoutField("needsChange", false)}>Não</button><button type="button" className={checkout.needsChange ? "selected" : ""} onClick={() => setCheckoutField("needsChange", true)}>Sim</button></div>{checkout.needsChange && <label>Troco para quanto?<input inputMode="decimal" placeholder="R$ 100,00" value={checkout.changeFor} onBlur={() => setCheckoutField("changeFor", moneyFromInput(checkout.changeFor))} onChange={(event) => setCheckoutField("changeFor", event.target.value)} /></label>}</div>}
    {!checkoutTestMode && checkout.payment === "pix" && <p className="pix-main-message">Não pague ainda: a chave Pix aparece assim que você enviar o pedido.</p>}
    <label>Observação do pedido<textarea value={checkout.notes} onChange={(event) => setCheckoutField("notes", event.target.value)} /></label><div className="mini-order"><strong>{cartLines.length} item(ns) no pedido</strong><Totals subtotal={subtotal} deliveryFee={deliveryFee} cardFee={cardFee} isCardPayment={isCardPayment} total={total} deliveryType={checkout.deliveryType} deliveryMode={checkout.deliveryMode} deliveryDistance={deliveryLocation} /></div>
    {!session && <div className="checkout-section optional-account"><h2>Quer salvar seus dados para pedir mais rápido da próxima vez?</h2><p>Crie sua conta e deixe seus dados e endereço salvos para os próximos pedidos.</p><div className="segmented"><button type="button" className={checkout.accountChoice === "save" ? "selected" : ""} onClick={() => setCheckoutField("accountChoice", "save")}>Salvar meus dados</button><button type="button" className={checkout.accountChoice !== "save" ? "selected" : ""} onClick={() => { setCheckoutField("accountChoice", "guest"); setAccountPassword(""); }}>Continuar sem cadastro</button></div>{checkout.accountChoice === "save" && <div className="quick-account-fields"><label>E-mail<input required type="email" autoComplete="email" value={checkout.accountEmail} onChange={(event) => setCheckoutField("accountEmail", event.target.value)} /></label><label>Senha<input required minLength={6} type="password" autoComplete="new-password" value={accountPassword} onChange={(event) => setAccountPassword(event.target.value)} /></label><small>Nome e telefone acima serão usados no seu perfil.</small></div>}</div>}
    {session && <div className="account-connected"><CheckCircle2 size={18} /><span>Pedido vinculado à sua conta ({session.user.email}).</span></div>}
    {!status.open && <div className="form-error">Estamos fechados. Próxima abertura: {status.nextLabel}.</div>}{showDeliveryError && <div className="form-error">{deliveryErrorMessage}</div>}
    {missingStep && <p className="action-help">{missingStep}</p>}
    {pendingAttempt
      ? <><p className="action-help">Não recebemos a resposta do último envio. Toque abaixo para conferir sem duplicar o pedido.</p><button className="primary-action" type="button" disabled={submitting} onClick={onResume}><MessageCircle size={19} />{submitting ? "Verificando..." : "Verificar ou retomar pedido"}</button></>
      : <button className="primary-action" type="submit" disabled={blocked}><MessageCircle size={19} />{submitting ? "Validando e salvando..." : status.open ? "Enviar pedido para WhatsApp" : "Fechado para pedidos"}</button>}
  </form></section>;
}

function LocationQuestion({ onGps, onManual, gpsLoading, hasSavedAddress }) {
  return <div className={`location-question ${hasSavedAddress ? "compact" : ""}`}><h2>{hasSavedAddress ? "Usar outro endereço" : "Você está no local da entrega?"}</h2><p>{hasSavedAddress ? "Você está no novo local da entrega?" : "Isso nos ajuda a calcular sua entrega com mais precisão."}</p><div className="location-choice-buttons"><button type="button" onClick={onGps} disabled={gpsLoading}><Navigation size={18} />{gpsLoading ? "Obtendo localização..." : "Sim, estou no local"}</button><button type="button" onClick={() => onManual()}><MapPin size={18} />Não, estou em outro lugar</button></div></div>;
}

function LocationStatusCard({ location, assessment, deliveryMode, onSelectUber, onChange }) {
  const uberSelected = deliveryMode === "uber" && assessment.uberAvailable;
  const title = assessment.allowed ? "Entrega disponível" : uberSelected ? "Uber Entrega selecionada" : "Fora da área de entrega própria";
  return <div className={`location-status-card ${assessment.allowed ? "success" : "warning"}`}>
    {assessment.allowed ? <CheckCircle2 size={24} /> : <TriangleAlert size={24} />}
    <div><strong>{title}</strong>{location.source === "gps" && <small>Localização validada ✓ · Precisão aproximada: {Math.round(Number(location.accuracy))} metros</small>}{assessment.allowed && <div className="location-fee"><span>Taxa de entrega</span><b>{money(assessment.fee)}</b></div>}{assessment.uberAvailable && <><p>Seu endereço está fora da nossa área de entrega própria. A rota tem aproximadamente {Number(location.km).toFixed(2)} km.</p>{!uberSelected && <><p>Nossa entrega própria atende até 3,5 km, mas você ainda pode fazer seu pedido e solicitar um Uber para retirada.</p><button type="button" className="uber-delivery-button" onClick={onSelectUber}>Quero retirar por Uber</button></>}<small>Após finalizar, você solicita o Uber para retirar na loja. O valor da corrida é pago diretamente ao aplicativo.</small></>}{!assessment.uberAvailable && location.km != null && Number.isFinite(Number(location.km)) && <small>Distância da rota: {Number(location.km).toFixed(2)} km</small>}<button type="button" className="location-change-button" onClick={onChange}>Alterar endereço</button></div>
  </div>;
}

function PixPaymentCard({ settings, copyStatus, onCopy }) {
  const qrCode = String(settings.pix_qr_code_url || "").trim();
  const [showQrCode, setShowQrCode] = useState(Boolean(qrCode));
  useEffect(() => setShowQrCode(Boolean(qrCode)), [qrCode]);
  return <section className="pix-box" aria-labelledby="pix-title">
    <div className="pix-guide-heading"><span>Pagamento via Pix</span><h2 id="pix-title">Como pagar com Pix</h2></div>
    <p className="pix-main-message">Primeiro envie o pedido. Depois realize o pagamento.</p>
    <ol className="pix-steps">
      <li className="pix-step"><span className="pix-step-number">1</span><div><strong>Envie seu pedido para o WhatsApp</strong><p>Toque em “Enviar pedido no WhatsApp” acima para a loja receber e confirmar.</p></div></li>
      <li className="pix-step pix-copy-step"><span className="pix-step-number">2</span><div><strong>Copie a chave Pix</strong><p>A chave atual está logo abaixo. Você também poderá usar o QR Code.</p></div>
        {showQrCode && <div className="pix-qr-frame"><img className="pix-qr" src={qrCode} alt="QR Code Pix" onError={() => setShowQrCode(false)} /></div>}
        <div className="pix-details"><span>Favorecido</span><strong>{settings.pix_name}</strong><span>Chave Pix</span><code>{settings.pix_key}</code></div>
        <button type="button" className="copy-pix-button" onClick={onCopy}>Copiar chave Pix</button>
        {copyStatus && <span className="pix-copy-status" role="status" aria-live="polite">{copyStatus}</span>}
      </li>
      <li className="pix-step"><span className="pix-step-number">3</span><div><strong>Realize o pagamento</strong><p>Abra o aplicativo do seu banco e faça o pagamento usando a chave Pix ou o QR Code disponível.</p></div></li>
      <li className="pix-step"><span className="pix-step-number">4</span><div><strong>Envie o comprovante</strong><p>Depois do pagamento, envie o comprovante na mesma conversa do WhatsApp.</p></div></li>
    </ol>
  </section>;
}

function PaymentButton({ icon, active, label, onClick }) {
  return <button type="button" className={active ? "payment selected" : "payment"} onClick={onClick}>{icon}{label}</button>;
}

function Totals({ subtotal, deliveryFee, cardFee = 0, isCardPayment = false, total, deliveryType, deliveryMode, deliveryDistance }) {
  const isUber = deliveryType === "entrega" && deliveryMode === "uber";
  return <div className="totals">{deliveryDistance && deliveryType === "entrega" && deliveryDistance.km != null && Number.isFinite(Number(deliveryDistance.km)) && <div className="distance-line"><span>Distância da rota</span><strong>{Number(deliveryDistance.km).toFixed(2)} km</strong></div>}<div><span>Subtotal</span><strong>{money(subtotal)}</strong></div>{isUber ? <><div><span>Entrega da loja</span><strong>{money(0)}</strong></div><small>Uber pago separadamente pelo cliente.</small></> : <div><span>{deliveryType === "retirada" ? "Retirada" : "Taxa de entrega"}</span><strong>{money(deliveryFee)}</strong></div>}{isCardPayment && <div><span>Taxa do cartão</span><strong>{money(cardFee)}</strong></div>}<div className="grand-total"><span>Total</span><strong>{money(total)}</strong></div></div>;
}

function AdminLogin({ showNotice }) {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [loading, setLoading] = useState(false);
  async function submit(event) {
    event.preventDefault();
    if (loading) return;
    setLoading(true);
    try { await signIn(email, password); showNotice("Acesso administrativo liberado.", "success"); }
    catch (error) { showNotice(error.message === "Invalid login credentials" ? "E-mail ou senha inválidos." : error.message, "error"); }
    finally { setLoading(false); }
  }
  return <section className="admin-view"><div className="section-title"><h1>Painel admin</h1><span>Acesso seguro com Supabase Auth</span></div><form className="admin-login" onSubmit={submit}><Lock size={28} /><label>E-mail<input type="email" autoComplete="username" required value={email} onChange={(event) => setEmail(event.target.value)} /></label><label>Senha<input type="password" autoComplete="current-password" required value={password} onChange={(event) => setPassword(event.target.value)} /></label><button className="primary-action" disabled={loading}>{loading ? "Entrando..." : "Entrar"}</button></form></section>;
}

function AdminAccessDenied({ message, onSignOut }) {
  return <section className="admin-view"><div className="admin-login"><TriangleAlert size={28} /><strong>Acesso administrativo não autorizado</strong><p className="empty">{message}</p><button className="primary-action" type="button" onClick={onSignOut}>Sair desta conta</button></div></section>;
}

export default App;
