/**
 * Comercio → categoría con palabras clave. Lo usan ingest-sms (al registrar un SMS) y la app (para sugerir
 * categoría a lo que quedó en "Otros"). Lo que el usuario corrige a mano se aprende aparte
 * (`smsCapture.merchantCategories`) y tiene prioridad sobre estas reglas.
 *
 * Cada palabra acepta plural ("supermarket" calza "Supermarkets"). El orden importa: gana la primera regla.
 */
const words = (list: string) => new RegExp(String.raw`\b(?:${list})s?\b`, 'i')

export const MERCHANT_RULES: [RegExp, string][] = [
  [words('coffee|cafe|café|starbucks|costa|tim hortons|caribou|arabica|juan valdez|%arabica|black ?coffee'), 'cafe'],
  [
    words(
      'talabat|snoonu|deliveroo|keeta|rappi|didi food|ifood|restaurant|restaurante|kitchen|grill|burger|pizza|kfc|mcdonald|hardee|hardees|shawarma|bakery|panaderia|eatery|food court|subway|popeyes|shake shack|five guys|nando|domino|papa john|texas chicken|chili|applebee|wendy|taco|sushi',
    ),
    'comida',
  ],
  [
    words(
      'carrefour|lulu|hypermarket|supermarket|supermercado|market|monoprix|al meera|meera|spar|grocery|groceries|grocer|family food|centra|megamart|safari|quality|aswaq|exito|éxito|d1|ara|jumbo|olimpica|olímpica',
    ),
    'mercado',
  ],
  [
    words(
      'uber|careem|karwa|taxi|metro|rail|tram|mowasalat|loop|mobility|scooter|bolt|lime|woqod|petrol|fuel|parking|terpel|gasolina|peaje|cabify|didi',
    ),
    'transporte',
  ],
  [words('salon|spa|barber|beauty|nail|nails|hair|cosmetic|cosmetics|sephora|faces|bath & body|massage|peluqueria|peluquería|barberia|barbería'), 'cuidado'],
  [words('pharmacy|farmacia|drogueria|droguería|clinic|clinica|hospital|medical|dental|wellcare|aster|doctor|lab|optic|optics'), 'salud'],
  [words('netflix|spotify|apple\\.com|icloud|google|youtube|disney|osn|shahid|chatgpt|openai|anthropic|hbo|prime video'), 'suscripciones'],
  [words('ooredoo|vodafone|kahramaa|claro|movistar|tigo|epm|codensa|enel'), 'servicios'],
  [words('cinema|cine|novo|vox|playstation|steam|nintendo|xbox|bowling|arcade|park'), 'ocio'],
  [words('ikea|home centre|home center|homes r us|ace hardware|pan emirates|hogar'), 'hogar'],
  [
    words(
      'amazon|noon|zara|h&m|mall|store|shop|tienda|geekay|jarir|virgin|falabella|mercadolibre|toy|toys|apparel|fashion|clothing|shoe|shoes|decathlon|centrepoint|splash|lc waikiki|max fashion|nike|adidas|uniqlo',
    ),
    'compras',
  ],
]

/** Categoría por palabras clave, o null si ninguna regla calza */
export function categoryFromRules(merchant: string): string | null {
  for (const [re, cat] of MERCHANT_RULES) if (re.test(merchant)) return cat
  return null
}
