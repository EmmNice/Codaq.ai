/**
 * Curated image library for generated apps.
 *
 * Every entry is a real Unsplash photo (free licence) that was HTTP-verified and visually reviewed
 * (subject confirmed by eye), then tagged by industry, subject and the page sections it suits.
 * The agent's find_images tool searches this library so each section gets an on-topic photo —
 * no random placeholders, no guessed URLs that 404, no grey boxes. When nothing relevant matches,
 * the tool says so and the agent uses an intentional gradient/icon/typographic block instead.
 */

export type ImageSection = "hero" | "product" | "gallery" | "feature" | "team" | "avatar" | "background" | "card" | "about";

export interface LibraryImage {
  id: string;
  industry: string[];
  /** What is in the picture (searchable). */
  subject: string;
  tags: string[];
  sections: ImageSection[];
  orientation: "landscape" | "portrait" | "square";
  tone: "light" | "dark" | "colorful";
  /** Shows another company's logo (Nike, Gucci…). Down-ranked: it undermines the customer's own brand. */
  branded?: boolean;
}

const I = (id: string, industry: string[], subject: string, tags: string[], sections: ImageSection[], orientation: LibraryImage["orientation"] = "landscape", tone: LibraryImage["tone"] = "light", branded = false): LibraryImage => ({ id, industry, subject, tags, sections, orientation, tone, ...(branded ? { branded } : {}) });

/** Photos (by id) whose visible third-party logo was confirmed on review. */
const BRANDED = new Set(["1542291026-7eec264c27ff", "1572635196237-14b3f281503f", "1548036328-c9fa89d128fa", "1542272604-787c3835535d", "1576566588028-4147f3842f27"]);

