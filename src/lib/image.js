const WIDTH = 800;

/** Pede a foto já reduzida ao Cloudinary ou ao Supabase; outros endereços ficam como estão. */
export function resizedImageUrl(url) {
  const source = String(url || "");
  if (/^https:\/\/res\.cloudinary\.com\/[^/]+\/image\/upload\//.test(source)) {
    return source.replace("/image/upload/", `/image/upload/c_limit,w_${WIDTH},f_auto,q_auto/`);
  }
  if (source.includes("/storage/v1/object/public/")) {
    return `${source.replace("/storage/v1/object/public/", "/storage/v1/render/image/public/")}?width=${WIDTH}&resize=contain`;
  }
  return source;
}
