import { openedFromRecoveryLink, supabase } from "./supabase";
import { FALLBACK_BUSINESS_HOURS, FALLBACK_CATEGORIES, PUBLIC_FALLBACKS } from "../menuData";
import { placeRoutedOrder, recoverRoutedOrder, quoteDeliveryRoute as quoteRoutedDelivery } from "./routing";

const PRODUCTS_BUCKET = "product-images";

function postalCodeDigits(value) {
  return String(value || "").replace(/\D/g, "").slice(0, 8);
}

function isMissingTable(error) {
  return error?.code === "PGRST205" || error?.code === "42P01";
}

function normalizeProduct(product) {
  return {
    ...product,
    price: Number(product.price) || 0,
    image: product.image_url || product.image || "",
    visible: product.visible !== false,
    featured: Boolean(product.featured),
    sort_order: Number(product.sort_order) || 0,
    status: ["esgotado", "indisponivel"].includes(
      String(product.status || "").normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase(),
    )
      ? "Esgotado"
      : "Disponível",
  };
}

export async function loadStoreData() {
  const setupWarnings = [];
  const [productsResult, categoriesResult, hoursResult, rangesResult, settingsResult] = await Promise.all([
    supabase.from("products").select("*").order("sort_order", { ascending: true }).order("name"),
    supabase.from("categories").select("*").order("sort_order", { ascending: true }),
    supabase.from("business_hours").select("*").order("day_of_week", { ascending: true }),
    supabase.from("delivery_fee_ranges").select("*").order("min_distance_km", { ascending: true }),
    supabase.from("app_settings").select("*").eq("id", "global").maybeSingle(),
  ]);

  if (productsResult.error) throw productsResult.error;
  const useFallback = (result, label, fallback) => {
    if (!result.error) return result.data?.length ? result.data : fallback;
    if (isMissingTable(result.error)) {
      setupWarnings.push(`${label} ainda não existe no Supabase.`);
      return fallback;
    }
    throw result.error;
  };

  const categories = useFallback(categoriesResult, "A tabela categories", FALLBACK_CATEGORIES);
  const businessHours = useFallback(hoursResult, "A tabela business_hours", FALLBACK_BUSINESS_HOURS);
  const deliveryRanges = useFallback(rangesResult, "A tabela delivery_fee_ranges", []);
  let settings = PUBLIC_FALLBACKS;
  if (!settingsResult.error) settings = { ...PUBLIC_FALLBACKS, ...(settingsResult.data || {}) };
  else if (isMissingTable(settingsResult.error)) setupWarnings.push("A tabela app_settings ainda não existe no Supabase.");
  else throw settingsResult.error;

  return {
    products: (productsResult.data || []).map(normalizeProduct),
    categories,
    businessHours,
    deliveryRanges,
    settings,
    setupWarnings,
  };
}

export function subscribeToStoreChanges(onChange) {
  const channel = supabase.channel("store-admin-live");
  ["products", "categories", "business_hours", "delivery_fee_ranges", "app_settings"].forEach((table) => {
    channel.on("postgres_changes", { event: "*", schema: "public", table }, () => onChange(table));
  });
  channel.subscribe();
  return () => supabase.removeChannel(channel);
}

export async function getSession() {
  const { data, error } = await supabase.auth.getSession();
  if (error) throw error;
  return data.session;
}

export function onAuthChange(callback) {
  const { data } = supabase.auth.onAuthStateChange((event, session) => callback(session, event === "PASSWORD_RECOVERY" && openedFromRecoveryLink));
  return () => data.subscription.unsubscribe();
}

export async function signIn(email, password) {
  const { data, error } = await supabase.auth.signInWithPassword({ email, password });
  if (error) throw error;
  return data.session;
}

export async function signUpCustomer({ email, password, name, phone }) {
  const { data, error } = await supabase.auth.signUp({
    email: String(email || "").trim(),
    password,
    options: { data: { name: String(name || "").trim(), phone: String(phone || "").trim() } },
  });
  if (error) throw error;
  return data;
}

export async function requestPasswordReset(email) {
  const { error } = await supabase.auth.resetPasswordForEmail(String(email || "").trim(), { redirectTo: `${window.location.origin}/` });
  if (error) throw error;
}

export async function updatePassword(password) {
  const { error } = await supabase.auth.updateUser({ password });
  if (error) throw error;
}

export async function signOut() {
  const { error } = await supabase.auth.signOut();
  if (error) throw error;
}

export async function checkIsAdmin() {
  const { data, error } = await supabase.rpc("is_admin");
  if (error) throw error;
  return data === true;
}

