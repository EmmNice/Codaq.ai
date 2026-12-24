// The store's products. Prices are in minor units (kobo): 450000 = ₦4,500.
// The server copies these into its database the first time it starts; after that, manage
// prices and stock from the owner dashboard.
export const CATEGORIES = [
  { id: "staples", name: "Staples" },
  { id: "drinks", name: "Drinks" },
  { id: "home", name: "Home care" },
  { id: "snacks", name: "Snacks" },
];

export const PRODUCTS = [
  { id: "rice-5kg", name: "Long grain parboiled rice, 5kg", category: "staples", priceMinor: 950000, stock: 40, unit: "bag" },
  { id: "garri-2kg", name: "Ijebu garri, 2kg", category: "staples", priceMinor: 260000, stock: 60, unit: "bag" },
  { id: "beans-2kg", name: "Honey beans (oloyin), 2kg", category: "staples", priceMinor: 420000, stock: 35, unit: "bag" },
  { id: "palm-oil-1l", name: "Red palm oil, 1 litre", category: "staples", priceMinor: 280000, stock: 50, unit: "bottle" },
  { id: "semovita-1kg", name: "Semolina, 1kg", category: "staples", priceMinor: 180000, stock: 45, unit: "pack" },
  { id: "zobo-50cl", name: "Chilled zobo, 50cl", category: "drinks", priceMinor: 70000, stock: 80, unit: "bottle" },
  { id: "malt-6", name: "Malt drink, pack of 6", category: "drinks", priceMinor: 360000, stock: 30, unit: "pack" },
  { id: "water-75cl-12", name: "Table water 75cl, pack of 12", category: "drinks", priceMinor: 250000, stock: 70, unit: "pack" },
  { id: "detergent-900g", name: "Washing powder, 900g", category: "home", priceMinor: 210000, stock: 40, unit: "pack" },
  { id: "dish-soap-1l", name: "Dishwashing liquid, 1 litre", category: "home", priceMinor: 150000, stock: 55, unit: "bottle" },
  { id: "plantain-chips", name: "Plantain chips, family pack", category: "snacks", priceMinor: 120000, stock: 90, unit: "pack" },
  { id: "chin-chin-500g", name: "Crunchy chin chin, 500g", category: "snacks", priceMinor: 160000, stock: 0, unit: "jar" },
];