export const IMAGE_LIBRARY: LibraryImage[] = [
  // ── Fashion / retail / e-commerce ──
  I("1483985988355-763728e1935b", ["fashion", "retail", "ecommerce"], "woman carrying shopping bags in a burgundy coat", ["shopping", "lifestyle", "woman", "coat", "sale"], ["hero", "background", "card"], "landscape", "light"),
  I("1542291026-7eec264c27ff", ["fashion", "retail", "ecommerce", "sports"], "red running sneaker on a red background", ["shoes", "sneakers", "footwear", "product", "nike"], ["product", "card", "feature"], "square", "colorful"),
  I("1572635196237-14b3f281503f", ["fashion", "retail", "ecommerce"], "black sunglasses on white", ["sunglasses", "eyewear", "accessories", "product"], ["product", "card"], "square", "light"),
  I("1441986300917-64674bd600d8", ["fashion", "retail", "ecommerce"], "clothing boutique store interior with racks", ["store", "boutique", "shop", "interior", "clothes"], ["hero", "about", "background"], "landscape", "dark"),
  I("1445205170230-053b83016050", ["fashion", "retail", "ecommerce"], "clothes hanging on a rail in a warm-lit shop", ["clothes", "rack", "boutique", "collection"], ["hero", "background", "gallery"], "landscape", "dark"),
  I("1553062407-98eeb64c6a62", ["fashion", "retail", "ecommerce"], "navy backpack", ["bag", "backpack", "accessories", "product"], ["product", "card"], "portrait", "light"),
  I("1505740420928-5e560c06d30e", ["retail", "ecommerce", "electronics", "tech"], "black headphones on yellow", ["headphones", "audio", "electronics", "product", "gadget"], ["product", "card", "feature"], "square", "colorful"),
  I("1539008835657-9e8e9680c956", ["fashion", "retail", "ecommerce"], "woman in a light blue wrap dress at the beach", ["dress", "summer", "woman", "model", "editorial"], ["hero", "product", "gallery"], "portrait", "light"),
  I("1487222477894-8943e31ef7b2", ["fashion", "retail", "ecommerce"], "man in a brown leather jacket and sunglasses", ["menswear", "jacket", "leather", "man", "model", "editorial"], ["product", "gallery", "hero"], "portrait", "colorful"),
  I("1595777457583-95e059d581b8", ["fashion", "retail", "ecommerce"], "woman twirling in a flowing red gown", ["dress", "gown", "evening", "woman", "model", "luxury"], ["product", "hero", "gallery"], "portrait", "colorful"),
  I("1515886657613-9f3515b0c78f", ["fashion", "retail", "ecommerce"], "yellow matching sweatsuit outfit", ["streetwear", "outfit", "tracksuit", "colorful"], ["product", "gallery"], "portrait", "colorful"),
  I("1523381210434-271e8be1f52b", ["fashion", "retail", "ecommerce"], "green t-shirts on wooden hangers", ["t-shirts", "basics", "hangers", "clothes"], ["product", "card", "feature"], "landscape", "dark"),
  I("1509631179647-0177331693ae", ["fashion", "retail", "ecommerce"], "fashion model posing on a teal background", ["editorial", "woman", "model", "pose", "campaign"], ["hero", "gallery"], "portrait", "colorful"),
  I("1523275335684-37898b6baf30", ["retail", "ecommerce", "electronics", "tech"], "white smartwatch on white", ["watch", "smartwatch", "wearable", "product"], ["product", "card"], "square", "light"),
  I("1539109136881-3be0616acf4b", ["fashion", "retail", "ecommerce"], "woman in a pale blue coat in a European street", ["outerwear", "coat", "street style", "woman", "editorial"], ["hero", "product", "gallery"], "portrait", "light"),
  I("1521572163474-6864f9cf17ab", ["fashion", "retail", "ecommerce"], "man wearing a plain white t-shirt", ["t-shirt", "basics", "menswear", "minimal"], ["product", "card"], "portrait", "light"),
  I("1548036328-c9fa89d128fa", ["fashion", "retail", "ecommerce"], "black quilted designer handbag with gold hardware", ["handbag", "bag", "luxury", "accessories", "product"], ["product", "card", "feature"], "square", "dark"),
  I("1556905055-8f358a7a47b2", ["fashion", "retail", "ecommerce"], "flat lay of beanie, jeans, sweater and watch", ["flat lay", "outfit", "knitwear", "denim", "casual"], ["feature", "gallery", "card"], "landscape", "light"),
  I("1576566588028-4147f3842f27", ["fashion", "retail", "ecommerce"], "white graphic t-shirt with a blue print", ["t-shirt", "graphic tee", "streetwear", "product"], ["product", "card"], "portrait", "light"),
  I("1551232864-3f0890e580d9", ["fashion", "retail", "ecommerce"], "jackets and shirts on a clothing rail", ["rack", "outerwear", "collection", "minimal"], ["feature", "gallery", "about"], "portrait", "light"),
  I("1434389677669-e08b4cac3105", ["fashion", "retail", "ecommerce"], "cream knit poncho on a hanger", ["knitwear", "sweater", "boho", "product"], ["product", "card"], "portrait", "light"),
  I("1542272604-787c3835535d", ["fashion", "retail", "ecommerce"], "stack of folded blue and black jeans", ["denim", "jeans", "product"], ["product", "card", "feature"], "landscape", "dark"),
  I("1591047139829-d91aecb6caea", ["fashion", "retail", "ecommerce"], "rust bomber jacket", ["jacket", "outerwear", "product"], ["product", "card"], "portrait", "colorful"),
  I("1594633312681-425c7b97ccd1", ["fashion", "retail", "ecommerce"], "pink jogger trousers", ["trousers", "pants", "joggers", "product"], ["product", "card"], "portrait", "light"),
  I("1526170375885-4d8ecf77b99f", ["retail", "ecommerce", "electronics"], "instant camera on white", ["camera", "polaroid", "gadget", "product"], ["product", "card"], "square", "light"),
  I("1490481651871-ab68de25d43d", ["fashion", "retail", "ecommerce"], "neutral-tone clothes on a wooden rail", ["minimal", "rack", "neutral", "collection", "capsule"], ["hero", "about", "background"], "landscape", "light"),

  // ── SaaS / tech / enterprise ──
  I("1460925895917-afdab827c52f", ["saas", "tech", "analytics", "fintech"], "laptop showing an analytics dashboard", ["dashboard", "analytics", "charts", "laptop", "data"], ["hero", "feature", "card"], "landscape", "light"),
  I("1600880292203-757bb62b4baf", ["saas", "tech", "services", "business"], "colleagues high-fiving in a modern office", ["team", "success", "office", "collaboration", "celebrate"], ["about", "team", "feature"], "landscape", "light"),
  I("1521737604893-d14cc237f11d", ["saas", "tech", "business", "startup"], "team working on laptops at a long table", ["team", "startup", "office", "collaboration"], ["about", "team", "feature"], "landscape", "light"),
  I("1497366216548-37526070297c", ["saas", "business", "realestate", "services"], "empty modern office corridor", ["office", "workspace", "interior", "minimal"], ["background", "about"], "landscape", "light"),
  I("1551288049-bebda4e38f71", ["saas", "tech", "analytics", "fintech"], "dark analytics dashboard on a screen", ["dashboard", "analytics", "charts", "dark", "data"], ["hero", "feature", "background"], "landscape", "dark"),
  I("1497215728101-856f4ea42174", ["saas", "business", "tech"], "bright office desk with a laptop and plants", ["workspace", "office", "laptop", "bright"], ["about", "feature", "background"], "landscape", "light"),
  I("1518770660439-4636190af475", ["tech", "saas", "engineering", "ai"], "close-up of a circuit board", ["hardware", "chip", "electronics", "engineering"], ["background", "feature"], "landscape", "dark"),
  I("1552664730-d307ca884978", ["saas", "business", "services", "startup"], "team planning with sticky notes on a whiteboard", ["planning", "strategy", "workshop", "team", "agile"], ["feature", "about", "team"], "landscape", "light"),
  I("1550751827-4bd374c3f58b", ["tech", "saas", "security", "ai"], "glowing cyan circuit pattern", ["cybersecurity", "network", "futuristic", "dark", "ai"], ["hero", "background"], "landscape", "dark"),
  I("1451187580459-43490279c0fa", ["tech", "saas", "ai", "telecom"], "earth at night from space with city lights", ["global", "network", "data", "space", "connectivity"], ["hero", "background"], "landscape", "dark"),
  I("1556761175-5973dc0f32e7", ["saas", "business", "startup", "education"], "presenter speaking to a team in a loft office", ["meeting", "presentation", "startup", "team"], ["about", "team", "feature"], "landscape", "light"),
  I("1531297484001-80022131f5a1", ["tech", "saas"], "laptop with a glowing screen in the dark", ["laptop", "dark", "minimal", "product"], ["hero", "background"], "landscape", "dark"),
  I("1551434678-e076c223a692", ["saas", "tech", "engineering"], "developers working at monitors", ["developers", "engineering", "coding", "team"], ["team", "feature", "about"], "landscape", "light"),
  I("1504868584819-f8e8b4b6d7e3", ["saas", "analytics", "fintech"], "laptop on a sofa showing charts", ["analytics", "charts", "remote work", "laptop"], ["feature", "card"], "landscape", "light"),
  I("1522071820081-009f0129c71c", ["saas", "startup", "business", "education"], "team collaborating around laptops", ["team", "collaboration", "startup", "meeting"], ["team", "about", "feature"], "landscape", "light"),

  // ── Fintech / finance ──
  I("1554224155-6726b3ff858f", ["fintech", "finance", "accounting", "services"], "tax forms, calculator and pen", ["accounting", "tax", "paperwork", "finance", "budget"], ["feature", "card", "about"], "portrait", "light"),
  I("1590283603385-17ffb3a7f29f", ["fintech", "finance", "trading", "crypto"], "stock and crypto trading chart on a screen", ["trading", "stocks", "crypto", "charts", "markets"], ["hero", "feature", "background"], "landscape", "dark"),
  I("1563986768609-322da13575f3", ["fintech", "finance", "banking"], "person using a phone and laptop for online banking", ["mobile banking", "payments", "phone", "app"], ["feature", "card", "hero"], "landscape", "light"),
  I("1556742049-0cfed4f6a45d", ["fintech", "retail", "payments"], "customer paying with a phone at a counter", ["payments", "contactless", "pos", "checkout"], ["feature", "card"], "landscape", "light"),
  I("1579621970563-ebec7560ff3e", ["fintech", "finance", "savings", "investing"], "plant sprouting from a pile of coins", ["savings", "growth", "investing", "money"], ["feature", "card", "hero"], "landscape", "light"),
  I("1611974789855-9c2a0a7236a3", ["fintech", "finance", "trading"], "candlestick market chart on a dark screen", ["stocks", "markets", "trading", "dark"], ["hero", "background", "feature"], "landscape", "dark"),
  I("1559526324-4b87b5e36e44", ["fintech", "finance", "saas"], "hand on a laptop showing a finance web app", ["online", "finance app", "laptop", "banking"], ["feature", "card"], "landscape", "light"),
  I("1526304640581-d334cdbbf45e", ["fintech", "finance", "banking"], "scattered US dollar bills", ["money", "cash", "dollars"], ["background", "card"], "landscape", "light"),

  // ── Professional services (law, consulting, accounting, agencies) ──
  I("1486406146926-c627a92ad1ab", ["services", "business", "finance", "realestate"], "glass skyscrapers seen from below", ["corporate", "city", "buildings", "enterprise"], ["hero", "background"], "portrait", "light"),
  I("1521791136064-7986c2920216", ["services", "business", "consulting", "law"], "two business people shaking hands", ["handshake", "partnership", "deal", "trust"], ["feature", "about", "card"], "landscape", "light"),
  I("1450101499163-c8848c66ca85", ["services", "law", "consulting", "finance"], "person signing a document", ["contract", "signing", "legal", "agreement"], ["feature", "card", "about"], "landscape", "light"),
  I("1589829545856-d10d557cf95f", ["services", "law", "legal"], "statue of Lady Justice holding scales", ["law", "justice", "legal", "attorney"], ["hero", "about", "feature"], "portrait", "light"),
  I("1573496359142-b8d87734a5a2", ["services", "business", "people"], "professional woman in a grey blazer", ["portrait", "professional", "woman", "consultant"], ["team", "avatar"], "portrait", "colorful"),
  I("1560250097-0b93528c311a", ["services", "business", "people"], "professional man in a navy blazer", ["portrait", "professional", "man", "executive"], ["team", "avatar"], "portrait", "light"),
  I("1497366811353-6870744d04b2", ["services", "business", "realestate", "saas"], "open-plan modern office", ["office", "interior", "workspace"], ["about", "background"], "landscape", "light"),
  I("1454165804606-c3d57bc86b40", ["services", "business", "consulting", "fintech"], "people reviewing documents at a laptop", ["meeting", "analysis", "consulting", "paperwork"], ["feature", "about", "card"], "landscape", "light"),
  I("1507679799987-c73779587ccf", ["services", "business", "fashion"], "man in a suit buttoning his jacket", ["suit", "executive", "professional", "menswear"], ["hero", "team", "about"], "portrait", "dark"),
  I("1556157382-97eda2d62296", ["services", "business", "hospitality", "people"], "smiling man in a light jacket at a restaurant", ["portrait", "owner", "professional", "man"], ["team", "avatar", "about"], "portrait", "light"),

  // ── Content / media / blog / news ──
  I("1504711434969-e33886168f5c", ["content", "news", "media", "blog"], "stack of newspapers", ["news", "press", "journalism", "articles"], ["hero", "feature", "card"], "landscape", "light"),
  I("1499750310107-5fef28a66643", ["content", "blog", "writing", "saas"], "laptop, coffee and notebook on a wooden desk", ["writing", "blog", "workspace", "desk"], ["hero", "card", "feature"], "landscape", "light"),
  I("1457369804613-52c61a468e7d", ["content", "books", "education", "blog"], "open book pages laid out", ["books", "reading", "literature", "library"], ["background", "card"], "landscape", "light"),
  I("1488190211105-8b0e65b80b4e", ["content", "blog", "writing"], "flat lay of a person writing with laptop and coffee", ["writing", "journal", "creator", "desk"], ["card", "feature"], "landscape", "light"),
  I("1495020689067-958852a7765e", ["content", "news", "media"], "person reading a newspaper", ["news", "reading", "magazine"], ["card", "feature"], "landscape", "light"),
  I("1432821596592-e2c18b78144f", ["content", "blog", "writing", "creative"], "vintage typewriter on a wooden desk", ["writing", "typewriter", "author", "story"], ["hero", "card", "about"], "landscape", "light"),

  // ── Food / restaurant / cafe ──
  I("1414235077428-338989a2e8c0", ["food", "restaurant", "hospitality"], "plated fine-dining dish on a restaurant table", ["fine dining", "restaurant", "dinner", "plate"], ["hero", "card", "gallery"], "landscape", "dark"),
  I("1495474472287-4d71bcdd2085", ["food", "cafe", "coffee"], "hands holding two latte-art coffees", ["coffee", "latte", "cafe", "friends"], ["hero", "card", "gallery"], "landscape", "dark"),
  I("1517248135467-4c7edcad34c4", ["food", "restaurant", "hospitality"], "modern restaurant dining room", ["restaurant", "interior", "dining room"], ["hero", "about", "background"], "landscape", "dark"),
  I("1504674900247-0877df9cc836", ["food", "restaurant"], "steak and salad dishes from above", ["food", "dinner", "meat", "menu"], ["card", "gallery", "product"], "landscape", "dark"),
  I("1565299624946-b28f40a0ae38", ["food", "restaurant", "delivery"], "pizza on a wooden board", ["pizza", "italian", "delivery", "menu"], ["card", "product", "gallery"], "landscape", "colorful"),
  I("1501339847302-ac426a4a7cbb", ["food", "cafe", "coffee"], "neon CAFE sign in a dim coffee shop", ["cafe", "coffee shop", "neon", "interior"], ["hero", "about", "background"], "landscape", "dark"),
  I("1546069901-ba9599a7e63c", ["food", "health", "restaurant"], "colourful salmon salad bowl", ["healthy", "salad", "bowl", "nutrition", "menu"], ["card", "product", "feature"], "square", "colorful"),
  I("1509042239860-f550ce710b93", ["food", "cafe", "coffee"], "latte art cups on a café table", ["coffee", "latte", "cafe"], ["card", "gallery"], "landscape", "light"),

  // ── Health / fitness / medical ──
  I("1534438327276-14e5300c3a48", ["health", "fitness", "gym"], "gym with rows of dumbbells", ["gym", "weights", "training", "fitness"], ["hero", "background", "about"], "landscape", "dark"),
  I("1579684385127-1ef15d508118", ["health", "medical", "hospital"], "surgeons looking down at an operating table", ["surgery", "medical", "doctors", "hospital"], ["feature", "about"], "landscape", "light"),
  I("1576091160399-112ba8d25d1d", ["health", "medical", "telehealth"], "doctor holding a smartphone", ["doctor", "telehealth", "medical app", "stethoscope"], ["hero", "feature", "card"], "landscape", "light"),
  I("1571019613454-1cb2f99b2d8b", ["health", "fitness", "wellness"], "woman doing sit-ups on a mat", ["workout", "exercise", "home fitness", "woman"], ["feature", "card", "hero"], "landscape", "light"),
  I("1544367567-0f2fcb009e0b", ["health", "wellness", "yoga"], "yoga pose silhouette at sunset", ["yoga", "wellness", "meditation", "calm"], ["hero", "background", "feature"], "landscape", "colorful"),

  // ── Real estate / architecture / interiors ──
  I("1512917774080-9991f1c4c750", ["realestate", "property", "luxury"], "modern white villa with a pool", ["villa", "pool", "luxury home", "architecture"], ["hero", "card", "gallery"], "landscape", "light"),
  I("1600596542815-ffad4c1539a9", ["realestate", "property", "luxury"], "modern white house with pool at golden hour", ["house", "pool", "modern", "listing"], ["hero", "card", "gallery"], "landscape", "light"),
  I("1502672260266-1c1ef2d93688", ["realestate", "interior", "home"], "bright living room with a sofa and plants", ["interior", "living room", "apartment", "home"], ["card", "gallery", "feature"], "landscape", "light"),
  I("1600585154340-be6161a56a0c", ["realestate", "property", "architecture"], "modern dark house with large windows", ["house", "architecture", "modern", "listing"], ["hero", "card", "gallery"], "landscape", "dark"),
  I("1564013799919-ab600027ffc6", ["realestate", "property", "luxury"], "white house with pool and palm trees", ["house", "pool", "listing", "suburban"], ["card", "gallery"], "landscape", "light"),

  // ── Travel / hospitality / outdoors ──
  I("1469474968028-56623f02e42e", ["travel", "outdoors", "nature"], "misty mountain valley at sunrise", ["mountains", "landscape", "adventure", "nature"], ["hero", "background"], "landscape", "colorful"),
  I("1476514525535-07fb3b4ae5f1", ["travel", "outdoors", "nature"], "wooden boat bow on a mountain lake", ["lake", "boat", "mountains", "adventure"], ["hero", "card", "gallery"], "landscape", "colorful"),
  I("1507525428034-b723cf961d3e", ["travel", "hospitality", "beach"], "sunset over a tropical beach", ["beach", "ocean", "vacation", "resort"], ["hero", "background", "card"], "landscape", "colorful"),
  I("1488646953014-85cb44e25828", ["travel", "outdoors"], "travel flat lay with map, camera and backpack", ["planning", "map", "trip", "adventure"], ["feature", "card"], "landscape", "light"),

  // ── People: avatars / testimonials / team ──
  I("1507003211169-0a1dd7228f2d", ["people"], "smiling man headshot", ["man", "headshot", "testimonial"], ["avatar", "team"], "square", "light"),
  I("1438761681033-6461ffad8d80", ["people"], "woman with red hair headshot", ["woman", "headshot", "testimonial"], ["avatar", "team"], "square", "light"),
  I("1472099645785-5658abf4ff4e", ["people"], "older man with glasses headshot", ["man", "headshot", "senior", "executive"], ["avatar", "team"], "square", "light"),
  I("1500648767791-00dcc994a43e", ["people"], "smiling man close-up headshot", ["man", "headshot"], ["avatar", "team"], "square", "light"),
  I("1544005313-94ddf0286df2", ["people"], "woman with long hair headshot", ["woman", "headshot"], ["avatar", "team"], "square", "dark"),
  I("1580489944761-15a19d654956", ["people"], "smiling woman headshot on white", ["woman", "headshot", "friendly"], ["avatar", "team"], "square", "light"),
  I("1517841905240-472988babdf9", ["people", "fashion"], "young woman in a denim jacket", ["woman", "casual", "young"], ["avatar", "team", "gallery"], "square", "colorful"),
  I("1506794778202-cad84cf45f1d", ["people"], "bearded man in a knit sweater headshot", ["man", "headshot"], ["avatar", "team"], "square", "dark"),
  I("1534528741775-53994a69daeb", ["people"], "woman headshot with blue light", ["woman", "headshot", "creative"], ["avatar", "team"], "square", "colorful"),
  I("1494790108377-be9c29b29330", ["people"], "laughing woman in a red sweater", ["woman", "headshot", "happy"], ["avatar", "team"], "square", "colorful"),

  // ── Education ──
  I("1503676260728-1c00da094a0b", ["education", "school"], "apple on a stack of books with pencils", ["school", "learning", "teacher", "books"], ["feature", "card", "hero"], "landscape", "light"),
  I("1522202176988-66273c2fd55f", ["education", "students", "startup"], "students studying together with laptops", ["students", "study", "learning", "university"], ["feature", "about", "team"], "landscape", "light"),

  // ── Beauty / cosmetics / salon ──
  I("1522335789203-aabd1fc54bc9", ["beauty", "cosmetics", "retail"], "makeup palette and compacts flat lay", ["makeup", "cosmetics", "beauty", "product"], ["product", "hero", "card"], "landscape", "light"),
  I("1596462502278-27bfdc403348", ["beauty", "cosmetics", "retail"], "makeup brushes and lipstick on peach", ["makeup", "lipstick", "brushes", "product"], ["product", "card", "hero"], "landscape", "colorful"),
  I("1560066984-138dadb4c035", ["beauty", "salon", "services"], "black-and-white hair salon interior", ["salon", "barber", "interior"], ["about", "hero", "background"], "landscape", "dark"),

  // ── Streetwear / skate / sneakers ──
  I("1547447134-cd3f5c716030", ["fashion", "streetwear", "ecommerce"], "colourful skateboard leaning on a yellow wall", ["skate", "skateboard", "street", "youth", "culture"], ["hero", "feature", "gallery"], "portrait", "colorful"),
  I("1564859228273-274232fdb516", ["fashion", "streetwear", "ecommerce"], "man from behind wearing a white graphic t-shirt", ["graphic tee", "t-shirt", "streetwear", "back print"], ["product", "card", "gallery"], "portrait", "light"),
  I("1520975954732-35dd22299614", ["fashion", "streetwear", "ecommerce"], "man in a black leather jacket crouching by a brick wall", ["streetwear", "editorial", "leather", "urban", "campaign"], ["hero", "gallery"], "landscape", "colorful"),
  I("1531565637446-32307b194362", ["fashion", "streetwear", "sports"], "red penny skateboard on a zebra crossing", ["skate", "skateboard", "street", "urban"], ["hero", "feature", "background"], "landscape", "dark"),
  I("1552346154-21d32810aba3", ["fashion", "streetwear", "ecommerce"], "red and black high-top sneakers on asphalt", ["sneakers", "high-tops", "kicks", "drop"], ["product", "card", "hero"], "landscape", "dark", true),
  I("1556906781-9a412961c28c", ["fashion", "streetwear", "ecommerce"], "close-up of legs wearing orange and black sneakers", ["sneakers", "kicks", "street", "drop"], ["product", "hero", "gallery"], "landscape", "colorful", true),
  I("1600185365483-26d7a4cc7519", ["fashion", "streetwear", "ecommerce", "sports"], "white and orange running sneaker on grey", ["sneakers", "trainers", "product"], ["product", "card"], "square", "light", true),
  I("1608231387042-66d1773070a5", ["fashion", "streetwear", "ecommerce"], "white low-top sneaker on black", ["sneakers", "white sneakers", "product", "minimal"], ["product", "card"], "square", "dark", true),
  I("1549298916-b41d501d3772", ["fashion", "streetwear", "ecommerce"], "tan suede sneaker on mustard fabric", ["sneakers", "suede", "product"], ["product", "card", "feature"], "square", "colorful", true),
  I("1560769629-975ec94e6a86", ["fashion", "streetwear", "ecommerce"], "pair of chunky multicolour sneakers on white", ["sneakers", "chunky", "dad shoes", "product"], ["product", "card"], "square", "light"),
  I("1503342217505-b0a15ec3261c", ["fashion", "streetwear", "ecommerce"], "young woman in a skeleton-hand t-shirt against a pink wall", ["graphic tee", "streetwear", "youth", "model"], ["product", "gallery", "hero"], "portrait", "colorful"),
  I("1529139574466-a303027c1d8b", ["fashion", "streetwear", "ecommerce"], "young woman in a red graphic sweatshirt and sunglasses", ["streetwear", "editorial", "youth", "bold"], ["hero", "gallery"], "portrait", "colorful", true),
  I("1611312449408-fcece27cdbb7", ["fashion", "streetwear", "ecommerce"], "raw denim trucker jacket on black", ["denim", "jacket", "outerwear", "product"], ["product", "card"], "portrait", "dark"),
  I("1578662996442-48f60103fc96", ["fashion", "streetwear", "content", "saas"], "dark grunge concrete texture", ["texture", "background", "dark", "grunge"], ["background"], "landscape", "dark"),
  I("1512327428889-607eeb19efe8", ["fashion", "streetwear", "ecommerce"], "man in a plain black t-shirt and jeans", ["t-shirt", "basics", "menswear", "model"], ["product", "card"], "portrait", "dark"),
  I("1622519407650-3df9883f76a5", ["fashion", "streetwear", "ecommerce"], "man in a black t-shirt with contrast piping", ["t-shirt", "menswear", "model", "product"], ["product", "card"], "portrait", "light"),
  I("1562157873-818bc0726f68", ["fashion", "streetwear", "ecommerce"], "folded white, black and navy t-shirts", ["t-shirts", "basics", "folded", "product"], ["product", "feature", "card"], "landscape", "dark"),
  I("1618354691373-d851c5c3a990", ["fashion", "streetwear", "ecommerce"], "black t-shirt with a small chest logo on a hanger", ["t-shirt", "merch", "product"], ["product", "card"], "square", "light"),
  I("1556821840-3a63f95609a7", ["fashion", "streetwear", "ecommerce"], "person from behind in a grey hoodie", ["hoodie", "streetwear", "product"], ["product", "card", "gallery"], "portrait", "light"),

  // ── Luxury / womenswear editorial ──
  I("1490114538077-0a7f8cb49891", ["fashion", "luxury", "ecommerce"], "flat lay of a check scarf, leather shoes and accessories", ["menswear", "accessories", "flat lay", "heritage"], ["feature", "card"], "landscape", "dark", true),
  I("1496747611176-843222e1e57c", ["fashion", "luxury", "ecommerce"], "woman in a floral wrap dress by the sea", ["dress", "floral", "summer", "womenswear"], ["product", "gallery", "hero"], "portrait", "light"),
  I("1469334031218-e382a71b716b", ["fashion", "ecommerce"], "woman in sunglasses and a teal top against a yellow wall", ["summer", "womenswear", "playful", "model"], ["gallery", "hero"], "portrait", "colorful"),
  I("1485968579580-b6d095142e6e", ["fashion", "luxury", "ecommerce"], "woman in a plaid coat walking down a city street", ["coat", "outerwear", "womenswear", "street style"], ["product", "gallery"], "portrait", "light"),
  I("1485462537746-965f33f7f6a7", ["fashion", "luxury", "ecommerce"], "woman in a pale pink coat and silk scarf in an arcade", ["coat", "outerwear", "womenswear", "editorial", "elegant"], ["hero", "product", "gallery"], "portrait", "light"),
  I("1492707892479-7bc8d5a4ee93", ["fashion", "luxury", "ecommerce", "beauty"], "flat lay of a watch, lipstick, rings and a handbag", ["accessories", "jewellery", "watch", "flat lay"], ["feature", "card"], "landscape", "light"),
  I("1502716119720-b23a93e5fe1b", ["fashion", "luxury", "ecommerce"], "woman in a red polka-dot dress in a field", ["dress", "womenswear", "summer", "editorial"], ["product", "gallery", "hero"], "portrait", "colorful"),
  I("1475180098004-ca77a66827be", ["fashion", "luxury", "ecommerce"], "two-tone knit sweater by the sea", ["knitwear", "sweater", "womenswear"], ["product", "card"], "portrait", "light"),
  I("1495385794356-15371f348c31", ["fashion", "luxury", "ecommerce"], "woman in a teal halter jumpsuit", ["jumpsuit", "womenswear", "evening"], ["product", "gallery"], "portrait", "colorful"),
  I("1550639525-c97d455acf70", ["fashion", "luxury", "ecommerce"], "black knit top with a gold chain necklace and plaid skirt", ["womenswear", "knitwear", "jewellery", "minimal"], ["product", "card"], "portrait", "dark"),
  I("1566174053879-31528523f8ae", ["fashion", "luxury", "ecommerce"], "woman in a plum off-shoulder evening gown", ["evening gown", "dress", "luxury", "editorial"], ["product", "hero", "gallery"], "portrait", "colorful"),
  I("1581044777550-4cfa60707c03", ["fashion", "luxury", "ecommerce"], "woman in a pink ruffled dress holding sunglasses", ["dress", "ruffles", "womenswear", "editorial"], ["product", "gallery", "hero"], "portrait", "colorful"),
  I("1612336307429-8a898d10e223", ["fashion", "luxury", "ecommerce"], "woman in a red asymmetric draped dress on white", ["dress", "evening", "luxury", "womenswear"], ["product", "hero", "card"], "portrait", "light"),
  I("1617137968427-85924c800a22", ["fashion", "luxury", "ecommerce"], "man in a tailored navy suit", ["suit", "tailoring", "menswear", "luxury"], ["product", "gallery", "hero"], "portrait", "light"),
  I("1544441893-675973e31985", ["fashion", "ecommerce"], "flat lay of grey trousers, a black tee, sneakers and a watch", ["menswear", "flat lay", "outfit", "minimal"], ["feature", "card"], "landscape", "dark"),
  I("1596783074918-c84cb06531ca", ["fashion", "luxury", "ecommerce"], "woman in a flowing salmon-pink maxi dress", ["dress", "maxi", "womenswear", "summer"], ["product", "gallery"], "portrait", "light"),
].map((img) => (BRANDED.has(img.id) ? { ...img, branded: true } : img));