export async function loadCustomerAccount() {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) throw userError || new Error("AUTH_REQUIRED");
  const userId = userData.user.id;
  const [profileResult, addressesResult, ordersResult] = await Promise.all([
    supabase.from("customer_profiles").select("*").eq("id", userId).maybeSingle(),
    supabase.from("customer_addresses").select("*").eq("customer_id", userId).order("is_default", { ascending: false }).order("created_at"),
    supabase.from("orders").select("*, order_items(*)").eq("customer_id", userId).order("created_at", { ascending: false }).limit(50),
  ]);
  for (const result of [profileResult, addressesResult, ordersResult]) {
    if (result.error && !isMissingTable(result.error)) throw result.error;
  }
  return {
    profile: profileResult.data || null,
    addresses: addressesResult.data || [],
    orders: ordersResult.data || [],
    setupRequired: [profileResult, addressesResult].some((result) => isMissingTable(result.error)),
  };
}

export async function saveCustomerProfile(profile, { signal } = {}) {
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) throw userError || new Error("AUTH_REQUIRED");
  const payload = {
    id: userData.user.id,
    name: String(profile.name || "").trim(),
    phone: String(profile.phone || "").trim(),
    email: String(profile.email || userData.user.email || "").trim().toLowerCase(),
  };
  let query = supabase.from("customer_profiles").upsert(payload, { onConflict: "id" }).select("*").single();
  if (signal) query = query.abortSignal(signal);
  const { data, error } = await query;
  if (error) throw error;
  return data;
}

export async function saveCustomerAddress(address, { signal } = {}) {
  const payload = {
    ...(address.id ? { id: address.id } : {}),
    label: String(address.label || "Casa").trim(),
    street: String(address.street || "").trim(),
    number: String(address.number || "").trim(),
    complement: String(address.complement || "").trim() || null,
    reference: String(address.reference || "").trim() || null,
    neighborhood: String(address.neighborhood || "").trim() || null,
    city: String(address.city || "").trim() || null,
    state: String(address.state || "").trim() || null,
    postcode: postalCodeDigits(address.postcode || address.postalCode) || null,
    latitude: address.latitude == null ? null : Number(address.latitude),
    longitude: address.longitude == null ? null : Number(address.longitude),
    location_source: address.location_source || address.locationSource || "address",
    location_accuracy: address.location_accuracy == null ? (address.accuracy == null ? null : Number(address.accuracy)) : Number(address.location_accuracy),
    geocoding_source: address.geocoding_source || address.geocodingSource || null,
    is_default: address.is_default !== false,
  };
  let query = supabase.from("customer_addresses").upsert(payload).select("*").single();
  if (signal) query = query.abortSignal(signal);
  const { data, error } = await query;
  if (error) throw error;
  return data;
}

export async function deleteCustomerAddress(addressId) {
  const { error } = await supabase.from("customer_addresses").delete().eq("id", addressId);
  if (error) throw error;
}

export async function loadAdminOrders() {
  const { data, error } = await supabase
    .from("orders")
    .select("*, order_items(*)")
    .order("created_at", { ascending: false })
    .limit(100);
  if (error) throw error;
  return data || [];
}

export async function resolveDeliveryArea(value, { signal } = {}) {
  const postalCode = postalCodeDigits(value);
  if (postalCode.length !== 8) return null;
  let query = supabase.rpc("resolve_delivery_area", {
    p_postal_code: postalCode,
    p_neighborhood: null,
  });
  if (signal && typeof query.abortSignal === "function") query = query.abortSignal(signal);
  const { data, error } = await query;
  if (error) throw error;
  const row = Array.isArray(data) ? data[0] : data;
  if (!row) return null;
  return {
    id: row.id,
    deliveryFee: Number(row.delivery_fee),
    matchType: row.match_type,
  };
}

export async function loadDeliveryPostalZones() {
  const { data, error } = await supabase
    .from("delivery_postal_zones")
    .select("*")
    .order("match_type", { ascending: true })
    .order("priority", { ascending: false });
  if (error) throw error;
  return data || [];
}

export async function saveDeliveryPostalZone(zone, isNew) {
  const matchType = zone.match_type || "exact";
  const payload = {
    match_type: matchType,
    postal_code: matchType === "exact" ? postalCodeDigits(zone.postal_code) : null,
    postal_prefix: matchType === "prefix" ? postalCodeDigits(zone.postal_prefix) : null,
    postal_code_start: matchType === "range" ? postalCodeDigits(zone.postal_code_start) : null,
    postal_code_end: matchType === "range" ? postalCodeDigits(zone.postal_code_end) : null,
    neighborhood: matchType === "neighborhood" ? String(zone.neighborhood || "").trim() : null,
    label: zone.label?.trim() || null,
    delivery_fee: Number(zone.delivery_fee),
    priority: Math.trunc(Number(zone.priority) || 0),
    active: zone.active !== false,
  };
  const query = isNew
    ? supabase.from("delivery_postal_zones").insert(payload)
    : supabase.from("delivery_postal_zones").update(payload).eq("id", zone.id);
  const { data, error } = await query.select("*").single();
  if (error) throw error;
  return data;
}

export async function deleteDeliveryPostalZone(zoneId) {
  const { error } = await supabase.from("delivery_postal_zones").delete().eq("id", zoneId);
  if (error) throw error;
}

