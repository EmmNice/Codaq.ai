// The menu. Prices in minor units (kobo): 350000 = ₦3,500.
export const CATEGORIES = [
  { id: "rice", name: "Rice" },
  { id: "swallow", name: "Swallow and soups" },
  { id: "sides", name: "Sides and protein" },
  { id: "drinks", name: "Drinks" },
];

export const MENU = [
  { id: "jollof-chicken", name: "Party jollof with fried chicken", category: "rice", priceMinor: 350000 },
  { id: "fried-rice-turkey", name: "Fried rice with turkey", category: "rice", priceMinor: 450000 },
  { id: "ofada", name: "Ofada rice with ayamase", category: "rice", priceMinor: 400000 },
  { id: "amala-ewedu", name: "Amala, ewedu and gbegiri", category: "swallow", priceMinor: 300000 },
  { id: "pounded-egusi", name: "Pounded yam and egusi", category: "swallow", priceMinor: 380000 },
  { id: "eba-okra", name: "Eba and okra soup", category: "swallow", priceMinor: 280000 },
  { id: "dodo", name: "Dodo (fried plantain)", category: "sides", priceMinor: 80000 },
  { id: "goat-meat", name: "Goat meat (2 pieces)", category: "sides", priceMinor: 150000 },
  { id: "moi-moi", name: "Moi moi", category: "sides", priceMinor: 70000 },
  { id: "zobo", name: "Chilled zobo, 50cl", category: "drinks", priceMinor: 70000 },
  { id: "chapman", name: "Chapman, 50cl", category: "drinks", priceMinor: 120000 },
];