/** Words that point to an industry (so "a store for Lumen" finds fashion/retail). */
const INDUSTRY_ALIASES: Record<string, string[]> = {
  fashion: ["fashion", "clothing", "apparel", "boutique", "luxury", "streetwear", "outfit", "wear", "garment", "womenswear", "menswear"],
  streetwear: ["streetwear", "skate", "skater", "skaters", "sneaker", "sneakers", "urban", "hype", "drops", "drop"],
  luxury: ["luxury", "couture", "designer", "atelier", "maison", "quiet luxury", "premium womenswear", "high-end", "evening"],
  ecommerce: ["ecommerce", "e-commerce", "store", "shop", "marketplace", "checkout", "cart", "product"],
  saas: ["saas", "software", "platform", "startup", "b2b", "enterprise", "app", "product", "crm"],
  fintech: ["fintech", "finance", "bank", "banking", "payment", "payments", "invest", "investing", "trading", "crypto", "wallet", "ledger", "accounting", "budget"],
  services: ["consulting", "agency", "law", "legal", "attorney", "firm", "accounting", "advisory", "services", "professional"],
  content: ["blog", "news", "magazine", "media", "content", "publication", "articles", "journal"],
  food: ["restaurant", "cafe", "coffee", "food", "bakery", "menu", "dining", "kitchen", "pizza"],
  health: ["health", "fitness", "gym", "medical", "clinic", "doctor", "wellness", "yoga"],
  realestate: ["realestate", "real estate", "property", "properties", "homes", "listing", "rental", "apartment"],
  travel: ["travel", "hotel", "resort", "tour", "vacation", "trip", "booking"],
  education: ["education", "school", "course", "learning", "students", "academy", "tutor"],
  beauty: ["beauty", "cosmetics", "makeup", "salon", "skincare", "spa"],
};