function productPayload(product) {
  return {
    id: product.id,
    name: product.name.trim(),
    description: product.description?.trim() || "",
    price: Number(product.price),
    category: product.category,
    image_url: product.image || product.image_url || "",
    status: product.status,
    visible: product.visible !== false,
    featured: Boolean(product.featured),
    sort_order: Number(product.sort_order) || 0,
  };
}

export async function saveProduct(product, isNew) {
  const query = isNew
    ? supabase.from("products").insert(productPayload(product))
    : supabase.from("products").update(productPayload(product)).eq("id", product.id);
  const { data, error } = await query.select("*").single();
  if (error) throw error;
  return normalizeProduct(data);
}

export async function deleteProduct(productId) {
  const { error } = await supabase.from("products").delete().eq("id", productId);
  if (error) throw error;
}

export async function saveCategory(category, isNew) {
  const payload = {
    id: category.id,
    name: category.name.trim(),
    description: category.description?.trim() || "",
    banner_url: category.banner_url?.trim() || "",
    sort_order: Number(category.sort_order) || 0,
    active: category.active !== false,
  };
  const query = isNew
    ? supabase.from("categories").insert(payload)
    : supabase.from("categories").update(payload).eq("id", category.id);
  const { error } = await query;
  if (error) throw error;
}

export async function deleteCategory(categoryId) {
  const { error } = await supabase.from("categories").delete().eq("id", categoryId);
  if (error) throw error;
}

export async function saveBusinessHours(hours) {
  const payload = hours.map((item) => ({
    day_of_week: Number(item.day_of_week),
    is_open: Boolean(item.is_open),
    opening_time: item.is_open ? item.opening_time : null,
    closing_time: item.is_open ? item.closing_time : null,
  }));
  const { error } = await supabase.from("business_hours").upsert(payload, { onConflict: "day_of_week" });
  if (error) throw error;
}

export async function saveDeliveryRange(range, isNew) {
  const payload = {
    min_distance_km: Number(range.min_distance_km),
    max_distance_km: Number(range.max_distance_km),
    fee: Number(range.fee),
    active: range.active !== false,
  };
  const query = isNew
    ? supabase.from("delivery_fee_ranges").insert(payload)
    : supabase.from("delivery_fee_ranges").update(payload).eq("id", range.id);
  const { error } = await query;
  if (error) throw error;
}

export async function deleteDeliveryRange(rangeId) {
  const { error } = await supabase.from("delivery_fee_ranges").delete().eq("id", rangeId);
  if (error) throw error;
}

export async function saveSettings(settings) {
  const payload = {
    id: "global",
    store_name: settings.store_name,
    whatsapp_number: settings.whatsapp_number,
    pix_key: settings.pix_key,
    pix_name: settings.pix_name,
    pix_qr_code_url: settings.pix_qr_code_url,
    brand_logo_url: settings.brand_logo_url,
    brand_hero_url: settings.brand_hero_url,
    timezone: settings.timezone || "America/Sao_Paulo",
    store_latitude: Number(settings.store_latitude),
    store_longitude: Number(settings.store_longitude),
    below_one_km_behavior: settings.below_one_km_behavior,
    below_one_km_fee:
      settings.below_one_km_behavior === "fixed" ? Number(settings.below_one_km_fee) : null,
    maximum_delivery_distance_km: settings.maximum_delivery_distance_km
      ? Number(settings.maximum_delivery_distance_km)
      : null,
    card_fee_percent: Number(settings.card_fee_percent) || 0,
  };
  const { error } = await supabase.from("app_settings").upsert(payload, { onConflict: "id" });
  if (error) throw error;
}

export function imageStoragePath(publicUrl) {
  const marker = `/storage/v1/object/public/${PRODUCTS_BUCKET}/`;
  const index = String(publicUrl || "").indexOf(marker);
  return index >= 0 ? decodeURIComponent(publicUrl.slice(index + marker.length)) : null;
}

export async function uploadProductImage(file) {
  const extension = file.name.split(".").pop()?.toLowerCase() || "jpg";
  const path = `${new Date().getFullYear()}/${crypto.randomUUID()}.${extension}`;
  const { error } = await supabase.storage.from(PRODUCTS_BUCKET).upload(path, file, {
    cacheControl: "3600",
    contentType: file.type,
    upsert: false,
  });
  if (error) throw error;
  const { data } = supabase.storage.from(PRODUCTS_BUCKET).getPublicUrl(path);
  return { url: data.publicUrl, path };
}

export async function removeProductImage(publicUrl) {
  const path = imageStoragePath(publicUrl);
  if (!path) return;
  const { error } = await supabase.storage.from(PRODUCTS_BUCKET).remove([path]);
  if (error) throw error;
}

export async function placeOrder(payload, options) {
  return placeRoutedOrder(payload, supabase, options);
}

export async function quoteDeliveryRoute(location) {
  return quoteRoutedDelivery(location, supabase);
}

export async function recoverOrder(attempt, options) {
  return recoverRoutedOrder(attempt, supabase, options);
}