const words = (s: string) => s.toLowerCase().split(/[^a-z0-9-]+/).filter((w) => w.length > 1);

export interface ImageQuery {
  query: string;
  industry?: string;
  section?: ImageSection;
  orientation?: LibraryImage["orientation"];
  count?: number;
  /** Ids already used in this project, so sections don't repeat the same photo. */
  exclude?: string[];
}

export interface ImageMatch {
  id: string;
  url: string;
  subject: string;
  score: number;
  orientation: LibraryImage["orientation"];
  note?: string;
}

/** Builds a sized Unsplash URL that always crops to the requested shape. */
export function imageUrl(id: string, w = 1200, h?: number): string {
  return `https://images.unsplash.com/photo-${id}?auto=format&fit=crop&w=${w}${h ? `&h=${h}` : ""}&q=80`;
}

/**
 * Ranks library images for a section of a page. Industry relevance dominates; a match on the
 * subject/tags and the requested section adds to it. Results below the relevance floor are dropped,
 * so an unrelated photo is never returned just to fill a slot.
 */
export function findImages(q: ImageQuery): ImageMatch[] {
  const qWords = words(`${q.query} ${q.industry ?? ""}`);
  const industries = new Set<string>();
  for (const [ind, aliases] of Object.entries(INDUSTRY_ALIASES)) if (aliases.some((a) => qWords.includes(a) || `${q.query} ${q.industry ?? ""}`.toLowerCase().includes(a))) industries.add(ind);
  if (q.industry) industries.add(q.industry.toLowerCase());
  const exclude = new Set(q.exclude ?? []);

  const scored = IMAGE_LIBRARY.filter((img) => !exclude.has(img.id)).map((img) => {
    let score = 0;
    // Industry fit: the first match puts it on-topic; each extra (e.g. fashion + streetwear) makes it
    // a more specific fit, so a skate brand gets skate photos ahead of generic fashion ones.
    const hits = img.industry.filter((i) => industries.has(i)).length;
    if (hits) score += 5 + (hits - 1) * 3;
    if (img.branded) score -= 3; // another company's logo undermines the customer's brand
    const hay = new Set([...words(img.subject), ...img.tags.flatMap(words), ...img.industry]);
    for (const w of qWords) if (hay.has(w)) score += 2;
    if (q.section && img.sections.includes(q.section)) score += 2;
    if (q.section === "avatar" && img.industry.includes("people")) score += 4; // avatars: any real face works
    if (q.orientation && img.orientation === q.orientation) score += 1;
    return { img, score };
  });

  return scored
    .filter((s) => s.score >= 5) // must be on-topic (industry or strong subject match)
    .sort((a, b) => b.score - a.score || a.img.id.localeCompare(b.img.id))
    .slice(0, Math.min(Math.max(q.count ?? 4, 1), 12))
    .map(({ img, score }) => ({ id: img.id, url: imageUrl(img.id), subject: img.subject, score, orientation: img.orientation, ...(img.branded ? { note: "shows another brand's logo — avoid for a branded store" } : {}) }));
}
